"use client";

import { useActionState, useRef, useState, type ReactNode } from "react";
import { draftKey, formDraftFields, type DraftScope, type DraftFields,
  type RevisionDraft } from "./revision-draft";
import { Button } from "@/components/ui/button";

type SaveResult =
  | { status: "saved"; href: string }
  | { status: "conflict" | "denied" | "invalid" | "unknown" };

const guidance = {
  conflict: "Revision refused. The record or request changed. Compare the latest revision in a new tab before making a new edit.",
  denied: "Revision refused. Restore write access in the original account and workspace, then retry.",
  invalid: "Revision refused. Check the record type, required fields and JSON before retrying.",
  unknown: "Save unconfirmed. Retry without changing the draft to check the same request.",
};

export function RevisionForm({ saveAction, children, historyHref, draft }: {
  saveAction: (form: FormData) => Promise<SaveResult>;
  children: ReactNode;
  historyHref?: string;
  draft?: {scope: DraftScope; request: string; expected: number;
    protectDraft: (input: {request:string;expected:number;fields:DraftFields})=>Promise<string|null>;
    recoverDraft: (envelope:string)=>Promise<RevisionDraft|null>;
  };
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [identity, setIdentity] = useState(draft && {request: draft.request, expected: draft.expected});
  const [keeping, setKeeping] = useState(false);
  const [message, setMessage] = useState("");
  const [recovered, setRecovered] = useState<RevisionDraft | null>(null);
  const recoveredBytes = useRef<string | null>(null);
  const [canDiscardRecovered, setCanDiscardRecovered] = useState(false);
  const [draftBusy, setDraftBusy] = useState(false);
  // Store only after an explicit operator choice, on this browser, for an
  // existing authorized record. Nothing is restored or submitted on mount.
  const savedBytes = useRef<string | null>(null);
  async function persist(data: FormData, original = identity) {
    if (!draft || !original) return false;
    try {
      const key = draftKey(draft.scope);
      const existing = localStorage.getItem(key);
      if (existing !== savedBytes.current && existing !== null) {
        setMessage("Another saved draft exists. Recover or discard it before keeping changes.");
        setKeeping(false);
        return false;
      }
      const fields = formDraftFields(data);
      const envelope = await draft.protectDraft({...original, fields});
      if (!envelope || !envelope.startsWith("v1.")) throw Error("Protection unavailable");
      if (localStorage.getItem(key) !== existing) {
        setMessage("Draft changed in another tab. Recover it before keeping changes.");
        setKeeping(false);
        return false;
      }
      localStorage.setItem(key, envelope);
      savedBytes.current = envelope;
      setMessage("Encrypted browser draft saved. Recovery expires after 24 hours.");
      return true;
    } catch {
      setMessage("Encrypted draft could not be kept. Copy your work before leaving.");
      setKeeping(false);
      return false;
    }
  }
  async function recover() {
    if (!draft || !formRef.current) return;
    setDraftBusy(true);
    setRecovered(null);
    recoveredBytes.current = null;
    setCanDiscardRecovered(false);
    try {
      const key = draftKey(draft.scope);
      const raw = localStorage.getItem(key);
      if (!raw) { setMessage("No saved draft for this record and account."); return; }
      const value = await draft.recoverDraft(raw);
      if (localStorage.getItem(key) !== raw) { setMessage("Saved draft changed. Recover it again."); return; }
      if (!value) {
        recoveredBytes.current = raw;
        setCanDiscardRecovered(true);
        setMessage("Saved draft cannot be opened. It may be expired, foreign, or encrypted with an unavailable key. Discard explicitly to replace it.");
        return;
      }
      recoveredBytes.current = raw;
      setCanDiscardRecovered(true);
      setRecovered(value);
      setMessage("Review the saved draft below before restoring it.");
    } catch { setMessage("Saved draft unavailable on this browser."); }
    finally { setDraftBusy(false); }
  }
  function restore() {
    if (!draft || !recovered || !formRef.current) return;
    try {
      const key = draftKey(draft.scope);
      const raw = localStorage.getItem(key);
      const latest = recovered;
      if (!raw || raw !== recoveredBytes.current) {
        setMessage("Saved draft changed in another tab. Recover it again.");
        return;
      }
      const f = formRef.current;
      const current = formDraftFields(new FormData(f));
      if (current.mode !== latest.fields.mode || current.kind !== latest.fields.kind ||
          current.subject !== latest.fields.subject) {
        setMessage("The record fields changed. Copy the saved text below; automatic restoration is unavailable.");
        return;
      }
      const title = f.elements.namedItem("title") as HTMLInputElement;
      const content = f.elements.namedItem(current.mode) as HTMLTextAreaElement;
      title.value = latest.fields.title;
      content.value = latest.fields.content;
      setIdentity({request: latest.request, expected: latest.expected});
      savedBytes.current = raw;
      setKeeping(true);
      setRecovered(null);
      setMessage(latest.expected === draft.expected
        ? "Original draft restored. Review it before saving."
        : "Original draft restored from revision " + latest.expected + ". Latest is revision " +
          draft.expected + ". The original save remains guarded against stale revisions.");
    } catch { setMessage("Draft restoration failed; saved text is not submitted."); }
  }
  function discard() {
    if (!draft) return;
    try {
      const key = draftKey(draft.scope);
      // Do not delete an unseen replacement made by another tab.
      const raw = localStorage.getItem(key);
      if (raw !== savedBytes.current && raw !== recoveredBytes.current) {
        setMessage("Recover the saved draft before discarding it.");
        return;
      }
      localStorage.removeItem(key);
      savedBytes.current = null;
      setKeeping(false);
      setRecovered(null);
      recoveredBytes.current = null;
      setCanDiscardRecovered(false);
      setMessage("Saved browser draft discarded. Current editor text remains.");
    } catch { setMessage("Could not discard browser draft."); }
  }

  const [state, submit, pending] = useActionState(
    async (_previous: SaveResult | null, data: FormData): Promise<SaveResult> => {
      try {
        if (keeping) await persist(data);
        const result = await saveAction(data);
        if (result.status === "saved") {
          if (draft && savedBytes.current) {
            try {
              const key = draftKey(draft.scope);
              if (localStorage.getItem(key) === savedBytes.current) localStorage.removeItem(key);
            } catch { /* Do not hide a confirmed revision due to browser storage failure. */ }
          }
          window.location.assign(result.href);
        }
        return result;
      } catch {
        return { status: "unknown" };
      }
    },
    null,
  );
  const busy = pending || draftBusy || state?.status === "saved";
  return (
    <form ref={formRef} action={submit} onReset={(event) => event.preventDefault()} aria-busy={busy}>
      <fieldset disabled={busy} className="mt-4 grid min-w-0 grid-cols-1 gap-3">
        {identity && <>
          <input type="hidden" name="draft_request" value={identity.request} />
          <input type="hidden" name="draft_expected" value={identity.expected} />
        </>}
        {children}
        {draft && (
          <div className="grid gap-2 rounded-12 border border-hairline p-3">
            <p className="t-caption text-ink-2">Optional encrypted browser draft. Save updated text explicitly, or it is saved with your next submission. Recovery requires your original account and expires after 24 hours.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={async () => {
                if (!formRef.current) return;
                const data = new FormData(formRef.current);
                setDraftBusy(true);
                try { if (await persist(data)) setKeeping(true); } finally { setDraftBusy(false); }
              }}>{keeping ? "Update browser draft" : "Keep draft on this browser"}</Button>
              <Button type="button" variant="secondary" onClick={recover}>Recover saved draft</Button>
              {(keeping || recovered || canDiscardRecovered) && <Button type="button" variant="secondary" onClick={discard}>Discard saved draft</Button>}
            </div>
            {message && <p role="status" className="t-caption">{message}</p>}
            {recovered && (
              <div className="grid gap-2">
                <p>Saved against revision {recovered.expected}. Latest revision {draft.expected}.</p>
                <p className="t-body-strong [overflow-wrap:anywhere]">{recovered.fields.title}</p>
                <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">{recovered.fields.content}</pre>
                <Button type="button" variant="secondary" onClick={restore}>Restore original draft</Button>
              </div>
            )}
          </div>
        )}
        {state && state.status !== "saved" && (
          <div role="alert" className="grid gap-2">
            <p>{guidance[state.status]} Your draft is still in this tab.</p>
            {state.status === "conflict" && historyHref && (
              <a className="focus-ring-canvas underline" href={historyHref} target="_blank" rel="noopener noreferrer">
                Compare latest in a new tab
              </a>
            )}
          </div>
        )}
        <Button type="submit" className="justify-self-start">
          {busy ? "Saving…" : state ? "Retry save" : "Save revision"}
        </Button>
      </fieldset>
    </form>
  );
}
