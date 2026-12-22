/** Retry the server read with the current session and workspace. Never echo a provider error. */
export function ReadUnavailable({ message }: { message: string }) {
  return (
    <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-12 border border-hairline bg-raised px-6 py-4">
      <p className="t-body text-ink">{message}</p>
      <form method="get">
        <button type="submit" className="focus-ring-canvas t-body-medium text-ink underline">
          Try again
        </button>
      </form>
    </div>
  );
}
