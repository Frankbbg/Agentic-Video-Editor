export default function Loading() {
  return (
    <div
      className="flex h-screen flex-col items-center justify-center gap-3 bg-[var(--bg)] text-[var(--text)]"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="h-8 w-8 animate-pulse rounded-lg bg-[var(--surface-2)]" />
      <p className="text-sm text-[var(--muted)]">Loading…</p>
      <div className="h-2 w-48 max-w-[80vw] overflow-hidden rounded bg-[var(--surface-2)]">
        <div className="h-full w-1/3 animate-pulse bg-[var(--border)]" />
      </div>
    </div>
  );
}
