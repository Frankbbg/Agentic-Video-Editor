import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--bg)] p-8 text-[var(--text)]">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="max-w-md text-center text-[var(--muted)]">
        The page you requested does not exist or has moved.
      </p>
      <div className="flex gap-3">
        <Link
          href="/"
          className="rounded-md bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-black hover:bg-[var(--accent-dim)]"
        >
          Open editor
        </Link>
        <Link
          href="/settings"
          className="rounded-md border border-[var(--border)] px-4 py-2 text-sm hover:bg-[var(--surface-2)]"
        >
          Settings
        </Link>
        <Link
          href="/export"
          className="rounded-md border border-[var(--border)] px-4 py-2 text-sm hover:bg-[var(--surface-2)]"
        >
          Export
        </Link>
      </div>
    </div>
  );
}
