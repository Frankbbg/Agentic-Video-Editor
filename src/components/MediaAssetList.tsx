"use client";

import { memo, useMemo, useState } from "react";
import type { Asset, MediaType } from "@/lib/project-types";
import { formatTimeHMS } from "@/lib/time-format";
import { ASSET_DRAG_MIME } from "@/components/timeline/InteractiveTimeline";

export type MediaAssetListProps = {
  assets: Asset[];
  duplicateNames: Map<string, number>;
  selectedMediaId: string | null;
  removeAssetBusy: boolean;
  uploadBusy: boolean;
  uploadProgressLabel?: string | null;
  dropActive?: boolean;
  onSelectMedia: (assetId: string) => void;
  onAddToTimeline: (assetId: string) => void;
  onRemoveAsset: (assetId: string, filename: string) => void;
  onDragAssetStart: (assetId: string) => void;
  onDragAssetEnd: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
};

type SortKey = "name" | "type" | "duration";

function effectiveMediaType(asset: Asset): MediaType {
  return asset.mediaType ?? "video";
}

export const MediaAssetList = memo(function MediaAssetList({
  assets,
  duplicateNames,
  selectedMediaId,
  removeAssetBusy,
  uploadBusy,
  uploadProgressLabel,
  dropActive,
  onSelectMedia,
  onAddToTimeline,
  onRemoveAsset,
  onDragAssetStart,
  onDragAssetEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}: MediaAssetListProps) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("name");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let rows = assets;
    if (q) {
      rows = rows.filter((a) => a.filename.toLowerCase().includes(q));
    }
    const sorted = [...rows];
    sorted.sort((a, b) => {
      if (sort === "type") {
        return effectiveMediaType(a).localeCompare(effectiveMediaType(b));
      }
      if (sort === "duration") {
        return (b.durationSec ?? 0) - (a.durationSec ?? 0);
      }
      return a.filename.localeCompare(b.filename, undefined, {
        sensitivity: "base",
      });
    });
    return sorted;
  }, [assets, query, sort]);

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col overflow-hidden ${dropActive ? "bg-[var(--accent)]/5 ring-1 ring-inset ring-[var(--accent)]/40" : ""}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="shrink-0 space-y-4 px-4 py-4">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search media…"
          className="ui-input"
          aria-label="Search media assets"
        />
        <div className="flex items-center gap-4 text-sm text-[var(--muted)]">
          <label htmlFor="media-sort">Sort</label>
          <select
            id="media-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            className="ui-input"
          >
            <option value="name">Name</option>
            <option value="type">Type</option>
            <option value="duration">Duration</option>
          </select>
        </div>
        {uploadBusy && uploadProgressLabel && (
          <p className="text-sm text-[var(--accent)]" role="status">
            {uploadProgressLabel}
          </p>
        )}
        {dropActive && (
          <p className="text-sm text-[var(--accent)]">Drop files to import…</p>
        )}
      </div>

      <ul className="min-h-0 flex-1 overflow-y-auto p-4 text-base">
        {filtered.length === 0 && (
          <li className="text-[var(--muted)]">
            {assets.length === 0
              ? "No assets. Drop files here or use + to import."
              : "No assets match your search."}
          </li>
        )}
        {filtered.map((a) => {
          const dup = (duplicateNames.get(a.filename) ?? 0) > 1;
          const mediaType = effectiveMediaType(a);
          const showThumb = mediaType === "video" || mediaType === "image";
          const showWave = mediaType === "audio" || mediaType === "video";

          return (
            <li
              key={a.id}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(ASSET_DRAG_MIME, a.id);
                e.dataTransfer.setData("text/plain", a.id);
                e.dataTransfer.effectAllowed = "copy";
                onDragAssetStart(a.id);
              }}
              onDragEnd={onDragAssetEnd}
              className={`mb-4 flex cursor-grab items-center gap-4 rounded-xl p-4 transition active:cursor-grabbing ${
                selectedMediaId === a.id
                  ? "bg-[var(--bg)] ring-2 ring-[var(--accent)]"
                  : "bg-[var(--surface-2)] hover:bg-[var(--bg)]"
              }`}
              onClick={() => onSelectMedia(a.id)}
            >
              {(showThumb || showWave) && (
                <div className="h-16 w-24 shrink-0 overflow-hidden rounded-lg bg-black/40">
                  {showThumb ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`/api/media/thumbnail/${a.id}`}
                      alt=""
                      className="h-full w-full object-cover"
                      loading="lazy"
                      draggable={false}
                    />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={`/api/media/waveform/${a.id}`}
                      alt=""
                      className="h-full w-full object-cover opacity-90"
                      loading="lazy"
                      draggable={false}
                    />
                  )}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div
                  className="line-clamp-2 break-words font-medium"
                  title={a.filename}
                >
                  {dup ? (
                    <span>
                      {a.filename.slice(0, 48)}
                      {a.filename.length > 48 ? "…" : ""}
                      <span className="text-[var(--muted)]">
                        {" "}
                        ({a.id.slice(0, 8)})
                      </span>
                    </span>
                  ) : (
                    <span>{a.filename}</span>
                  )}
                </div>
                <div className="mt-1 text-xs text-[var(--muted)]">
                  {[
                    mediaType !== "video" ? mediaType.toUpperCase() : null,
                    a.durationSec != null && Number.isFinite(a.durationSec)
                      ? formatTimeHMS(a.durationSec)
                      : mediaType === "image"
                        ? "Still"
                        : "—",
                    a.width != null && a.height != null
                      ? `${a.width}×${a.height}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
                {showWave && mediaType === "audio" && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/media/waveform/${a.id}`}
                    alt=""
                    className="mt-1 h-6 w-full max-w-[200px] rounded opacity-90"
                    loading="lazy"
                    draggable={false}
                  />
                )}
                <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  disabled={removeAssetBusy || uploadBusy}
                  className="ui-quiet text-[var(--text)]"
                  aria-label={`Add ${a.filename} to timeline`}
                  title="Add to timeline"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAddToTimeline(a.id);
                  }}
                >
                  Add
                </button>
                <button
                  type="button"
                  disabled={removeAssetBusy || uploadBusy}
                  className="ui-quiet text-red-300"
                  aria-label={`Remove ${a.filename}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveAsset(a.id, a.filename);
                  }}
                >
                  Remove
                </button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
});