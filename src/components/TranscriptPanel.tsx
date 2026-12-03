"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  CaptionStyle,
  ProjectState,
  SubtitleCue,
} from "@/lib/project-types";
import { cuesToSrt, parseSrtToCues } from "@/lib/srt-text";
import { formatTimeHMS } from "@/lib/time-format";

const CAPTION_STYLE_OPTIONS: { id: "" | CaptionStyle; label: string }[] = [
  { id: "", label: "Default" },
  { id: "lower-third", label: "Lower third" },
  { id: "bold-center", label: "Bold center" },
  { id: "outline", label: "Outline" },
];

type SilenceRange = { startSec: number; endSec: number; durationSec: number };

function findClipStartSec(project: ProjectState, clipId: string): number | null {
  for (const track of project.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return clip.startSec;
  }
  return null;
}

export type TranscriptPanelProps = {
  project: ProjectState;
  selectedClipId: string | null;
  playheadSec: number;
  onSeekToTime: (timelineSec: number) => void;
  onProjectMutated: (project: ProjectState) => void;
  onApplySilenceCuts?: (ranges: SilenceRange[]) => string | Promise<string>;
};

export function TranscriptPanel({
  project,
  selectedClipId,
  playheadSec,
  onSeekToTime,
  onProjectMutated,
  onApplySilenceCuts,
}: TranscriptPanelProps) {
  const [busy, setBusy] = useState<"transcript" | "subtitles" | "silences" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [draftCues, setDraftCues] = useState<SubtitleCue[] | null>(null);
  const [silenceRanges, setSilenceRanges] = useState<SilenceRange[] | null>(
    null,
  );
  const [cutSummary, setCutSummary] = useState<string | null>(null);

  const cues = useMemo(() => {
    if (!selectedClipId) return [];
    if (draftCues?.length) return draftCues;
    const meta = project.clipMetadata?.[selectedClipId];
    if (meta?.subtitleCues?.length) return meta.subtitleCues;
    if (meta?.subtitles) return parseSrtToCues(meta.subtitles);
    return [];
  }, [draftCues, project.clipMetadata, selectedClipId]);

  const clipTimelineStart = selectedClipId
    ? findClipStartSec(project, selectedClipId)
    : null;

  const captionStyle = selectedClipId
    ? (project.clipMetadata?.[selectedClipId]?.captionStyle ?? "")
    : "";

  useEffect(() => {
    setCutSummary(null);
    setSilenceRanges(null);
    setDraftCues(null);
  }, [selectedClipId]);

  const runTranscript = useCallback(
    async (applySubtitles: boolean) => {
      if (!selectedClipId) return;
      setError(null);
      setBusy(applySubtitles ? "subtitles" : "transcript");
      try {
        const res = await fetch("/api/transcript", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clipId: selectedClipId, applySubtitles }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          cues?: SubtitleCue[];
          project?: ProjectState;
        };
        if (!res.ok || data.error) {
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }
        if (data.cues?.length) setDraftCues(data.cues);
        if (data.project) onProjectMutated(data.project);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Transcription failed");
      } finally {
        setBusy(null);
      }
    },
    [onProjectMutated, selectedClipId],
  );

  const runSilences = useCallback(async () => {
    if (!selectedClipId) return;
    setError(null);
    setBusy("silences");
    try {
      const res = await fetch("/api/silences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clipId: selectedClipId }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        silences?: { startSec: number; endSec: number; durationSec: number }[];
      };
      if (!res.ok || data.error) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const ranges = data.silences ?? [];
      setSilenceRanges(ranges);
      if (!ranges.length) {
        setCutSummary("No silences long enough to cut.");
        return;
      }
      if (onApplySilenceCuts) {
        setCutSummary(await onApplySilenceCuts(ranges));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Silence detection failed");
    } finally {
      setBusy(null);
    }
  }, [onApplySilenceCuts, selectedClipId]);

  const commitCueText = useCallback(
    (index: number, raw: string) => {
      if (!selectedClipId) return;
      const text = raw.trim();
      if (!text || cues[index]?.text === text) return;
      const next = structuredClone(project);
      const meta = { ...(next.clipMetadata?.[selectedClipId] ?? {}) };
      const base = cues.map((c) => ({ ...c }));
      base[index] = { ...base[index], text };
      meta.subtitleCues = base;
      meta.subtitles = cuesToSrt(base);
      next.clipMetadata = {
        ...(next.clipMetadata ?? {}),
        [selectedClipId]: meta,
      };
      onProjectMutated(next);
    },
    [cues, onProjectMutated, project, selectedClipId],
  );

  const commitCaptionStyle = useCallback(
    (style: "" | CaptionStyle) => {
      if (!selectedClipId) return;
      const next = structuredClone(project);
      const meta = { ...(next.clipMetadata?.[selectedClipId] ?? {}) };
      if (!style) delete meta.captionStyle;
      else meta.captionStyle = style;
      next.clipMetadata = {
        ...(next.clipMetadata ?? {}),
        [selectedClipId]: meta,
      };
      onProjectMutated(next);
    },
    [onProjectMutated, project, selectedClipId],
  );

  const seekCue = useCallback(
    (cueStartClipRelative: number) => {
      if (clipTimelineStart == null) return;
      onSeekToTime(clipTimelineStart + cueStartClipRelative);
    },
    [clipTimelineStart, onSeekToTime],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden text-base">
      <div className="shrink-0 space-y-4 p-4">
        <p className="text-[var(--muted)]">
          {selectedClipId
            ? "Clip subtitles and transcript"
            : "Select a clip on the timeline"}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!selectedClipId || busy != null}
            onClick={() => void runTranscript(false)}
            className="ui-quiet text-[var(--text)]"
          >
            {busy === "transcript" ? "Generating…" : "Generate transcript"}
          </button>
          <button
            type="button"
            disabled={!selectedClipId || busy != null}
            onClick={() => void runTranscript(true)}
            className="ui-quiet text-[var(--text)]"
          >
            {busy === "subtitles" ? "Applying…" : "Generate subtitles"}
          </button>
          <button
            type="button"
            disabled={!selectedClipId || busy != null}
            onClick={() => void runSilences()}
            className="ui-quiet text-[var(--text)]"
          >
            {busy === "silences" ? "Scanning…" : "Cut silences"}
          </button>
        </div>
        <label className="block text-sm text-[var(--muted)]">
          Caption style
          <select
            aria-label="Caption style"
            disabled={!selectedClipId}
            value={captionStyle}
            onChange={(e) =>
              commitCaptionStyle(e.target.value as "" | CaptionStyle)
            }
            className="ui-input mt-2 disabled:opacity-40"
          >
            {CAPTION_STYLE_OPTIONS.map((opt) => (
              <option key={opt.id || "default"} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        {cutSummary ? (
          <p className="text-base text-[var(--text)]">{cutSummary}</p>
        ) : null}
        {error ? <p className="text-base text-red-400">{error}</p> : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {cues.length === 0 ? (
          <p className="text-[var(--muted)]">
            No cues yet. Generate a transcript or subtitles for the selected clip.
          </p>
        ) : (
          <ul className="space-y-4">
            {cues.map((cue, i) => {
              const active =
                clipTimelineStart != null &&
                playheadSec >= clipTimelineStart + cue.startSec &&
                playheadSec < clipTimelineStart + cue.endSec;
              return (
                <li
                  key={`${cue.startSec}-${i}`}
                  className={`rounded-xl px-4 py-3 ${
                    active
                      ? "bg-[var(--bg)] ring-2 ring-[var(--accent)]"
                      : "bg-[var(--surface-2)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => seekCue(cue.startSec)}
                    className="h-9 font-mono text-sm text-[var(--accent)] hover:underline"
                  >
                    {formatTimeHMS(cue.startSec)}
                  </button>
                  <input
                    aria-label={`Caption text at ${formatTimeHMS(cue.startSec)}`}
                    key={`${selectedClipId}-${i}-${cue.text}`}
                    defaultValue={cue.text}
                    onFocus={() => seekCue(cue.startSec)}
                    onBlur={(e) => commitCueText(i, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    className="mt-2 w-full rounded-lg bg-transparent px-0 py-2 text-base text-[var(--text)] outline-none focus:bg-[var(--bg)]"
                  />
                </li>
              );
            })}
          </ul>
        )}

        {silenceRanges && silenceRanges.length > 0 ? (
          <div className="mt-4 border-t border-[var(--border)] pt-3">
            <p className="mb-2 text-sm font-medium text-[var(--muted)]">
              Detected silences (source times)
            </p>
            <ul className="space-y-1 font-mono text-xs text-[var(--muted)]">
              {silenceRanges.map((s, i) => (
                <li key={`${s.startSec}-${i}`}>
                  {formatTimeHMS(s.startSec)} → {formatTimeHMS(s.endSec)} (
                  {s.durationSec.toFixed(2)}s)
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}