import { PageHeader } from "@/components/ui/page-header";

export default function MissingRecord() {
  return (
    <div className="mx-auto w-full max-w-page px-6">
      <PageHeader
        title="Record unavailable"
        description="Check the record link, revision and selected workspace."
      />
      {/* A same-path client transition can retain this missing revision boundary. */}
      <a className="focus-ring-canvas underline" href="/app/records">
        All records
      </a>
    </div>
  );
}
