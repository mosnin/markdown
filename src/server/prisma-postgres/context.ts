import { scoped,prismaDatabase,type Database } from "./db";
import { notice } from "./verification";
import type { RecordContextInput,InsertStateCheckInput } from "@/server/repositories/context_ledger_repository";
import type { ContextItem,ContextRecord,StateCheckRow } from "@/server/domain/types/context_ledger";
import type { DriftCounts,DriftJudgement,DriftStatus } from "@/lib/ledger/drift";
import { countResults,driftStatus } from "@/lib/ledger/drift";
import { isDeepStrictEqual } from "node:util";

function dates<R>(row:R):R {
 return Object.fromEntries(Object.entries(row as object).map(([k,v])=>[k,v instanceof Date?v.toISOString():v])) as R;
}
export class ContextStore{
 constructor(private db:Database){}
 organization(w:string){return scoped(this.db,w,async sql=>(await sql.query<{organization:string}>("select organization from poggle.workspaces where workspace_id=$1",[w])).rows[0]?.organization??null)}
 insert(input:RecordContextInput){
  const w=input.workspace_id;
  return scoped(this.db,w,async sql=>{
   const row=(await sql.query<{id:string}>("insert into poggle.context_records(workspace_id,agent_ref,run_ref,decision,subject_urn,decided_at,items_total,created_by,client_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id",[w,input.agent_ref,input.run_ref,input.decision,input.subject_urn,input.decided_at,input.items.length,input.created_by,input.client_id])).rows[0];
   for(const [position,item] of input.items.entries())await sql.query("insert into poggle.context_items(workspace_id,record_id,kind,ref,urn,hash,excerpt,observed_at,facts,position) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",[w,row.id,item.kind,item.ref,item.urn,item.hash,item.excerpt,item.observed_at,item.facts===null?null:JSON.stringify(item.facts),position]);
   return row.id;
  },true);
 }
 get(w:string,id:string){return scoped(this.db,w,async sql=>{const row=(await sql.query<ContextRecord>("select * from poggle.context_records where workspace_id=$1 and id=$2",[w,id])).rows[0];return row?dates(row):null})}
 items(w:string,id:string){return scoped(this.db,w,async sql=>(await sql.query<ContextItem>("select * from poggle.context_items where workspace_id=$1 and record_id=$2 order by position limit 100",[w,id])).rows.map(dates))}
 list(w:string,opts:{agentRef?:string;runRef?:string;limit?:number}={}){
  return scoped(this.db,w,async sql=>(await sql.query<ContextRecord>("select * from poggle.context_records where workspace_id=$1 and ($2::text is null or agent_ref=$2) and ($3::text is null or run_ref=$3) order by decided_at desc,id limit $4",[w,opts.agentRef??null,opts.runRef??null,Math.max(1,Math.min(opts.limit??100,1000))])).rows.map(dates));
 }
 saveDrift(w:string,id:string,summary:DriftCounts&{status:DriftStatus},results:(DriftJudgement&{id:string})[]){
  return scoped(this.db,w,async sql=>{
   const parent=(await sql.query<ContextRecord>("select * from poggle.context_records where workspace_id=$1 and id=$2",[w,id])).rows[0];
   if(!parent)throw Error("Record unavailable");
   const items=(await sql.query<ContextItem>("select * from poggle.context_items where workspace_id=$1 and record_id=$2",[w,id])).rows;
   const ids=new Set(results.map(r=>r.id));
   if(ids.size!==results.length||items.length!==results.length||items.some(i=>!ids.has(i.id)))throw Error("Incomplete drift observation");
   const counts=countResults(results.map(r=>r.result));
   if(!isDeepStrictEqual({...counts,status:driftStatus(counts)},summary))throw Error("Drift summary mismatch");
   for(const r of results)await sql.query("update poggle.context_items set result=$3,detail=$4,evidence=$5 where workspace_id=$1 and id=$2",[w,r.id,r.result,r.detail.slice(0,500),JSON.stringify({graph_urn:r.graph_urn,graph_time:r.graph_time,mismatches:r.mismatches})]);
   await sql.query("update poggle.context_records set drift_status=$3,consistent=$4,stale=$5,contradicted=$6,missing=$7,unchecked=$8,checked_at=now() where workspace_id=$1 and id=$2",[w,id,summary.status,summary.consistent,summary.stale,summary.contradicted,summary.missing,summary.unchecked]);
   if(summary.status==="drifted"&&!parent.drift_snapshot){
    const snapshot={stale:summary.stale,contradicted:summary.contradicted,missing:summary.missing,beliefs:parent.items_total,urns:[...new Set(items.filter(i=>i.urn&&results.some(r=>r.id===i.id&&["stale","contradicted","missing"].includes(r.result))).map(i=>i.urn!))].sort().slice(0,100)};
    await sql.query("update poggle.context_records set drifted_at=now(),drift_snapshot=$3 where workspace_id=$1 and id=$2",[w,id,JSON.stringify(snapshot)]);
    await notice(sql,w,"drift",id,1);
   }
  },true);
 }
 insertCheck(input:InsertStateCheckInput){
  const w=input.workspace_id;
  return scoped(this.db,w,async sql=>{
   const row=(await sql.query<StateCheckRow>("insert into poggle.state_checks(workspace_id,effect,subject,claimed,result,evidence,agent_ref,run_ref,created_by,client_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *",[w,input.effect.effect,input.subject,JSON.stringify(input.effect),input.check.result,JSON.stringify(input.check.evidence),input.agent_ref,input.run_ref,input.created_by,input.client_id])).rows[0];
   if(input.check.result!=="unknown")await notice(sql,w,"state_check",row.id,1);
   return dates(row);
  },true);
 }
 getCheck(w:string,id:string){return scoped(this.db,w,async sql=>{const r=(await sql.query<StateCheckRow>("select * from poggle.state_checks where workspace_id=$1 and id=$2",[w,id])).rows[0];return r?dates(r):null})}
 listChecks(w:string,limit=100){return scoped(this.db,w,async sql=>(await sql.query<StateCheckRow>("select * from poggle.state_checks where workspace_id=$1 order by created_at desc,id limit $2",[w,Math.max(1,Math.min(limit,500))])).rows.map(dates))}
}
export const prismaContext=()=>new ContextStore(prismaDatabase());
