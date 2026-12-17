"use server";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { requireWriteRole } from "@/server/auth/require_role";
import { verifyState } from "@/server/services/context_ledger_service";
import { createAdminClient } from "@/lib/supabase/admin";
import { inspect, record } from "@/server/services/assurance";
export async function checkpoint(form: FormData) {
  const { workspace, user } = await requireWriteRole();
  if (form.get("workspace") !== workspace.id) throw Error("Workspace changed");
  const action = String(form.get("action"));
  const run = action === "open" ? randomUUID() : String(form.get("run"));
  const url = "/app/assurance?run=" + encodeURIComponent(run);
  let dest = url;
  try {
    if (action === "verify") {
      const { rows } = await inspect(workspace.id, run);
      const head = rows[0];
      if (!head || head.seq !== Number(form.get("expected")))
        throw Error("Reload process");
      await verifyState(
        createAdminClient(),
        { workspaceId: workspace.id, userId: user.id, clientId: null },
        { effect: "record_exists", urn: head.snapshot.contract.task, run },
      );
    } else {
      const detail =
        action === "open"
          ? { contract: JSON.parse(String(form.get("contract"))) }
          : { evidence: form.get("evidence") };
      await record(
        { workspaceId: workspace.id, userId: user.id, clientId: null },
        {
          run,
          action,
          expected: Number(form.get("expected")),
          request: form.get("request"),
          ...detail,
        },
        true,
      );
    }
  } catch {
    dest = action === "open" ? "/app/assurance?error=1" : url + "&error=1";
  }
  redirect(dest);
}
