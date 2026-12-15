export default function Loading() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6">
      <div
        role="status"
        aria-live="polite"
        className="flex w-full max-w-sm items-center gap-3 rounded-xl border border-border bg-card p-5 shadow-panel"
      >
        <span
          aria-hidden="true"
          className="size-5 shrink-0 animate-spin rounded-full border-2 border-primary/25 border-t-primary motion-reduce:animate-none"
        />
        <div>
          <p className="font-semibold">Opening MedCore HMS…</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Preparing your secure workspace.
          </p>
        </div>
      </div>
    </main>
  );
}
