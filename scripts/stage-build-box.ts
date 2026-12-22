import {createHash} from "node:crypto";
import {parseZip} from "../src/lib/zip";
import type {SqlSession} from "../src/server/prisma-postgres/db";

const digest=(b:Buffer|string)=>createHash("sha256").update(b).digest("hex");
function check(value:unknown):asserts value {if(!value)throw Error("Unverified Poggle recovery input");}

/** Run only within an administrator transaction. Bind owner from a verified
 * personal workspace, never from fields supplied by the export. No account
 * or application membership is created, and no automation is invoked. */
export async function stageBox(tx:SqlSession, archive:Buffer, expected:string, organization:string, owner:string){
 check(archive.length<=25*1024*1024 && digest(archive)===expected);
 const files=parseZip(archive);
 const manifest=JSON.parse(files.get("manifest.json")??"null");
 check(manifest?.schema_version==="1.1" && manifest.export_type==="box");
 const {notes,folders,counts}=manifest;
 check(Array.isArray(notes)&&Array.isArray(folders)&&notes.length+folders.length<=1000);
 check(notes.length===counts.notes && folders.length===counts.folders && notes.length+1===files.size);
 const guides=notes.filter(n=>n.is_guide_note===true);
 check(guides.length===1 && guides[0].folder_id===null);
 const prefix=[organization,owner,expected];
 const where=" WHERE organization=$1 AND owner_subject=$2 AND revision=$3";
 const inserted=await tx.query("INSERT INTO poggle_recovery.boxes(organization,owner_subject,revision,box_id,guide_id,archive) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING revision",[...prefix,manifest.box.id,guides[0].id,archive]);
 const create=inserted.rows.length===1;
 const paths=new Set<string>();
 const byFolder=new Map<string,string>();
 const pages=[];
 for(const f of folders){
  check(f.parent_id===null && typeof f.name==="string" && !byFolder.has(f.id));
  byFolder.set(f.id,f.name);
  if(create)await tx.query("INSERT INTO poggle_recovery.folders VALUES($1,$2,$3,$4,$5)",[...prefix,f.id,f.name]);
 }
 for(const n of notes){
  const md=files.get(n.file_path);
  const header="# "+n.title+"\n\n> "+n.summary+"\n\n";
  check(md && md.startsWith(header) && !paths.has(n.file_path));
  paths.add(n.file_path);
  const body=md.slice(header.length);
  const id=/^Source · \[(start|page_[a-f0-9]+)\]\(/.exec(body)?.[1];
  const version=/ · Revision (\d+)$/.exec(n.summary)?.[1];
  check(id && version && digest(body)===n.content_sha256);
  check(id==="start"?n.id===guides[0].id:byFolder.has(n.folder_id)&&n.summary.startsWith(byFolder.get(n.folder_id)+" · "));
  const parent=/^Source[^\n]+\n\nUpdated [^\n]+\n\nParent · (page_[a-f0-9]+)\n/.exec(body)?.[1]??null;
  pages.push([n.id,n.folder_id,id,parent,n.title,body,Number(version),n.content_sha256]);
 }
 if(create)for(const row of pages)await tx.query("INSERT INTO poggle_recovery.pages VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",[...prefix,...row]);
 const read=await tx.query<{source_id:string;note_id:string;folder_id:string|null;parent_id:string|null;title:string;body:string;source_version:string;content_sha256:string}>("SELECT source_id,note_id,folder_id,parent_id,title,body,source_version,content_sha256 FROM poggle_recovery.pages"+where,prefix);
 const saved=new Map(read.rows.map(p=>[p.source_id,p]));
 check(saved.size===pages.length);
 for(const [nid,fid,id,parent,title,body,v,hash] of pages){
  const p=saved.get(id);
  check(p && p.note_id===nid && p.folder_id===fid && p.title===title && p.body===body && p.content_sha256===hash && Number(p.source_version)===v && p.parent_id===parent);
  if(parent)check(saved.get(parent)?.folder_id===fid);
 }
 const folderRows=await tx.query<{folder_id:string;name:string}>("SELECT folder_id,name FROM poggle_recovery.folders"+where,prefix);
 check(folderRows.rows.length===folders.length && folderRows.rows.every(f=>byFolder.get(f.folder_id)===f.name));
 const box=await tx.query<{archive:Buffer;guide_id:string;box_id:string}>("SELECT archive,guide_id,box_id FROM poggle_recovery.boxes"+where,prefix);
 check(box.rows[0]?.archive.equals(archive)&&box.rows[0]?.guide_id===guides[0].id&&box.rows[0]?.box_id===manifest.box.id);
 return {created:create,folders:folders.length,pages:pages.length-1,parents:pages.filter(p=>p[3]).length,revision:expected};
}
