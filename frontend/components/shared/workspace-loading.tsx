/** Public, identity-free fallback. Never display an old account, role, menu or record. */
export function WorkspaceLoading({
  label = 'Opening workspace…',
}: {
  label?: string;
}) {
  return (
    <div role="status" aria-live="polite" className="min-h-dvh bg-background">
      <aside
        aria-hidden="true"
        className="fixed inset-y-0 left-0 z-30 hidden w-60 space-y-1 bg-linear-to-b from-[#064c51] to-[#095e61] px-3 py-5 lg:block"
      >
        <div className="mx-2 mb-8 h-10 w-40 rounded-lg bg-white/15" />
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="h-10 rounded-lg bg-white/10" />
        ))}
      </aside>
      <div className="min-w-0 lg:pl-60">
        <div
          aria-hidden="true"
          className="sticky top-0 z-20 flex min-h-16 items-center gap-3 border-b border-border bg-card px-4 py-2 sm:gap-4 sm:px-6"
        >
          <div className="size-9 shrink-0 rounded-md bg-muted lg:hidden" />
          <div className="hidden h-4 w-36 shrink-0 rounded-md bg-muted xl:block" />
          <div className="h-9 max-w-lg min-w-0 flex-1 rounded-md border border-border bg-muted" />
          <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
            <div className="size-9 rounded-md bg-muted" />
            <div className="size-9 rounded-full bg-muted" />
            <div className="hidden h-7 w-24 rounded-md bg-muted sm:block" />
          </div>
        </div>
        <div className="mx-auto min-w-0 max-w-[100rem] space-y-5 px-4 py-5 sm:px-6 sm:py-6">
          <div className="flex min-h-12 items-center gap-3">
            <span
              className="size-5 shrink-0 animate-spin rounded-full border-2 border-primary/25 border-t-primary motion-reduce:animate-none"
              aria-hidden="true"
            />
            <p className="font-medium text-muted-foreground">{label}</p>
          </div>
          <div aria-hidden="true" className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-3">
              {Array.from({ length: 3 }, (_, index) => (
                <div
                  key={index}
                  className="h-28 rounded-xl border border-border bg-card p-5 shadow-panel"
                >
                  <div className="h-4 w-2/3 rounded bg-muted" />
                  <div className="mt-4 h-7 w-1/3 rounded bg-muted" />
                </div>
              ))}
            </div>
            <div className="min-h-52 space-y-4 rounded-xl border border-border bg-card p-5 shadow-panel">
              <div className="h-4 w-2/5 rounded-md bg-muted" />
              <div className="h-9 w-full rounded-md bg-muted" />
              <div className="h-9 w-4/5 rounded-md bg-muted" />
              <div className="h-9 w-full rounded-md bg-muted" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
