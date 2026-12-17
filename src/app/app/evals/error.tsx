"use client";

import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";

export default function EvaluationError({ retry }: { retry: () => void }) {
  return (
    <div className="mx-auto w-full max-w-page px-6">
      <div role="alert">
        <PageHeader
          title="Verification unavailable"
          description="Keep the action on hold. Retry this view to check access and reload the saved evidence. This will not start another run."
        />
      </div>
      <Button onClick={retry}>Retry view</Button>
    </div>
  );
}
