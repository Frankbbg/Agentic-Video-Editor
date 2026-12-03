"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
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

function clampDimension(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  const clamped = Math.min(4096, Math.max(2, Math.round(raw)));
  return Math.max(2, Math.floor(clamped / 2) * 2);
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

export default function ExportPage() {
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
  const [historyOpen, setHistoryOpen] = useState(true);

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

  const isActiveJob = job?.status === "queued" || job?.status === "running";
  const isBusy = starting || polling || isActiveJob;

  useEffect(() => {
    if (historyOpen) {
      void refreshHistory();
    }
  }, [historyOpen, refreshHistory]);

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

  const etaLabel = formatEtaSec(etaSec);
  const buttonLabel = starting
    ? "Starting…"
    : job?.status === "queued"
      ? "Queued…"
      : job?.status === "running" || polling
        ? `Rendering ${progressPct}%…`
        : "Render";

  return (
    <div className="min-h-screen bg-[var(--bg)] p-8 text-[var(--text)]">
      <div className="mx-auto max-w-xl">
        <div className="mb-6 flex items-center justify-between">
          <h1 className="text-xl font-semibold">Export video</h1>
          <div className="flex gap-3 text-sm">
            <Link href="/" className="text-[var(--muted)] hover:text-[var(--text)]">
              ← Editor
            </Link>
            <Link
              href="/settings"
              className="text-[var(--muted)] hover:text-[var(--text)]"
            >
              Settings
            </Link>
          </div>
        </div>

        <p className="mb-6 text-base text-[var(--muted)]">
          Choose output resolution, frame rate, quality, and encoder preset to
          render your timeline.
        </p>

        <div className="space-y-6 rounded-xl bg-[var(--surface)] p-6">
          <div>
            <label className="mb-2 block text-sm text-[var(--muted)]">
              Filename
            </label>
            <input
              value={exportFilename}
              onChange={(e) => setExportFilename(e.target.value)}
              disabled={isBusy}
              className="ui-input focus:ring-1 focus:ring-[var(--accent)] disabled:opacity-60"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-2 block text-sm text-[var(--muted)]">
                Format
              </label>
              <select
                value={exportFormat}
                onChange={(e) =>
                  handleFormatChange(e.target.value as ExportFormat)
                }
                disabled={isBusy}
                className="ui-input focus:ring-1 focus:ring-[var(--accent)] disabled:opacity-60"
              >
                <option value="mp4">MP4 (H.264 + AAC)</option>
                <option value="webm">WebM (VP9 + Opus)</option>
                <option value="mov">MOV (H.264 + AAC)</option>
              </select>
            </div>
            <div>
              <label className="mb-2 block text-sm text-[var(--muted)]">
                Frame rate (FPS)
              </label>
              <select
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
                disabled={isBusy}
                className="ui-input focus:ring-1 focus:ring-[var(--accent)] disabled:opacity-60"
              >
                <option value={24}>24 fps</option>
                <option value={30}>30 fps</option>
                <option value={60}>60 fps</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-2 block text-sm text-[var(--muted)]">
              Resolution
            </label>
            <select
              value={resPreset}
              onChange={(e) =>
                setResPreset(e.target.value as ResolutionPresetKey)
              }
              disabled={isBusy}
              className="ui-input focus:ring-1 focus:ring-[var(--accent)] disabled:opacity-60"
            >
              {Object.entries(RESOLUTION_PRESETS).map(([key, item]) => (
                <option key={key} value={key}>
                  {item.label}
                </option>
              ))}
              <option value="custom">Custom W×H…</option>
            </select>
          </div>

          {resPreset === "custom" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-2 block text-sm text-[var(--muted)]">
                  Width (px)
                </label>
                <input
                  type="number"
                  min={2}
                  max={4096}
                  step={2}
                  value={customWidth}
                  disabled={isBusy}
                  onChange={(e) =>
                    setCustomWidth(parseInt(e.target.value, 10) || 1280)
                  }
                  className="ui-input disabled:opacity-60"
                />
              </div>
              <div>
                <label className="mb-2 block text-sm text-[var(--muted)]">
                  Height (px)
                </label>
                <input
                  type="number"
                  min={2}
                  max={4096}
                  step={2}
                  value={customHeight}
                  disabled={isBusy}
                  onChange={(e) =>
                    setCustomHeight(parseInt(e.target.value, 10) || 720)
                  }
                  className="ui-input disabled:opacity-60"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-2 block text-sm text-[var(--muted)]">
                Quality (CRF)
              </label>
              <select
                value={crf}
                onChange={(e) => setCrf(Number(e.target.value))}
                disabled={isBusy}
                className="ui-input focus:ring-1 focus:ring-[var(--accent)] disabled:opacity-60"
              >
                {QUALITY_OPTIONS.map((q) => (
                  <option key={q.crf} value={q.crf}>
                    {q.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-2 block text-sm text-[var(--muted)]">
                Encoder speed preset
              </label>
              <select
                value={speedPreset}
                onChange={(e) => setSpeedPreset(e.target.value as ExportPreset)}
                disabled={isBusy}
                className="ui-input focus:ring-1 focus:ring-[var(--accent)] disabled:opacity-60"
              >
                {SPEED_PRESET_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              disabled={isBusy || !exportFilename.trim()}
              onClick={handleRender}
              className="ui-primary"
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
            <div className="space-y-2 border-t border-[var(--border)] pt-3">
              <div className="flex items-center justify-between text-sm text-[var(--muted)]">
                <span>
                  Status:{" "}
                  <span className="font-medium text-[var(--text)]">
                    {job.status}
                  </span>
                </span>
                <span className="font-mono text-xs tabular-nums">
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
                  className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg)]"
                >
                  <div
                    className="h-full bg-[var(--accent)] transition-all duration-300"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              )}
            </div>
          )}

          {error && <p className="text-sm text-red-400">{error}</p>}

          {job?.status === "completed" && job.id && (
            <div className="flex flex-wrap gap-2">
              <Link
                href={`/?watch=${encodeURIComponent(job.id)}`}
                className="ui-quiet"
              >
                Watch in editor
              </Link>
              <a
                href={`/api/render/${encodeURIComponent(job.id)}/download`}
                className="ui-primary"
              >
                Download {job.outputFilename ?? "file"}
              </a>
            </div>
          )}
        </div>

        <div className="mt-6 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen((o) => !o)}
              className="flex items-center gap-1.5 text-sm font-medium text-[var(--text)]"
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
            <ul className="mt-3 space-y-2 text-sm">
              {history.length === 0 && !historyLoading && (
                <li className="text-xs text-[var(--muted)]">
                  No render jobs yet.
                </li>
              )}
              {history.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-4 rounded-xl bg-[var(--surface)] px-4 py-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">
                      {item.outputFilename ?? item.id.slice(0, 8)}
                    </div>
                    <div className="text-xs text-[var(--muted)]">
                      {[
                        item.width && item.height
                          ? `${item.width}×${item.height}`
                          : null,
                        item.fps ? `${item.fps}fps` : null,
                        (item.format ?? item.outputFormat)?.toUpperCase(),
                        item.createdAt
                          ? new Date(item.createdAt).toLocaleString()
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                    {item.status === "failed" && item.error && (
                      <div className="mt-0.5 truncate text-xs text-red-400">
                        {item.error}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span
                      className={`rounded px-2 py-0.5 text-xs font-medium ${statusBadgeClass(item.status)}`}
                    >
                      {item.status === "running" && item.progressPct != null
                        ? `${item.progressPct}%`
                        : item.status}
                    </span>
                    {item.status === "completed" && item.downloadReady && (
                      <>
                        <Link
                          href={`/?watch=${encodeURIComponent(item.id)}`}
                          className="text-xs font-medium text-[var(--text)] hover:underline"
                        >
                          Watch
                        </Link>
                        <a
                          href={`/api/render/${encodeURIComponent(item.id)}/download`}
                          className="text-xs font-medium text-[var(--accent)] hover:underline"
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
