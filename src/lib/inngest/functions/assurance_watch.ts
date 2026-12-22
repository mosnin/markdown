import {isPrismaVerificationEnabled} from "@/server/prisma-postgres/db";
import {prismaVerification} from "@/server/prisma-postgres/verification";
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
    if(isPrismaVerificationEnabled()){
      const workspaces=(process.env.POGGLE_PRISMA_WATCH_WORKSPACES??"").split(",").map(v=>v.trim()).filter(Boolean);
      if(!workspaces.length)throw Error("Prisma watch workspace inventory not configured");
      let halted=0;
      for(const workspace of new Set(workspaces))halted+=await prismaVerification().holdStale(workspace);
      return {halted};
    }
    const { data, error } = await createAdminClient().rpc("assurance_watch");
    if (error) throw error;
    return { halted: data };
  },
);
