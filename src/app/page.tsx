"use client";

import { useEffect, useState } from "react";
import { EditorShell } from "@/components/EditorShell";

/**
 * Mount the editor only after hydration so:
 * - The heavy client tree is not in the server HTML (fewer extension-injected attr mismatches).
 * - We avoid `next/dynamic` + `ssr: false` edge cases that can break dev / HMR.
 */
export default function Home() {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) {
    return (
      <div
        className="flex h-screen flex-col items-center justify-center gap-3 bg-[var(--bg)] text-[var(--text)]"
        suppressHydrationWarning
        role="status"
        aria-busy="true"
      >
        <div className="h-8 w-8 animate-pulse rounded-lg bg-[var(--surface-2)]" />
        <p className="text-sm text-[var(--muted)]">Loading editor…</p>
      </div>
    );
  }

  return <EditorShell />;
}
