import { z } from "zod";

const lifetime = 24 * 60 * 60 * 1000;
const maxBytes = 32 * 1024;
const scopeSchema = z.strictObject({
  workspace: z.string().min(1).max(200),
  actor: z.string().min(1).max(200),
  record: z.uuid(),
});
const fieldsSchema = z.strictObject({
  title: z.string().max(200),
  kind: z.string().max(96),
  subject: z.string().max(300),
  mode: z.enum(["note", "payload"]),
  content: z.string().max(16384),
});
const draftSchema = z.strictObject({
  version: z.literal(1),
  scope: scopeSchema,
  request: z.uuid(),
  expected: z.number().int().min(1).max(2147483646),
  expires: z.number().int(),
  fields: fieldsSchema,
});
export type DraftScope = z.infer<typeof scopeSchema>;
export type RevisionDraft = z.infer<typeof draftSchema>;
export type DraftFields = z.infer<typeof fieldsSchema>;

export function draftKey(scope: DraftScope) {
  const s = scopeSchema.parse(scope);
  return "poggle:revision-draft:v1:" + JSON.stringify([s.workspace, s.actor, s.record]);
}

export function encodeDraft(input: Omit<RevisionDraft, "version" | "expires">, now = Date.now()) {
  const value = draftSchema.parse({...input, version: 1, expires: now + lifetime});
  const raw = JSON.stringify(value);
  if (new TextEncoder().encode(raw).length > maxBytes) throw Error("Draft exceeds local limit");
  return raw;
}

export function decodeDraft(raw: string | null, scope: DraftScope, now = Date.now()): RevisionDraft | null {
  if (!raw || raw.length > maxBytes || new TextEncoder().encode(raw).length > maxBytes) return null;
  try {
    const value = draftSchema.parse(JSON.parse(raw));
    if (draftKey(value.scope) !== draftKey(scope) || value.expires <= now ||
        value.expires > now + lifetime) return null;
    return value;
  } catch { return null; }
}

export function formDraftFields(data: FormData): DraftFields {
  const mode = data.has("note") ? "note" : "payload";
  return fieldsSchema.parse({
    title: data.get("title"), kind: data.get("kind"), subject: data.get("subject"),
    mode, content: data.get(mode),
  });
}
