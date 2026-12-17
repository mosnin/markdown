import { inngest } from "@/lib/inngest/client";
import { createAdminClient } from "@/lib/supabase/admin";

export const assuranceWatch = inngest.createFunction(
  {
    id: "assurance-watch",
    name: "Hold drifted or stale assurance runs",
    retries: 2,
  },
  { cron: "* * * * *" },
  async () => {
    const { data, error } = await createAdminClient().rpc("assurance_watch");
    if (error) throw error;
    return { halted: data };
  },
);
