import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { entry,filter,RecordConflict,validateNext } from "@/lib/records";
import { apply,blocked,command,type Snapshot,type Check,type Command } from "@/lib/assurance/process";
import { scoped,type Database,type SqlSession,prismaDatabase } from "./db";

export type Actor={workspaceId:string;userId:string|null;clientId:string|null};
export type Row={actor:string|null;client_id:string|null;seq:number;command:Command;snapshot:Snapshot;
  created_at:string;run:string;check_id:string|null;drift:boolean};
type StoredRecord=Omit<z.infer<typeof entry>,"expected">&{workspace_id:string;actor:string;client_id:string|null;seq:number;created_at:string};
type History=Omit<StoredRecord,"workspace_id"|"request">&{origin:"custom"|"assurance";actor:string|null};
function dated<R extends {created_at:string}>(row:R):R {
  return {...row,created_at:new Date(row.created_at).toISOString()};
}
export async function notice(sql:SqlSession,w:string,origin:"custom"|"assurance"|"state_check"|"drift"|"verification",stream:string,seq:number){
  await sql.query("insert into poggle.outbox(workspace_id,organization,origin,stream,seq) select workspace_id,organization,$2,$3,$4 from poggle.workspaces where workspace_id=$1 and publish_events",[w,origin,stream,seq]);
}
async function signals(sql:SqlSession,w:string,run:string) {
  const check=(await sql.query<Check>("select id,subject,effect,result,created_at from poggle.state_checks where workspace_id=$1 and run_ref=$2 order by created_at desc,id desc limit 1",[w,run])).rows[0];
  const drift=(await sql.query<{drift:boolean}>("select exists(select 1 from (select distinct on(record_id) drift from poggle.drift_observations where workspace_id=$1 and run_ref=($2::text)::uuid order by record_id,checked_at desc,id desc) h where drift) or exists(select 1 from poggle.context_records where workspace_id=$1 and run_ref=$2::text and drift_status='drifted') drift",[w,run])).rows[0]?.drift===true;
  return {check:check?dated(check):null,drift};
}
const checkpointSelect="actor,client_id,seq,command,snapshot,created_at,run,check_id,drift";
async function checkpoints(sql:SqlSession,w:string,run:string,before:number) {
  return (await sql.query<Row>("select "+checkpointSelect+" from poggle.assurance_events where workspace_id=$1 and run=$2 and seq<$3 order by seq desc limit 50",[w,run,before])).rows.map(dated);
}
export class VerificationStore {
 constructor(private db:Database){}
 async history(workspace:string,input:unknown) {
   const f=filter.parse(input);
   return scoped(this.db,workspace,async sql=>{
     const args:unknown[]=[workspace], clauses=["workspace_id=$1"];
     function add(field:string,value:unknown,op="="){if(value!==undefined){args.push(value);clauses.push(field+op+"$"+args.length)}}
     add("id",f.id);add("origin",f.id||f.origin?f.origin??"custom":undefined);
     add("seq",f.revision);add("subject",f.subject);add("kind",f.kind);add("seq",f.before,"<");
     const result=await sql.query<History>("select id,origin,seq,actor,client_id,created_at,kind,subject,title,payload from poggle.record_history where "+clauses.join(" and ")+" order by "+(f.id?"seq desc":"created_at desc,id,seq desc")+" limit 50",args);
     return result.rows.map(dated);
   });
 }
 async append(actor:Actor,input:unknown) {
   if(!actor.userId)throw Error("Sign in first");
   const c=entry.parse(input),w=actor.workspaceId;
   const {expected,...body}=c;
   const row={...body,workspace_id:w,actor:actor.userId,client_id:actor.clientId,seq:expected+1};
   return scoped(this.db,w,async sql=>{
     const old=(await sql.query<StoredRecord>("select * from poggle.record_entries where workspace_id=$1 and request=$2",[w,c.request])).rows[0];
     if(old){const {created_at,...prior}=old;if(!isDeepStrictEqual(prior,row))throw new RecordConflict("Request conflict");return dated({...prior,created_at})}
     const head=(await sql.query<Pick<StoredRecord,"seq"|"kind"|"subject">>("select seq,kind,subject from poggle.record_entries where workspace_id=$1 and id=$2 order by seq desc limit 1",[w,c.id])).rows[0];
     validateNext(c,head??null);
     const saved=(await sql.query<StoredRecord>("insert into poggle.record_entries(workspace_id,id,seq,request,actor,client_id,kind,subject,title,payload) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *",[w,c.id,row.seq,c.request,row.actor,row.client_id,c.kind,c.subject,c.title,JSON.stringify(c.payload)])).rows[0];
     await notice(sql,w,"custom",c.id,row.seq);return dated(saved);
   },true);
 }
 async inspect(w:string,run:string,before=2147483647){
   z.uuid().parse(run);z.number().int().positive().max(2147483647).parse(before);
   return scoped(this.db,w,async sql=>{
     const [rows,sig]=await Promise.all([checkpoints(sql,w,run,before),signals(sql,w,run)]);
     return {rows,...sig,hold:rows[0]?blocked(rows[0].snapshot,Date.now(),sig.check,sig.drift):undefined};
   });
 }
 async recent(w:string) {
   return scoped(this.db,w,async sql=>(await sql.query<Row>("select "+checkpointSelect+" from (select distinct on(run) * from poggle.assurance_events where workspace_id=$1 order by run,seq desc) h order by created_at desc,run limit 100",[w])).rows.map(dated));
 }
 async record(actor:Actor,input:unknown,human=false){
   const c=command.parse(input),w=actor.workspaceId;
   if(!actor.userId||(!human&&["approve","reject","resume","complete","canary"].includes(c.action)))throw Error("Human review required");
   return scoped(this.db,w,async sql=>{
     const old=(await sql.query<Row>("select "+checkpointSelect+" from poggle.assurance_events where workspace_id=$1 and request=$2",[w,c.request])).rows[0];
     if(old){if(old.actor!==actor.userId||old.client_id!==actor.clientId||!isDeepStrictEqual(old.command,c))throw Error("Request conflict");return dated(old)}
     const head=(await checkpoints(sql,w,c.run,2147483647))[0];
     if((head?.seq??0)!==c.expected||c.expected>=2147483646)throw Error("Stale revision");
     const sig=await signals(sql,w,c.run);
     const contract=c.action==="open"?c.contract:head?.snapshot.contract;
     const org=(await sql.query<{organization:string}>("select organization from poggle.workspaces where workspace_id=$1",[w])).rows[0]?.organization;
     if(c.action!=="stop"&&(!contract||contract.org!==org))throw Error("Assurance requires the linked workspace organization");
     const snapshot=apply(head?.snapshot??null,c,actor.userId!,Date.now(),sig.check,sig.drift);
     const saved=(await sql.query<Row>("insert into poggle.assurance_events(workspace_id,run,seq,request,actor,client_id,command,snapshot,check_id,drift) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning "+checkpointSelect,[w,c.run,c.expected+1,c.request,actor.userId,actor.clientId,JSON.stringify(c),JSON.stringify(snapshot),sig.check?.id??null,sig.drift])).rows[0];
     await notice(sql,w,"assurance",c.run,c.expected+1);return dated(saved);
   },true);
 }
 async claimNotices(w:string,limit=50,leaseSeconds=60,organization?:string){
   z.number().int().min(1).max(100).parse(limit);z.number().int().min(10).max(300).parse(leaseSeconds);
   const lease=randomUUID();
   return scoped(this.db,w,async sql=>(await sql.query<{id:string;organization:string;origin:string;seq:number;created_at:string;lease_id:string}>(
     `WITH picked AS (
       SELECT o.id FROM poggle.outbox o
       JOIN poggle.workspaces ws ON ws.workspace_id=o.workspace_id AND ws.organization=o.organization
       WHERE o.workspace_id=$1 AND ws.publish_events AND ($5::text IS NULL OR ws.organization=$5)
         AND o.delivered_at IS NULL AND (o.lease_until IS NULL OR o.lease_until<clock_timestamp())
       ORDER BY o.created_at,o.id LIMIT $2 FOR UPDATE OF o SKIP LOCKED
     ) UPDATE poggle.outbox o SET lease_id=$3,
       lease_until=clock_timestamp()+make_interval(secs=>$4),attempts=attempts+1
       FROM picked WHERE o.workspace_id=$1 AND o.id=picked.id
       RETURNING o.id,o.organization,o.origin,o.seq,o.created_at,o.lease_id`,
     [w,limit,lease,leaseSeconds,organization??null])).rows.map(dated),true);
 }
 async acknowledgeNotice(w:string,id:string,lease:string){
   z.uuid().parse(id);z.uuid().parse(lease);
   return scoped(this.db,w,async sql=>(await sql.query<{id:string}>(
     `UPDATE poggle.outbox o SET delivered_at=clock_timestamp(),lease_until=NULL,lease_id=NULL
       WHERE o.workspace_id=$1 AND o.id=$2 AND o.lease_id=$3 AND o.delivered_at IS NULL
       AND o.lease_until>=clock_timestamp() AND EXISTS (
         SELECT 1 FROM poggle.workspaces ws WHERE ws.workspace_id=o.workspace_id
           AND ws.organization=o.organization AND ws.publish_events)
       RETURNING o.id`,
     [w,id,lease])).rows.length===1,true);
 }

 // Only a trusted server verifier may call these methods. No public endpoint
 // accepts a bare verified verdict or allows an agent to approve itself.
 async appendCheck(w:string,run:string,check:Omit<Check,"id"|"created_at">,evidence:unknown[]){
   z.uuid().parse(run);z.enum(["verified","refuted","unknown"]).parse(check.result);
   return scoped(this.db,w,async sql=>(await sql.query<Check>("insert into poggle.state_checks(workspace_id,run_ref,subject,effect,result,evidence,claimed) values($1,$2,$3,$4,$5,$6,$7) returning id,subject,effect,result,created_at",[w,run,check.subject,check.effect,check.result,JSON.stringify(evidence),JSON.stringify({effect:check.effect,subject:check.subject})])).rows.map(dated)[0],true);
 }
 async observeDrift(w:string,run:string,record:string,drift:boolean){
   z.uuid().parse(run);z.uuid().parse(record);z.boolean().parse(drift);
   return scoped(this.db,w,async sql=>{await sql.query("insert into poggle.drift_observations(workspace_id,run_ref,record_id,drift) values($1,$2,$3,$4)",[w,run,record,drift])},true);
 }
 async holdStale(w:string){
   return scoped(this.db,w,async sql=>{
     const heads=(await sql.query<Row>("select "+checkpointSelect+" from (select distinct on(run) * from poggle.assurance_events where workspace_id=$1 order by run,seq desc) h where snapshot->>'stage' in ('running','review','approved','canary') order by run",[w])).rows;
     let halted=0;
     for(const head of heads){
       const sig=await signals(sql,w,head.run),reason=blocked(head.snapshot,Date.now(),sig.check,sig.drift);
       if(!reason)continue;
       const {reviewer:_,...previous}=head.snapshot;
       const snapshot:Snapshot={...previous,stage:"halted",reason};
       const c={run:head.run,expected:head.seq,request:randomUUID(),action:"stop",evidence:reason};
       await sql.query("insert into poggle.assurance_events(workspace_id,run,seq,request,actor,client_id,command,snapshot,check_id,drift) values($1,$2,$3,$4,null,'poggle:watch',$5,$6,$7,$8)",[w,head.run,head.seq+1,c.request,JSON.stringify(c),JSON.stringify(snapshot),sig.check?.id??null,sig.drift]);
       await notice(sql,w,"assurance",head.run,head.seq+1);halted++;
     }return halted;
   },true);
 }
}
export const prismaVerification=()=>new VerificationStore(prismaDatabase());
