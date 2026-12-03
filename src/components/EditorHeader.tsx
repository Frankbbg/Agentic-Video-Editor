"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { IconRedo, IconUndo } from "@/components/icons";

export type ProjectSwitcherItem = {
  id: string;
  name: string;
};

type EditorHeaderProps = {
  projectName: string;
  onRename: (name: string) => void;
  exportSection: React.ReactNode;
  onOpenHelp?: () => void;
  onManualSave?: () => void;
  saveStatus?: "idle" | "saving" | "saved" | "error";
  projects?: ProjectSwitcherItem[];
  activeProjectId?: string;
  projectMenuBusy?: boolean;
  onSwitchProject?: (id: string) => void;
  onCreateProject?: () => void;
  onDeleteProject?: (id: string) => void;
  onSaveAs?: () => void;
  onOpenProjectFile?: () => void;
  onStartNew?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
};

export function EditorHeader({
  projectName,
  onRename,
  exportSection,
  onOpenHelp,
  onManualSave,
  saveStatus = "idle",
  projects,
  activeProjectId,
  projectMenuBusy,
  onSwitchProject,
  onCreateProject,
  onDeleteProject,
  onSaveAs,
  onOpenProjectFile,
  onStartNew,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
}: EditorHeaderProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(projectName);
  const [menuOpen, setMenuOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!editing) setDraft(projectName);
  }, [projectName, editing]);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!fileMenuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (fileMenuRef.current && !fileMenuRef.current.contains(e.target as Node)) {
        setFileMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setFileMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [fileMenuOpen]);

  const commit = useCallback(() => {
    const next = draft.trim() || "Untitled Project";
    onRename(next);
    setEditing(false);
  }, [draft, onRename]);

  const showSwitcher =
    projects != null &&
    projects.length > 0 &&
    onSwitchProject &&
    activeProjectId;

  return (
    <header className="flex h-16 shrink-0 items-center justify-between bg-[var(--surface)] px-4">
      <div className="flex min-w-0 items-center gap-4">
        <Link
          href="/"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-2)] ring-offset-2 ring-offset-[var(--bg)] transition hover:bg-[var(--border)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          aria-label="Home"
          title="Home"
        >
          <span className="text-sm font-bold text-[var(--accent)]">VE</span>
        </Link>

        {showSwitcher && (
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              disabled={projectMenuBusy}
              onClick={() => setMenuOpen((o) => !o)}
              className="ui-quiet"
              aria-expanded={menuOpen}
              aria-haspopup="menu"
            >
              Projects ▾
            </button>
            {menuOpen && (
              <div
                role="menu"
                className="absolute left-0 top-full z-40 mt-2 w-64 rounded-xl bg-[var(--surface-2)] py-2 shadow-lg"
              >
                {projects.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      if (p.id !== activeProjectId) onSwitchProject(p.id);
                    }}
                    className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm transition hover:bg-[var(--surface)] ${
                      p.id === activeProjectId
                        ? "text-[var(--accent)]"
                        : "text-[var(--text)]"
                    }`}
                  >
                    <span className="truncate">{p.name}</span>
                    {p.id === activeProjectId && (
                      <span className="ui-meta uppercase">Active</span>
                    )}
                  </button>
                ))}
                {onCreateProject && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onCreateProject();
                    }}
                    className="w-full px-3 py-2 text-left text-sm text-[var(--text)] hover:bg-[var(--surface)]"
                  >
                    + New project
                  </button>
                )}
                {onDeleteProject &&
                  activeProjectId &&
                  projects.length > 1 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onDeleteProject(activeProjectId);
                      }}
                      className="w-full px-3 py-2 text-left text-sm text-red-300 hover:bg-red-500/10"
                    >
                      Delete active project…
                    </button>
                  )}
              </div>
            )}
          </div>
        )}

        {editing ? (
          <input
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => commit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") {
                setDraft(projectName);
                setEditing(false);
              }
            }}
            className="ui-input min-w-0 max-w-[280px] text-lg font-semibold"
            aria-label="Project name"
          />
        ) : (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="truncate rounded-lg px-2 text-left text-lg font-semibold transition hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
            title={`${projectName} — click to rename`}
          >
            {projectName}
          </button>
        )}
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo || !onUndo}
          title="Undo (Ctrl+Z)"
          aria-label="Undo (Ctrl+Z)"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text)] hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:text-[var(--disabled)]"
        >
          <IconUndo />
        </button>
        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo || !onRedo}
          title="Redo (Ctrl+Shift+Z)"
          aria-label="Redo (Ctrl+Shift+Z)"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text)] hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:text-[var(--disabled)]"
        >
          <IconRedo />
        </button>
        <span className="hidden text-sm text-[var(--muted)] sm:inline" role="status">
          {saveStatus === "saving"
            ? "Saving…"
            : saveStatus === "saved"
              ? "Saved"
              : saveStatus === "error"
                ? "Save failed"
                : "Autosave on"}
        </span>
        <div className="relative" ref={fileMenuRef}>
          <button
            type="button"
            className="ui-quiet text-[var(--text)]"
            aria-expanded={fileMenuOpen}
            aria-haspopup="menu"
            onClick={() => setFileMenuOpen((o) => !o)}
          >
            File ▾
          </button>
          {fileMenuOpen && (
            <div
              role="menu"
              className="absolute right-0 top-full z-40 mt-2 w-44 rounded-xl bg-[var(--surface-2)] py-2 shadow-lg"
            >
              {onStartNew && (
                <button
                  type="button"
                  role="menuitem"
                  className="w-full px-3 py-2 text-left text-sm text-[var(--text)] hover:bg-[var(--surface)]"
                  onClick={() => {
                    setFileMenuOpen(false);
                    onStartNew();
                  }}
                >
                  New
                </button>
              )}
              {onOpenProjectFile && (
                <button
                  type="button"
                  role="menuitem"
                  className="w-full px-3 py-2 text-left text-sm text-[var(--text)] hover:bg-[var(--surface)]"
                  onClick={() => {
                    setFileMenuOpen(false);
                    onOpenProjectFile();
                  }}
                >
                  Open
                </button>
              )}
              {onManualSave && (
                <button
                  type="button"
                  role="menuitem"
                  className="w-full px-3 py-2 text-left text-sm text-[var(--text)] hover:bg-[var(--surface)]"
                  onClick={() => {
                    setFileMenuOpen(false);
                    onManualSave();
                  }}
                >
                  Save
                </button>
              )}
              {onSaveAs && (
                <button
                  type="button"
                  role="menuitem"
                  className="w-full px-3 py-2 text-left text-sm text-[var(--text)] hover:bg-[var(--surface)]"
                  onClick={() => {
                    setFileMenuOpen(false);
                    onSaveAs();
                  }}
                >
                  Save As
                </button>
              )}
            </div>
          )}
        </div>
        {onOpenHelp && (
          <button type="button" onClick={onOpenHelp} className="ui-quiet text-[var(--text)]">
            Help
          </button>
        )}
        <Link href="/settings" className="ui-quiet text-[var(--text)]">
          Settings
        </Link>
        {exportSection}
      </div>
    </header>
  );
}