"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import {
  formatEtaSec,
  useRenderJob,
  type ExportPreset,
} from "@/hooks/useRenderJob";
import {
  DEFAULT_EXPORT_FORMAT,
  ensureOutputExtension,
  type ExportFormat,
} from "@/render/export-format";

type ResolutionPresetKey =
  | "720p"
  | "1080p"
  | "4k"
  | "vertical"
  | "square"
  | "custom";

const RESOLUTION_PRESETS: Record<
  Exclude<ResolutionPresetKey, "custom">,
  { label: string; width: number; height: number }
> = {
  "720p": { label: "720p (1280×720)", width: 1280, height: 720 },
  "1080p": { label: "1080p (1920×1080)", width: 1920, height: 1080 },
  "4k": { label: "4K (3840×2160)", width: 3840, height: 2160 },
  vertical: { label: "Vertical 9:16 (1080×1920)", width: 1080, height: 1920 },
  square: { label: "Square 1:1 (1080×1080)", width: 1080, height: 1080 },
};

const QUALITY_OPTIONS = [
  { label: "High (CRF 18)", crf: 18 },
  { label: "Balanced (CRF 22)", crf: 22 },
  { label: "Compact (CRF 28)", crf: 28 },
] as const;

const SPEED_PRESET_OPTIONS: Array<{ value: ExportPreset; label: string }> = [
  { value: "ultrafast", label: "Ultrafast" },
  { value: "superfast", label: "Superfast" },
  { value: "veryfast", label: "Veryfast (default)" },
  { value: "faster", label: "Faster" },
  { value: "fast", label: "Fast" },
  { value: "medium", label: "Medium" },
  { value: "slow", label: "Slow (best compression)" },
];

export type WatchExportTarget = {
  id: string;
  outputFilename?: string;
};

type ExportPopoverProps = {
  open: boolean;
  onClose: () => void;
  triggerRef?: React.RefObject<HTMLElement | null>;
  onWatchExport?: (target: WatchExportTarget) => void;
};

function clampDimension(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  const clamped = Math.min(4096, Math.max(2, Math.round(raw)));
  return Math.max(2, Math.floor(clamped / 2) * 2);
}

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => !el.hasAttribute("disabled") && el.tabIndex !== -1);
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case "completed":
      return "bg-emerald-500/20 text-emerald-300";
    case "running":
    case "queued":
      return "bg-amber-500/20 text-amber-200";
    case "cancelled":
      return "bg-zinc-500/25 text-zinc-300";
    default:
      return "bg-red-500/20 text-red-300";
  }
}

export function ExportPopover({
  open,
  onClose,
  triggerRef,
  onWatchExport,
}: ExportPopoverProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const filenameInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const filenameId = useId();
  const formatId = useId();
  const fpsId = useId();
  const resolutionId = useId();
  const qualityId = useId();
  const speedId = useId();
  const customWidthId = useId();
  const customHeightId = useId();
  const [exportFormat, setExportFormat] = useState<ExportFormat>(
    DEFAULT_EXPORT_FORMAT,
  );
  const [exportFilename, setExportFilename] = useState("export.mp4");
  const [resPreset, setResPreset] = useState<ResolutionPresetKey>("1080p");
  const [customWidth, setCustomWidth] = useState(1920);
  const [customHeight, setCustomHeight] = useState(1080);
  const [fps, setFps] = useState<number>(30);
  const [crf, setCrf] = useState<number>(22);
  const [speedPreset, setSpeedPreset] = useState<ExportPreset>("veryfast");
  const [historyOpen, setHistoryOpen] = useState(false);
  const prevJobStatusRef = useRef<string | null>(null);

  const {
    job,
    starting,
    polling,
    cancelling,
    error,
    progressPct,
    etaSec,
    history,
    historyLoading,
    startExport,
    cancelJob,
    refreshHistory,
  } = useRenderJob();

  useEffect(() => {
    if (!job) return;
    const prev = prevJobStatusRef.current;
    prevJobStatusRef.current = job.status;
    if (
      onWatchExport &&
      job.status === "completed" &&
      prev &&
      prev !== "completed"
    ) {
      onWatchExport({ id: job.id, outputFilename: job.outputFilename });
    }
  }, [job, onWatchExport]);

  const isActiveJob = job?.status === "queued" || job?.status === "running";
  const isBusy = starting || polling || isActiveJob;

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const triggerEl = triggerRef?.current ?? null;
    const focusTimer = window.setTimeout(() => {
      filenameInputRef.current?.focus();
    }, 0);

    const onDoc = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapRef.current?.contains(target)) return;
      if (triggerRef?.current?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusable = getFocusableElements(dialogRef.current);
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey);
      if (triggerEl) {
        triggerEl.focus();
      } else {
        previousFocus?.focus();
      }
    };
  }, [open, onClose, triggerRef]);

  useEffect(() => {
    if (open && historyOpen) {
      void refreshHistory();
    }
  }, [open, historyOpen, refreshHistory]);

  const handleFormatChange = (nextFormat: ExportFormat) => {
    setExportFormat(nextFormat);
    setExportFilename((prev) => ensureOutputExtension(prev, nextFormat));
  };

  const handleRender = () => {
    const normalized = ensureOutputExtension(exportFilename, exportFormat);
    setExportFilename(normalized);
    const dims =
      resPreset === "custom"
        ? {
            width: clampDimension(customWidth, 1280),
            height: clampDimension(customHeight, 720),
          }
        : RESOLUTION_PRESETS[resPreset];

    void startExport({
      outputFilename: normalized,
      format: exportFormat,
      width: dims.width,
      height: dims.height,
      fps,
      crf,
      preset: speedPreset,
    });
  };

  if (!open) return null;

  const etaLabel = formatEtaSec(etaSec);
  const buttonLabel = starting
    ? "Starting…"
    : job?.status === "queued"
      ? "Queued…"
      : job?.status === "running" || polling
        ? `Rendering ${progressPct}%…`
        : "Render";

  return (
    <div className="relative" ref={wrapRef}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="absolute right-0 top-full z-50 mt-2 max-h-[82vh] w-[28rem] overflow-y-auto rounded-xl bg-[var(--surface-2)] p-4 shadow-lg"
      >
        <p id={titleId} className="text-base font-medium text-[var(--text)]">
          Configure resolution, framerate, and quality, then start export.
        </p>
        <Link
          href="/export"
          className="mb-4 mt-2 inline-flex text-sm text-[var(--text)] underline"
        >
          Open the full export page
        </Link>

        <label htmlFor={filenameId} className="mb-2 block text-sm text-[var(--muted)]">
          Filename
        </label>
        <input
          ref={filenameInputRef}
          id={filenameId}
          value={exportFilename}
          onChange={(e) => setExportFilename(e.target.value)}
          disabled={isBusy}
          className="ui-input mb-4 disabled:opacity-60"
        />

        <div className="mb-2 grid grid-cols-2 gap-4">
          <div>
            <label htmlFor={formatId} className="mb-2 block text-sm text-[var(--muted)]">
              Format
            </label>
            <select
              id={formatId}
              value={exportFormat}
              onChange={(e) =>
                handleFormatChange(e.target.value as ExportFormat)
              }
              disabled={isBusy}
              className="ui-input disabled:opacity-60"
            >
              <option value="mp4">MP4 (H.264 + AAC)</option>
              <option value="webm">WebM (VP9 + Opus)</option>
              <option value="mov">MOV (H.264 + AAC)</option>
            </select>
          </div>
          <div>
            <label htmlFor={fpsId} className="mb-2 block text-sm text-[var(--muted)]">
              FPS
            </label>
            <select
              id={fpsId}
              value={fps}
              onChange={(e) => setFps(Number(e.target.value))}
              disabled={isBusy}
              className="ui-input disabled:opacity-60"
            >
              <option value={24}>24 fps</option>
              <option value={30}>30 fps</option>
              <option value={60}>60 fps</option>
            </select>
          </div>
        </div>

        <label htmlFor={resolutionId} className="mb-2 block text-sm text-[var(--muted)]">
          Resolution
        </label>
        <select
          id={resolutionId}
          value={resPreset}
          onChange={(e) => setResPreset(e.target.value as ResolutionPresetKey)}
          disabled={isBusy}
          className="ui-input mb-4 disabled:opacity-60"
        >
          {Object.entries(RESOLUTION_PRESETS).map(([key, item]) => (
            <option key={key} value={key}>
              {item.label}
            </option>
          ))}
          <option value="custom">Custom W×H…</option>
        </select>

        {resPreset === "custom" && (
          <div className="mb-2 grid grid-cols-2 gap-4">
            <label htmlFor={customWidthId} className="text-sm text-[var(--muted)]">
              Width
              <input
                id={customWidthId}
                type="number"
                min={2}
                max={4096}
                step={2}
                value={customWidth}
                disabled={isBusy}
                onChange={(e) =>
                  setCustomWidth(parseInt(e.target.value, 10) || 1280)
                }
                className="ui-input mt-2 text-[var(--text)] disabled:opacity-60"
              />
            </label>
            <label htmlFor={customHeightId} className="text-sm text-[var(--muted)]">
              Height
              <input
                id={customHeightId}
                type="number"
                min={2}
                max={4096}
                step={2}
                value={customHeight}
                disabled={isBusy}
                onChange={(e) =>
                  setCustomHeight(parseInt(e.target.value, 10) || 720)
                }
                className="ui-input mt-2 text-[var(--text)] disabled:opacity-60"
              />
            </label>
          </div>
        )}

        <div className="mb-3 grid grid-cols-2 gap-4">
          <div>
            <label htmlFor={qualityId} className="mb-2 block text-sm text-[var(--muted)]">
              Quality
            </label>
            <select
              id={qualityId}
              value={crf}
              onChange={(e) => setCrf(Number(e.target.value))}
              disabled={isBusy}
              className="ui-input disabled:opacity-60"
            >
              {QUALITY_OPTIONS.map((q) => (
                <option key={q.crf} value={q.crf}>
                  {q.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={speedId} className="mb-2 block text-sm text-[var(--muted)]">
              Encoder speed
            </label>
            <select
              id={speedId}
              value={speedPreset}
              onChange={(e) => setSpeedPreset(e.target.value as ExportPreset)}
              disabled={isBusy}
              className="ui-input disabled:opacity-60"
            >
              {SPEED_PRESET_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isBusy || !exportFilename.trim()}
            onClick={handleRender}
            className="ui-primary flex-1"
          >
            {buttonLabel}
          </button>
          {isActiveJob && (
            <button
              type="button"
              disabled={cancelling}
              onClick={() => void cancelJob()}
              className="ui-quiet text-red-300"
            >
              {cancelling ? "Cancelling…" : "Cancel"}
            </button>
          )}
        </div>

        {job && (
          <div className="mt-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[var(--muted)]">
              <span>
                Status:{" "}
                <span className="font-medium text-[var(--text)]">
                  {job.status}
                </span>
              </span>
              <span className="font-mono tabular-nums">
                {progressPct}%
                {isActiveJob && etaLabel ? ` · ETA ${etaLabel}` : ""}
              </span>
            </div>
            {(isActiveJob || job.status === "completed") && (
              <div
                role="progressbar"
                aria-valuenow={progressPct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Render progress"
                className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg)]"
              >
                <div
                  className="h-full bg-[var(--accent)] transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            )}
          </div>
        )}

        {error && <p className="mt-1.5 text-xs text-red-400">{error}</p>}

        {job?.status === "completed" && job.id && (
          <div className="mt-2 flex gap-2">
            {onWatchExport && (
              <button
                type="button"
                onClick={() =>
                  onWatchExport({
                    id: job.id,
                    outputFilename: job.outputFilename,
                  })
                }
                className="ui-quiet flex-1 text-[var(--text)]"
              >
                Watch
              </button>
            )}
            <a
              href={`/api/render/${encodeURIComponent(job.id)}/download`}
              className="ui-primary flex-1"
            >
              Download {job.outputFilename ?? "file"}
            </a>
          </div>
        )}

        <div className="mt-3 border-t border-[var(--border)] pt-2">
          <div className="flex items-center justify-between">
            <button
              type="button"
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen((o) => !o)}
              className="flex h-9 items-center gap-2 text-sm font-medium text-[var(--muted)] hover:text-[var(--text)]"
            >
              <span>{historyOpen ? "▾" : "▸"}</span>
              <span>Recent Exports</span>
            </button>
            {historyOpen && (
              <button
                type="button"
                disabled={historyLoading}
                onClick={() => void refreshHistory()}
                className="h-9 px-3 text-sm text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50"
              >
                {historyLoading ? "Refreshing…" : "Refresh"}
              </button>
            )}
          </div>

          {historyOpen && (
            <ul className="mt-2 max-h-40 space-y-1.5 overflow-y-auto text-xs">
              {history.length === 0 && !historyLoading && (
                <li className="text-[var(--muted)]">No exports yet.</li>
              )}
              {history.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-4 rounded-xl bg-[var(--bg)] px-3 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[var(--text)]">
                      {item.outputFilename ?? item.id.slice(0, 8)}
                    </div>
                    <div className="text-xs text-[var(--muted)]">
                      {[
                        item.width && item.height
                          ? `${item.width}×${item.height}`
                          : null,
                        item.fps ? `${item.fps}fps` : null,
                        (item.format ?? item.outputFormat)?.toUpperCase(),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 text-xs font-medium ${statusBadgeClass(item.status)}`}
                    >
                      {item.status === "running" && item.progressPct != null
                        ? `${item.progressPct}%`
                        : item.status}
                    </span>
                    {item.status === "completed" && item.downloadReady && (
                      <>
                        {onWatchExport && (
                          <button
                            type="button"
                            onClick={() =>
                              onWatchExport({
                                id: item.id,
                                outputFilename: item.outputFilename,
                              })
                            }
                            className="text-sm font-medium text-[var(--text)] hover:underline"
                          >
                            Watch
                          </button>
                        )}
                        <a
                          href={`/api/render/${encodeURIComponent(item.id)}/download`}
                          className="text-sm font-medium text-[var(--accent)] hover:underline"
                        >
                          Download
                        </a>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
