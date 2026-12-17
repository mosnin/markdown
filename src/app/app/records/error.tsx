"use client";

import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";

export default function RecordsError({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className="mx-auto w-full max-w-page px-6">
      <PageHeader title="Could not load records" />
      <Button onClick={retry}>
        Try again
      </Button>
    </div>
  );
}
