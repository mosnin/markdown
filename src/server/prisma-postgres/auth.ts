import { createHash } from "node:crypto";
import { z } from "zod";
import { scoped, UnsafeRuntimePrivileges, type Database } from "./db";
import type {Actor} from "./verification";

export function tokenDigest(secret:string) {
  return createHash("sha256").update("poggle.prisma.token.v1\0").update(secret).digest("hex");
}
type Scope="records:read"|"records:write"|"assurance:write"|"evals:publish"|"evals:verify";
export async function authenticate(db:Database,header:string|null,scope:Scope):Promise<Actor|null> {
  const identity = await authenticatePrincipal(db,header);
  return identity?.scopes.includes(scope) ? identity.actor : null;
}

export async function authenticatePrincipal(db:Database,header:string|null) {
  const match=/^Bearer pgl_([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})$/.exec(header??"");
  if(!match||!z.uuid().safeParse(match[1]).success)return null;
  const secret=Buffer.from(match[2],"base64url");
  if(secret.length!==32||secret.toString("base64url")!==match[2])return null;
  const w=match[1];
  // A nonexistent workspace and an invalid token produce the same response.
  try {
    return await scoped(db,w,async sql=>{
      const digest=tokenDigest(match[2]);
      const t=(await sql.query<{actor:string;client_id:string;scopes:string[];organization:string}>(
        `SELECT actor,client_id,scopes,organization FROM poggle.api_tokens
         JOIN poggle.workspaces USING (workspace_id)
         WHERE workspace_id=$1 AND digest=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp()`,
        [w,digest])).rows[0];
      return t ? {digest,organization:t.organization,scopes:t.scopes,
        actor:{workspaceId:w,userId:t.actor,clientId:t.client_id}} : null;
    });
  } catch (error) {
    // Report a service hold to evaluation clients, not an invalid credential.
    if (error instanceof UnsafeRuntimePrivileges) throw error;
    return null;
  }
}

export class AuthorizationExpired extends Error {}
