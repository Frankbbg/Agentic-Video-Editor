"use client";

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AspectRatioPreset,
  Clip,
  ClipEffects,
  ProjectState,
  TextOverlay,
  Track,
} from "@/lib/project-types";
import type { EditorContext } from "@/ai/providers/types";
import { defaultProjectState } from "@/lib/project-defaults";
import {
  addClipToTrack,
  addTrackToProject,
  deleteClip,
  deleteTrackFromProject,
  cutSilencesFromClip,
  duplicateClip,
  findClipInProject,
  moveClip,
  normalizeTextOverlayInput,
  rippleDeleteClip,
  splitClipAtPlayhead,
  trimClip,
} from "@/lib/timeline-mutations";
import { formatTimeHMS } from "@/lib/time-format";
import { UPLOAD_ACCEPT_ATTR } from "@/lib/media-accept";
import { AiChatSidebar, type ChatMessage } from "@/components/ai/AiChatSidebar";
import { ClipInspector } from "@/components/ClipInspector";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  EditorHeader,
  type ProjectSwitcherItem,
} from "@/components/EditorHeader";
import { ExportPopover } from "@/components/ExportPopover";
import {
  PreviewPlayer,
  type PreviewClip,
} from "@/components/preview/PreviewPlayer";
import { MediaAssetList } from "@/components/MediaAssetList";
import { TranscriptPanel } from "@/components/TranscriptPanel";
import {
  InteractiveTimeline,
  TRACK_HEADER_WIDTH_PX,
} from "@/components/timeline/InteractiveTimeline";

const LEFT_TAB_KEY = "veai-left-tab-v1";
const CHAT_INPUT_STORAGE_KEY = "veai-chat-input-v1";
const PLAYHEAD_PERSIST_DEBOUNCE_MS = 600;

const MemoEditorHeader = memo(EditorHeader);

function findSplittableClipAtPlayhead(
  project: ProjectState,
  tSec: number,
  selectedClipId: string | null,
  selectedTrackId: string | null,
): { clip: Clip; trackId: string } | null {
  const isStrictlyInside = (clip: Clip) =>
    tSec > clip.startSec && tSec < clip.startSec + clip.durationSec;

  // 1. Prefer the selected clip if playhead lies strictly inside it.
  if (selectedClipId) {
    for (const track of project.tracks) {
      const clip = track.clips.find((c) => c.id === selectedClipId);
      if (clip && isStrictlyInside(clip)) {
        return { clip, trackId: track.id };
      }
    }
  }

  // 2. Next prefer a clip on the selected track under the playhead.
  if (selectedTrackId) {
    const track = project.tracks.find((t) => t.id === selectedTrackId);
    if (track) {
      const clip = track.clips.find(isStrictlyInside);
      if (clip) {
        return { clip, trackId: track.id };
      }
    }
  }

  // 3. Fall back to any clip across all tracks under the playhead.
  for (const track of project.tracks) {
    const clip = track.clips.find(isStrictlyInside);
    if (clip) {
      return { clip, trackId: track.id };
    }
  }
  return null;
}

function pruneDeletedAssetFromSnapshot(
  snapshot: ProjectState,
  assetId: string,
): ProjectState {
  const removedClipIds = new Set<string>();
  const nextTracks = snapshot.tracks.map((track) => {
    const kept = track.clips.filter((clip) => {
      if (clip.assetId === assetId) {
        removedClipIds.add(clip.id);
        return false;
      }
      return true;
    });
    return kept.length === track.clips.length
      ? track
      : { ...track, clips: kept };
  });

  const nextAssets = snapshot.assets.filter((a) => a.id !== assetId);

  let nextMeta = snapshot.clipMetadata;
  if (nextMeta && removedClipIds.size > 0) {
    nextMeta = { ...nextMeta };
    for (const cid of removedClipIds) {
      delete nextMeta[cid];
    }
  }

  const nextTransitions =
    snapshot.transitions && removedClipIds.size > 0
      ? snapshot.transitions.filter(
          (tr) =>
            !removedClipIds.has(tr.fromClipId) &&
            !removedClipIds.has(tr.toClipId),
        )
      : snapshot.transitions;

  return {
    ...snapshot,
    assets: nextAssets,
    tracks: nextTracks,
    clipMetadata: nextMeta,
    transitions: nextTransitions,
  };
}

function applyClipMetadataPatch(
  base: ProjectState,
  clipId: string,
  partial: Partial<ClipEffects>,
): ProjectState {
  const next = structuredClone(base);
  if (!next.clipMetadata) next.clipMetadata = {};
  const merged: ClipEffects & Record<string, unknown> = {
    ...(next.clipMetadata[clipId] ?? {}),
  };
  for (const [k, v] of Object.entries(partial)) {
    if (v === undefined) {
      delete merged[k];
    } else {
      merged[k] = v;
    }
  }
  next.clipMetadata[clipId] = merged;
  return next;
}

function extractPreviewTextOverlay(
  raw: unknown,
  clipDurationSec: number,
): TextOverlay | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.text !== "string" || !obj.text.trim()) return undefined;
  const pos =
    typeof obj.position === "string" ? obj.position.toLowerCase() : "";
  const x: TextOverlay["x"] =
    obj.x === "left" || obj.x === "center" || obj.x === "right"
      ? obj.x
      : pos.includes("left")
        ? "left"
        : pos.includes("right")
          ? "right"
          : "center";
  const y: TextOverlay["y"] =
    obj.y === "top" || obj.y === "center" || obj.y === "bottom"
      ? obj.y
      : pos.includes("top")
        ? "top"
        : pos.includes("center") || pos.includes("middle")
          ? "center"
          : "bottom";
  return normalizeTextOverlayInput(
    {
      text: obj.text,
      startSec: typeof obj.startSec === "number" ? obj.startSec : 0,
      endSec: typeof obj.endSec === "number" ? obj.endSec : clipDurationSec,
      x,
      y,
      fontSize: typeof obj.fontSize === "number" ? obj.fontSize : undefined,
      color: typeof obj.color === "string" ? obj.color : undefined,
    },
    clipDurationSec,
  );
}

function isValidImportedProjectShape(raw: unknown): raw is ProjectState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return false;
  if (typeof obj.name !== "string" || !obj.name.trim()) return false;
  if (!Array.isArray(obj.assets)) return false;
  if (!Array.isArray(obj.tracks) || obj.tracks.length === 0) return false;
  if (
    typeof obj.playheadSec !== "number" ||
    !Number.isFinite(obj.playheadSec) ||
    obj.playheadSec < 0
  ) {
    return false;
  }
  for (const track of obj.tracks) {
    if (!track || typeof track !== "object" || Array.isArray(track)) {
      return false;
    }
    const t = track as Record<string, unknown>;
    if (
      typeof t.id !== "string" ||
      (t.type !== "video" && t.type !== "audio") ||
      typeof t.label !== "string" ||
      !Array.isArray(t.clips)
    ) {
      return false;
    }
  }
  return true;
}

type ClipTimingPatch = Partial<
  Pick<Clip, "startSec" | "durationSec" | "sourceStartSec">
>;

function applyClipTimingPatch(
  base: ProjectState,
  clipId: string,
  patch: ClipTimingPatch,
): ProjectState | null {
  const next = structuredClone(base);
  const found = findClipInProject(next, clipId);
  if (!found) return null;
  const clip = found.clip;
  const newStart = patch.startSec ?? clip.startSec;
  const newDur = patch.durationSec ?? clip.durationSec;
  const newEnd = newStart + newDur;

  if (
    patch.startSec === undefined &&
    patch.durationSec === undefined &&
    patch.sourceStartSec !== undefined
  ) {
    clip.sourceStartSec = Math.max(0, patch.sourceStartSec);
    return next;
  }

  const trimRes = trimClip(next, {
    clipId,
    newStartSec: newStart,
    newEndSec: newEnd,
  });
  if (!trimRes.ok) return null;

  if (patch.sourceStartSec !== undefined) {
    trimRes.clip.sourceStartSec = Math.max(0, patch.sourceStartSec);
  }
  return next;
}

function patchTrackFields(
  base: ProjectState,
  trackId: string,
  patch: Partial<Pick<Track, "muted" | "hidden">>,
): ProjectState {
  const next = structuredClone(base);
  const track = next.tracks.find((t) => t.id === trackId);
  if (track) Object.assign(track, patch);
  return next;
}

type AiChatSidebarExtendedProps = React.ComponentProps<typeof AiChatSidebar> & {
  editorContext?: EditorContext;
  abortControllerRef?: React.MutableRefObject<AbortController | null>;
  onSeekToTime?: (sec: number) => void;
  onSelectClip?: (clipId: string | null) => void;
};

const MemoAiChatSidebarExtended = memo(
  AiChatSidebar,
) as React.MemoExoticComponent<React.FC<AiChatSidebarExtendedProps>>;

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => !el.hasAttribute("disabled") && el.tabIndex !== -1);
}

function ExportReview({
  url,
  label,
  onBack,
}: {
  url: string;
  label: string;
  onBack: () => void;
}) {
  const [durationSec, setDurationSec] = useState<number | null>(null);
  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-4 text-sm text-white">
        <span className="min-w-0 truncate font-medium">
          {label}
          {durationSec != null ? ` · ${formatTimeHMS(durationSec)}` : ""}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <a href={url} className="ui-quiet text-white">
            Download
          </a>
          <button type="button" onClick={onBack} className="ui-quiet text-white">
            Back to timeline
          </button>
        </div>
      </div>
      <video
        key={url}
        src={url}
        controls
        autoPlay
        className="min-h-0 w-full flex-1 rounded-lg bg-black object-contain"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d)) setDurationSec(d);
        }}
      />
    </div>
  );
}

function projectEndSec(project: ProjectState): number {
  return Math.max(
    0,
    ...project.tracks.flatMap((t) =>
      t.clips.map((c) => c.startSec + c.durationSec),
    ),
  );
}

export function EditorShell() {
  const [project, setProject] = useState<ProjectState>(defaultProjectState);
  const projectRef = useRef<ProjectState>(project);
  projectRef.current = project;
  const projectReadyRef = useRef(false);
  const [projectReady, setProjectReady] = useState(false);

  // Decoupled high-frequency playhead state so 60 FPS playback does NOT re-create `project`
  // or trigger sidebar / inspector / media-list re-renders.
  const [playheadSec, setPlayheadSec] = useState(0);
  const playheadRef = useRef(0);

  const [past, setPast] = useState<ProjectState[]>([]);
  const pastRef = useRef<ProjectState[]>(past);
  pastRef.current = past;

  const [future, setFuture] = useState<ProjectState[]>([]);
  const futureRef = useRef<ProjectState[]>(future);
  futureRef.current = future;

  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const raw = localStorage.getItem("veai-chat-messages-v1");
      if (!raw) return [];
      const parsed = JSON.parse(raw) as ChatMessage[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [chatResetKey, setChatResetKey] = useState(0);
  const [loading, setLoading] = useState(false);
  const [leftTab, setLeftTab] = useState<"ai" | "transcript">("ai");
  const [rightTab, setRightTab] = useState<"media" | "inspector">("media");
  // Below the `lg` breakpoint these start closed so the side columns
  // do not force the document to scroll. `lg:flex` still shows them on desktop.
  const [leftPanelOpen, setLeftPanelOpen] = useState(false);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpTitleId = useId();
  const leftTabAiId = useId();
  const leftTabTranscriptId = useId();
  const leftPanelId = useId();
  const helpDialogRef = useRef<HTMLDivElement>(null);
  const helpCloseRef = useRef<HTMLButtonElement>(null);
  const [saveStatus, setSaveStatus] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);

  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const selectClip = useCallback((id: string | null) => {
    setSelectedClipId(id);
    if (id) setRightTab("inspector");
  }, []);
  useEffect(() => {
    if (selectedClipId) setRightTab("inspector");
  }, [selectedClipId]);
  const [selectedTrackId, setSelectedTrackId] = useState<string>("v1");
  const [selectedMediaId, setSelectedMediaId] = useState<string | null>(null);
  const [pxPerSec, setPxPerSec] = useState(8);
  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  playingRef.current = playing;

  const [dragAssetId, setDragAssetId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [reviewExport, setReviewExport] = useState<{
    url: string;
    label: string;
  } | null>(null);
  const [emptyDropActive, setEmptyDropActive] = useState(false);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("watch");
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return;
    }
    setReviewExport({
      url: `/api/render/${encodeURIComponent(id)}/download`,
      label: "Export",
    });
  }, []);

  const [removeDialog, setRemoveDialog] = useState<{
    assetId: string;
    filename: string;
  } | null>(null);
  const [removeAssetBusy, setRemoveAssetBusy] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadHint, setUploadHint] = useState<string | null>(null);
  const [mediaDropActive, setMediaDropActive] = useState(false);
  const [projectsList, setProjectsList] = useState<ProjectSwitcherItem[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [projectMenuBusy, setProjectMenuBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [clipDeleteConfirm, setClipDeleteConfirm] = useState(false);
  const [trackDeleteId, setTrackDeleteId] = useState<string | null>(null);
  const [newProjectConfirm, setNewProjectConfirm] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const importProjectRef = useRef<HTMLInputElement>(null);
  const exportButtonRef = useRef<HTMLButtonElement>(null);

  // Refs for undo snapshots captured at gesture start (clip drag & inspector slider/text edits).
  const dragStartProjectRef = useRef<ProjectState | null>(null);
  const trimStartProjectRef = useRef<ProjectState | null>(null);
  const inspectorEditSnapshotRef = useRef<ProjectState | null>(null);
  const aiAbortControllerRef = useRef<AbortController | null>(null);

  // Refs for all timers and serialized persistence so unmount clears everything cleanly.
  const playheadSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pendingRemoveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const saveStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const removeAbortRef = useRef<AbortController | null>(null);
  const removeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRevokeTimersRef = useRef<
    Map<ReturnType<typeof setTimeout>, string>
  >(new Map());
  const patchQueueRef = useRef<Promise<void>>(Promise.resolve());
  const serverRevisionRef = useRef<number | undefined>(project.revision);

  const cancelPlayheadSaveTimer = useCallback(() => {
    if (playheadSaveTimerRef.current) {
      clearTimeout(playheadSaveTimerRef.current);
      playheadSaveTimerRef.current = null;
    }
  }, []);

  const clearPendingRemove = useCallback(() => {
    if (pendingRemoveTimerRef.current) {
      clearTimeout(pendingRemoveTimerRef.current);
      pendingRemoveTimerRef.current = null;
    }
  }, []);

  const clearSaveStatusTimer = useCallback(() => {
    if (saveStatusTimerRef.current) {
      clearTimeout(saveStatusTimerRef.current);
      saveStatusTimerRef.current = null;
    }
  }, []);

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  const scheduleSaveStatusIdle = useCallback(
    (delayMs: number) => {
      clearSaveStatusTimer();
      saveStatusTimerRef.current = setTimeout(() => {
        saveStatusTimerRef.current = null;
        setSaveStatus("idle");
      }, delayMs);
    },
    [clearSaveStatusTimer],
  );

  const showTransientToast = useCallback(
    (message: string, delayMs = 5000) => {
      clearToastTimer();
      setToast(message);
      toastTimerRef.current = setTimeout(() => {
        toastTimerRef.current = null;
        setToast(null);
      }, delayMs);
    },
    [clearToastTimer],
  );

  const syncFromServerProject = useCallback((serverProject: ProjectState) => {
    projectRef.current = serverProject;
    serverRevisionRef.current = serverProject.revision;
    setProject(serverProject);
    const nextPh = Number.isFinite(serverProject.playheadSec)
      ? Math.max(0, serverProject.playheadSec)
      : 0;
    playheadRef.current = nextPh;
    setPlayheadSec(nextPh);
    projectReadyRef.current = true;
    setProjectReady(true);
  }, []);

  // Clear ALL timers and abort active background requests on unmount.
  useEffect(() => {
    const revokeMap = pendingRevokeTimersRef.current;
    return () => {
      cancelPlayheadSaveTimer();
      clearPendingRemove();
      clearSaveStatusTimer();
      clearToastTimer();
      if (removeTimeoutRef.current) {
        clearTimeout(removeTimeoutRef.current);
        removeTimeoutRef.current = null;
      }
      removeAbortRef.current?.abort();
      removeAbortRef.current = null;
      for (const [tid, url] of revokeMap.entries()) {
        clearTimeout(tid);
        URL.revokeObjectURL(url);
      }
      revokeMap.clear();
    };
  }, [
    cancelPlayheadSaveTimer,
    clearPendingRemove,
    clearSaveStatusTimer,
    clearToastTimer,
  ]);

  // Warn user before leaving while an active save is in progress.
  useEffect(() => {
    if (saveStatus !== "saving") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [saveStatus]);

  const duplicateNames = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of project.assets) {
      m.set(a.filename, (m.get(a.filename) ?? 0) + 1);
    }
    return m;
  }, [project.assets]);

  const refreshProject = useCallback(async () => {
    cancelPlayheadSaveTimer();
    try {
      const r = await fetch("/api/project", { cache: "no-store" });
      if (r.ok) {
        const data = (await r.json()) as { project: ProjectState };
        syncFromServerProject(data.project);
      }
    } catch {
      /* keep local */
    }
  }, [cancelPlayheadSaveTimer, syncFromServerProject]);

  useEffect(() => {
    void refreshProject();
  }, [refreshProject]);

  const loadProjectsList = useCallback(async () => {
    try {
      const r = await fetch("/api/projects", { cache: "no-store" });
      if (!r.ok) return;
      const data = (await r.json()) as {
        activeId?: string;
        projects?: ProjectSwitcherItem[];
      };
      if (data.projects) setProjectsList(data.projects);
      if (data.activeId) setActiveProjectId(data.activeId);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    void loadProjectsList();
  }, [loadProjectsList]);

  useEffect(() => {
    try {
      const t = localStorage.getItem(LEFT_TAB_KEY);
      if (t === "ai" || t === "transcript") setLeftTab(t);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(LEFT_TAB_KEY, leftTab);
    } catch {
      /* ignore */
    }
  }, [leftTab]);

  const sendProjectPatch = useCallback(
    async (
      payload: ProjectState,
      options?: {
        useExpectedRevision?: boolean;
        silentStatus?: boolean;
        onConflictFallback?: () => void;
      },
    ): Promise<{ ok: boolean; project?: ProjectState; conflict?: boolean }> => {
      const expectedRevision =
        options?.useExpectedRevision === false
          ? undefined
          : serverRevisionRef.current ?? projectRef.current.revision;

      if (!options?.silentStatus) {
        clearSaveStatusTimer();
        setSaveStatus("saving");
      }

      try {
        const r = await fetch("/api/project", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            project: payload,
            ...(typeof expectedRevision === "number"
              ? { expectedRevision }
              : {}),
          }),
        });

        if (r.status === 409) {
          const data = (await r.json().catch(() => ({}))) as {
            code?: string;
            error?: string;
            project?: ProjectState;
          };
          if (data.project) {
            syncFromServerProject(data.project);
          } else {
            await refreshProject();
          }
          setConflictNotice(
            data.error ??
              "Project changed on the server (for example from an AI edit or another tab). Synced to the latest saved version.",
          );
          if (!options?.silentStatus) {
            setSaveStatus("idle");
          }
          options?.onConflictFallback?.();
          return { ok: false, conflict: true, project: data.project };
        }

        if (!r.ok) {
          const err = (await r.json().catch(() => ({}))) as { error?: string };
          if (!options?.silentStatus) {
            setSaveStatus("error");
            setUploadHint(err.error ?? "Could not save project");
          }
          return { ok: false };
        }

        const data = (await r.json().catch(() => ({}))) as {
          ok?: boolean;
          project?: ProjectState;
        };
        if (data.project) {
          serverRevisionRef.current = data.project.revision;
          const updatedRevision = data.project.revision;
          setProject((prev) => {
            if (prev.revision === updatedRevision) return prev;
            const synced = { ...prev, revision: updatedRevision };
            projectRef.current = synced;
            return synced;
          });
        }
        setConflictNotice(null);
        if (!options?.silentStatus) {
          setSaveStatus("saved");
          scheduleSaveStatusIdle(2000);
        }
        return { ok: true, project: data.project };
      } catch (e) {
        if (!options?.silentStatus) {
          setSaveStatus("error");
          setUploadHint(e instanceof Error ? e.message : "Save failed");
        }
        return { ok: false };
      }
    },
    [
      clearSaveStatusTimer,
      refreshProject,
      scheduleSaveStatusIdle,
      syncFromServerProject,
    ],
  );

  const persistProject = useCallback(
    (
      next: ProjectState,
      pushHistory: boolean,
      historySnapshotOverride?: ProjectState,
    ) => {
      if (!projectReadyRef.current) return;
      cancelPlayheadSaveTimer();
      inspectorEditSnapshotRef.current = null;

      if (pushHistory) {
        const snap = historySnapshotOverride
          ? structuredClone(historySnapshotOverride)
          : {
              ...structuredClone(projectRef.current),
              playheadSec: playheadRef.current,
            };
        setPast((p) => {
          const updated = [...p.slice(-49), snap];
          pastRef.current = updated;
          return updated;
        });
        setFuture([]);
        futureRef.current = [];
      }

      const nextWithPlayhead: ProjectState = {
        ...next,
        playheadSec: playheadRef.current,
      };
      projectRef.current = nextWithPlayhead;
      setProject(nextWithPlayhead);

      const task = patchQueueRef.current.then(async () => {
        const res = await sendProjectPatch(nextWithPlayhead, {
          useExpectedRevision: true,
        });
        if (!res.ok && !res.conflict) {
          await refreshProject();
        }
      });
      patchQueueRef.current = task.catch(() => {});
      return task;
    },
    [cancelPlayheadSaveTimer, refreshProject, sendProjectPatch],
  );

  const schedulePlayheadPersist = useCallback(
    (sec: number) => {
      cancelPlayheadSaveTimer();
      playheadSaveTimerRef.current = setTimeout(() => {
        playheadSaveTimerRef.current = null;
        if (playingRef.current) return;
        const payload: ProjectState = {
          ...projectRef.current,
          playheadSec: sec,
        };
        const task = patchQueueRef.current.then(async () => {
          if (playingRef.current) return;
          await sendProjectPatch(payload, {
            useExpectedRevision: true,
            silentStatus: true,
          });
        });
        patchQueueRef.current = task.catch(() => {});
      }, PLAYHEAD_PERSIST_DEBOUNCE_MS);
    },
    [cancelPlayheadSaveTimer, sendProjectPatch],
  );

  const handlePlayStateChange = useCallback(
    (nextPlaying: boolean) => {
      const wasPlaying = playingRef.current;
      playingRef.current = nextPlaying;
      setPlaying(nextPlaying);
      if (nextPlaying) {
        cancelPlayheadSaveTimer();
      } else if (wasPlaying) {
        schedulePlayheadPersist(playheadRef.current);
      }
    },
    [cancelPlayheadSaveTimer, schedulePlayheadPersist],
  );

  // Used for 60 FPS playback ticks: NEVER calls setProject or schedules PATCH timers.
  const clampPlayhead = useCallback((sec: number) => {
    const end = projectEndSec(projectRef.current);
    const safe = Math.max(0, sec);
    return end > 0 ? Math.min(end, safe) : safe;
  }, []);

  const handlePlaybackTick = useCallback(
    (sec: number) => {
      const clamped = clampPlayhead(sec);
      playheadRef.current = clamped;
      setPlayheadSec(clamped);
    },
    [clampPlayhead],
  );

  // Used for explicit user seeks/scrubs/nudges: updates decoupled playhead & schedules debounced persist if paused.
  const handleSeek = useCallback(
    (sec: number) => {
      const clamped = clampPlayhead(sec);
      playheadRef.current = clamped;
      setPlayheadSec(clamped);
      if (!playingRef.current) {
        schedulePlayheadPersist(clamped);
      }
    },
    [clampPlayhead, schedulePlayheadPersist],
  );

  const undo = useCallback(async () => {
    cancelPlayheadSaveTimer();
    const currentPast = pastRef.current;
    if (currentPast.length === 0) return;

    const prev = currentPast[currentPast.length - 1];
    const nextPast = currentPast.slice(0, -1);
    const currentSnap: ProjectState = {
      ...structuredClone(projectRef.current),
      playheadSec: playheadRef.current,
    };

    pastRef.current = nextPast;
    setPast(nextPast);
    setFuture((f) => {
      const updated = [currentSnap, ...f.slice(0, 49)];
      futureRef.current = updated;
      return updated;
    });

    const restored: ProjectState = {
      ...structuredClone(prev),
      revision: serverRevisionRef.current ?? projectRef.current.revision,
    };
    projectRef.current = restored;
    setProject(restored);
    const nextPh = Number.isFinite(restored.playheadSec)
      ? Math.max(0, restored.playheadSec)
      : 0;
    playheadRef.current = nextPh;
    setPlayheadSec(nextPh);

    const task = patchQueueRef.current.then(async () => {
      await sendProjectPatch(restored, { useExpectedRevision: true });
    });
    patchQueueRef.current = task.catch(() => {});
    await task;
  }, [cancelPlayheadSaveTimer, sendProjectPatch]);

  const redo = useCallback(async () => {
    cancelPlayheadSaveTimer();
    const currentFuture = futureRef.current;
    if (currentFuture.length === 0) return;

    const next = currentFuture[0];
    const nextFuture = currentFuture.slice(1);
    const currentSnap: ProjectState = {
      ...structuredClone(projectRef.current),
      playheadSec: playheadRef.current,
    };

    futureRef.current = nextFuture;
    setFuture(nextFuture);
    setPast((p) => {
      const updated = [...p.slice(-49), currentSnap];
      pastRef.current = updated;
      return updated;
    });

    const restored: ProjectState = {
      ...structuredClone(next),
      revision: serverRevisionRef.current ?? projectRef.current.revision,
    };
    projectRef.current = restored;
    setProject(restored);
    const nextPh = Number.isFinite(restored.playheadSec)
      ? Math.max(0, restored.playheadSec)
      : 0;
    playheadRef.current = nextPh;
    setPlayheadSec(nextPh);

    const task = patchQueueRef.current.then(async () => {
      await sendProjectPatch(restored, { useExpectedRevision: true });
    });
    patchQueueRef.current = task.catch(() => {});
    await task;
  }, [cancelPlayheadSaveTimer, sendProjectPatch]);

  // Capture pre-AI snapshot and push onto Undo stack if the AI turn mutated the project.
  const handleAfterAssistant = useCallback(async () => {
    cancelPlayheadSaveTimer();
    const before: ProjectState = {
      ...structuredClone(projectRef.current),
      playheadSec: playheadRef.current,
    };
    try {
      const r = await fetch("/api/project", { cache: "no-store" });
      if (!r.ok) return;
      const data = (await r.json()) as { project: ProjectState };
      const after = data.project;
      const changed =
        (after.revision ?? 0) !== (before.revision ?? 0) ||
        JSON.stringify({
          name: after.name,
          assets: after.assets,
          tracks: after.tracks,
          clipMetadata: after.clipMetadata,
          transitions: after.transitions,
          aspectRatio: after.aspectRatio,
        }) !==
          JSON.stringify({
            name: before.name,
            assets: before.assets,
            tracks: before.tracks,
            clipMetadata: before.clipMetadata,
            transitions: before.transitions,
            aspectRatio: before.aspectRatio,
          });
      if (changed) {
        setPast((p) => {
          const updated = [...p.slice(-49), before];
          pastRef.current = updated;
          return updated;
        });
        setFuture([]);
        futureRef.current = [];
      }
      syncFromServerProject(after);
    } catch {
      /* keep local */
    }
  }, [cancelPlayheadSaveTimer, syncFromServerProject]);

  const onPickFiles = () => fileInputRef.current?.click();

  const uploadFilesFromList = useCallback(
    async (list: FileList | File[]) => {
      const files = Array.from(list);
      if (!files.length) return;
      setUploadBusy(true);
      setUploadHint(null);
      const n = files.length;
      try {
        const results: Array<
          | { ok: true; filename: string }
          | { ok: false; filename: string; error: string }
        > = [];
        for (let i = 0; i < n; i++) {
          const file = files[i];
          setUploadHint(`Importing ${i + 1} of ${n}…`);
          const fd = new FormData();
          fd.append("file", file);
          const r = await fetch("/api/media/upload", {
            method: "POST",
            body: fd,
          });
          let data: {
            results?: Array<
              | { ok: true; filename: string }
              | { ok: false; filename: string; error: string }
            >;
            error?: string;
          };
          try {
            data = (await r.json()) as typeof data;
          } catch {
            results.push({
              ok: false,
              filename: file.name,
              error: r.ok ? "Invalid response" : "Upload failed",
            });
            continue;
          }
          if (!r.ok) {
            results.push({
              ok: false,
              filename: file.name,
              error: data.error ?? `HTTP ${r.status}`,
            });
            continue;
          }
          const row = data.results?.[0];
          if (row) {
            results.push(
              row.ok
                ? { ok: true, filename: row.filename }
                : { ok: false, filename: row.filename, error: row.error },
            );
          } else {
            results.push({
              ok: false,
              filename: file.name,
              error: "Empty server result",
            });
          }
        }
        const failed = results.filter((x) => !x.ok);
        if (failed.length) {
          setUploadHint(
            [
              failed.length < n
                ? `Imported ${n - failed.length}/${n}. Errors: `
                : "",
              failed.map((f) => `${f.filename}: ${f.error}`).join(" · "),
            ]
              .filter(Boolean)
              .join(""),
          );
        } else {
          setUploadHint(`Imported ${results.length} file(s).`);
        }
        await refreshProject();
      } catch (err) {
        setUploadHint(err instanceof Error ? err.message : "Upload failed");
      } finally {
        setUploadBusy(false);
      }
    },
    [refreshProject],
  );

  const onFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list?.length) return;
    await uploadFilesFromList(list);
    e.target.value = "";
  };

  const onMediaDragOver = useCallback((e: React.DragEvent) => {
    if (e.dataTransfer.types.includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setMediaDropActive(true);
    }
  }, []);

  const onMediaDragLeave = useCallback((e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setMediaDropActive(false);
  }, []);

  const onMediaDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setMediaDropActive(false);
      const files = e.dataTransfer.files;
      if (files?.length) void uploadFilesFromList(files);
    },
    [uploadFilesFromList],
  );

  const handleSwitchProject = useCallback(
    async (id: string) => {
      setProjectMenuBusy(true);
      try {
        const r = await fetch(`/api/projects/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ activate: true }),
        });
        if (!r.ok) return;
        setActiveProjectId(id);
        setPast([]);
        setFuture([]);
        pastRef.current = [];
        futureRef.current = [];
        await refreshProject();
        await loadProjectsList();
      } finally {
        setProjectMenuBusy(false);
      }
    },
    [loadProjectsList, refreshProject],
  );

  const handleCreateProject = useCallback(async () => {
    setProjectMenuBusy(true);
    try {
      const r = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!r.ok) return;
      const data = (await r.json()) as {
        activeId?: string;
        project?: ProjectState;
      };
      if (data.activeId) setActiveProjectId(data.activeId);
      if (data.project) syncFromServerProject(data.project);
      setPast([]);
      setFuture([]);
      pastRef.current = [];
      futureRef.current = [];
      await loadProjectsList();
    } finally {
      setProjectMenuBusy(false);
    }
  }, [loadProjectsList, syncFromServerProject]);

  const handleDeleteActiveProject = useCallback(
    async (id: string) => {
      if (
        !window.confirm(
          "Delete this project and its timeline? Media files on disk are kept.",
        )
      ) {
        return;
      }
      setProjectMenuBusy(true);
      try {
        const r = await fetch(`/api/projects/${id}`, { method: "DELETE" });
        if (!r.ok) return;
        const data = (await r.json()) as { activeId?: string };
        if (data.activeId) setActiveProjectId(data.activeId);
        setPast([]);
        setFuture([]);
        pastRef.current = [];
        futureRef.current = [];
        await refreshProject();
        await loadProjectsList();
      } finally {
        setProjectMenuBusy(false);
      }
    },
    [loadProjectsList, refreshProject],
  );

  const executeRemoveAsset = useCallback(
    async (assetId: string, filename: string) => {
      setRemoveAssetBusy(true);
      setUploadHint(null);
      removeAbortRef.current?.abort();
      if (removeTimeoutRef.current) {
        clearTimeout(removeTimeoutRef.current);
        removeTimeoutRef.current = null;
      }
      const ac = new AbortController();
      removeAbortRef.current = ac;
      removeTimeoutRef.current = setTimeout(() => ac.abort(), 45_000);
      try {
        const r = await fetch(
          `/api/media/asset/${encodeURIComponent(assetId)}`,
          {
            method: "DELETE",
            signal: ac.signal,
          },
        );
        if (removeTimeoutRef.current) {
          clearTimeout(removeTimeoutRef.current);
          removeTimeoutRef.current = null;
        }
        const data = (await r.json().catch(() => ({}))) as {
          ok?: boolean;
          removedClips?: number;
          error?: string;
        };
        if (!r.ok) {
          setUploadHint(data.error ?? "Could not remove asset");
          return;
        }

        // Prune deleted asset and all referencing clips from Undo/Redo history snapshots.
        setPast((p) => {
          const pruned = p.map((snap) =>
            pruneDeletedAssetFromSnapshot(snap, assetId),
          );
          pastRef.current = pruned;
          return pruned;
        });
        setFuture((f) => {
          const pruned = f.map((snap) =>
            pruneDeletedAssetFromSnapshot(snap, assetId),
          );
          futureRef.current = pruned;
          return pruned;
        });

        setSelectedMediaId((cur) => (cur === assetId ? null : cur));
        setSelectedClipId((curClipId) => {
          if (!curClipId) return null;
          const usesDeletedAsset = projectRef.current.tracks.some((t) =>
            t.clips.some((c) => c.id === curClipId && c.assetId === assetId),
          );
          return usesDeletedAsset ? null : curClipId;
        });

        const nc = data.removedClips ?? 0;
        showTransientToast(
          nc > 0
            ? `Removed "${filename}" (${nc} clip${nc === 1 ? "" : "s"} cleared).`
            : `Removed "${filename}".`,
          5000,
        );
        await refreshProject();
      } catch (err) {
        if (removeTimeoutRef.current) {
          clearTimeout(removeTimeoutRef.current);
          removeTimeoutRef.current = null;
        }
        setUploadHint(
          err instanceof Error && err.name === "AbortError"
            ? "Remove timed out — try again."
            : err instanceof Error
              ? err.message
              : "Could not remove asset",
        );
      } finally {
        if (removeAbortRef.current === ac) {
          removeAbortRef.current = null;
        }
        setRemoveAssetBusy(false);
      }
    },
    [refreshProject, showTransientToast],
  );

  const scheduleRemove = useCallback(
    (assetId: string, filename: string) => {
      clearPendingRemove();
      clearToastTimer();
      setToast(`Removing "${filename}" in 5s… (Undo)`);
      pendingRemoveTimerRef.current = setTimeout(() => {
        pendingRemoveTimerRef.current = null;
        setToast(null);
        void executeRemoveAsset(assetId, filename);
      }, 5000);
    },
    [clearPendingRemove, clearToastTimer, executeRemoveAsset],
  );

  const onRemoveAsset = useCallback((assetId: string, filename: string) => {
    setRemoveDialog({ assetId, filename });
  }, []);

  const handleSelectMedia = useCallback((assetId: string) => {
    setSelectedMediaId(assetId);
    setSelectedClipId(null);
  }, []);

  const handleDragAssetStart = useCallback((assetId: string) => {
    setDragAssetId(assetId);
  }, []);

  const handleDragAssetEnd = useCallback(() => {
    setDragAssetId(null);
  }, []);

  const projectContentDurationSec = useMemo(
    () =>
      Math.max(
        0,
        ...project.tracks.flatMap((t) =>
          t.clips.map((c) => c.startSec + c.durationSec),
        ),
      ),
    [project.tracks],
  );

  useEffect(() => {
    if (projectContentDurationSec <= 0) return;
    if (playheadRef.current > projectContentDurationSec + 0.001) {
      handleSeek(projectContentDurationSec);
    }
  }, [projectContentDurationSec, handleSeek]);

  const previewClips = useMemo<PreviewClip[]>(() => {
    const videoTracks = project.tracks.filter(
      (t) => t.type === "video" && !t.hidden,
    );
    if (videoTracks.length === 0) return [];
    const orderedTracks = [...videoTracks].sort((a, b) => {
      if (a.id === "v1") return -1;
      if (b.id === "v1") return 1;
      return 0;
    });

    const out: PreviewClip[] = [];
    for (const track of orderedTracks) {
      const sorted = [...track.clips]
        .filter((c) => c.durationSec > 0)
        .sort((a, b) => a.startSec - b.startSec);
      for (const c of sorted) {
        const meta = project.clipMetadata?.[c.id];
        out.push({
          id: c.id,
          assetId: c.assetId,
          startSec: c.startSec,
          durationSec: c.durationSec,
          sourceStartSec: c.sourceStartSec ?? 0,
          speed: typeof meta?.speed === "number" ? meta.speed : undefined,
          volumeDb:
            typeof meta?.volumeDb === "number" ? meta.volumeDb : undefined,
          muted: Boolean(track.muted || meta?.muted),
          brightness:
            typeof meta?.brightness === "number" ? meta.brightness : undefined,
          contrast:
            typeof meta?.contrast === "number" ? meta.contrast : undefined,
          saturation:
            typeof meta?.saturation === "number" ? meta.saturation : undefined,
          textOverlay: extractPreviewTextOverlay(
            meta?.textOverlay,
            c.durationSec,
          ),
          subtitleCues: meta?.subtitleCues,
          subtitles: meta?.subtitles,
          captionStyle: meta?.captionStyle,
        });
      }
    }
    return out;
  }, [project.tracks, project.clipMetadata]);

  const previewAudioClips = useMemo<PreviewClip[]>(() => {
    const out: PreviewClip[] = [];
    for (const track of project.tracks) {
      if (track.type !== "audio" || track.hidden) continue;
      for (const c of track.clips) {
        if (c.durationSec <= 0) continue;
        const meta = project.clipMetadata?.[c.id];
        const asset = project.assets.find((a) => a.id === c.assetId);
        if (asset?.mediaType === "image") continue;
        out.push({
          id: c.id,
          assetId: c.assetId,
          startSec: c.startSec,
          durationSec: c.durationSec,
          sourceStartSec: c.sourceStartSec ?? 0,
          speed: typeof meta?.speed === "number" ? meta.speed : undefined,
          volumeDb:
            typeof meta?.volumeDb === "number" ? meta.volumeDb : undefined,
          muted: Boolean(track.muted || meta?.muted),
          duckUnderSpeechDb:
            typeof meta?.duckUnderSpeechDb === "number"
              ? meta.duckUnderSpeechDb
              : undefined,
        });
      }
    }
    return out;
  }, [project.assets, project.clipMetadata, project.tracks]);

  const speechIntervals = useMemo(() => {
    const out: { startSec: number; endSec: number }[] = [];
    for (const track of project.tracks) {
      if (track.type !== "video" || track.muted || track.hidden) continue;
      for (const clip of track.clips) {
        if (clip.durationSec <= 0) continue;
        const meta = project.clipMetadata?.[clip.id];
        if (meta?.muted) continue;
        const asset = project.assets.find((a) => a.id === clip.assetId);
        if (!asset || asset.mediaType === "image" || asset.hasAudio === false) {
          continue;
        }
        out.push({
          startSec: clip.startSec,
          endSec: clip.startSec + clip.durationSec,
        });
      }
    }
    return out;
  }, [project.assets, project.clipMetadata, project.tracks]);

  const fallbackMediaUrl = useMemo(() => {
    if (previewClips.length > 0) return null;
    const selectedClipAssetId = selectedClipId
      ? project.tracks
          .flatMap((t) => t.clips)
          .find((c) => c.id === selectedClipId)?.assetId
      : null;
    const assetId = selectedClipAssetId ?? selectedMediaId;
    if (!assetId) return null;
    return `/api/media/file/${encodeURIComponent(assetId)}`;
  }, [previewClips.length, project.tracks, selectedClipId, selectedMediaId]);

  const clipAtPlayhead = useMemo(
    () =>
      findSplittableClipAtPlayhead(
        project,
        playheadSec,
        selectedClipId,
        selectedTrackId,
      ),
    [project, playheadSec, selectedClipId, selectedTrackId],
  );
  const canSplitAtPlayhead = clipAtPlayhead !== null;

  const handleRename = useCallback(
    (name: string) => {
      void persistProject({ ...projectRef.current, name }, true);
    },
    [persistProject],
  );

  const handleManualSave = useCallback(() => {
    void persistProject(projectRef.current, false);
  }, [persistProject]);

  const handleOpenHelp = useCallback(() => setHelpOpen(true), []);

  useEffect(() => {
    if (!helpOpen) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const focusTimer = window.setTimeout(() => helpCloseRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setHelpOpen(false);
        return;
      }
      if (e.key === "Tab" && helpDialogRef.current) {
        const focusable = getFocusableElements(helpDialogRef.current);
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
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
      previousFocus?.focus();
    };
  }, [helpOpen]);
  const closeExportPopover = useCallback(() => setExportOpen(false), []);

  const watchExport = useCallback(
    (target: { id: string; outputFilename?: string }) => {
      setReviewExport({
        url: `/api/render/${encodeURIComponent(target.id)}/download`,
        label: target.outputFilename?.trim() || "Export",
      });
      setExportOpen(false);
    },
    [],
  );

  const handleApplySilenceCuts = useCallback(
    (ranges: { startSec: number; endSec: number; durationSec: number }[]) => {
      if (!selectedClipId) return "Select a clip first.";
      const next = structuredClone(projectRef.current);
      const res = cutSilencesFromClip(next, selectedClipId, ranges);
      if (!res.ok) return res.error;
      if (!res.changed) {
        return "No silence inside this clip was long enough to cut.";
      }
      void persistProject(next, true);
      const before = res.beforeDurationSec.toFixed(2);
      const after = res.afterDurationSec.toFixed(2);
      return `Removed ${res.removedSec.toFixed(2)}s (${before}s → ${after}s). Undo with Ctrl+Z.`;
    },
    [persistProject, selectedClipId],
  );

  const handleClipMoveStart = useCallback(() => {
    dragStartProjectRef.current = {
      ...structuredClone(projectRef.current),
      playheadSec: playheadRef.current,
    };
  }, []);

  const handleMoveClip = useCallback(
    (clipId: string, newTrackId: string, newStartSec: number) => {
      setProject((prev) => {
        const next = structuredClone(prev);
        const r = moveClip(next, { clipId, newTrackId, newStartSec });
        if (!r.ok) return prev;
        projectRef.current = next;
        return next;
      });
    },
    [],
  );

  const handleClipMoveEnd = useCallback(
    (didMove: boolean) => {
      const before = dragStartProjectRef.current;
      dragStartProjectRef.current = null;
      if (!didMove || !before) return;
      void persistProject(projectRef.current, true, before);
    },
    [persistProject],
  );

  const handleDropAsset = useCallback(
    (assetId: string, trackId: string, startSec: number) => {
      const next = structuredClone(projectRef.current);
      const res = addClipToTrack(next, {
        assetId,
        trackId,
        startSec,
      });
      if (res.ok) {
        if (res.clipId) setSelectedClipId(res.clipId);
        void persistProject(next, true);
      } else setUploadHint(res.error);
    },
    [persistProject],
  );

  const handleAddAssetToTimeline = useCallback(
    (assetId: string) => {
      const asset = projectRef.current.assets.find((a) => a.id === assetId);
      const trackType =
        asset?.mediaType === "audio" ? ("audio" as const) : ("video" as const);
      let trackId = selectedTrackId;
      const track = projectRef.current.tracks.find((t) => t.id === trackId);
      if (!track || track.type !== trackType) {
        const fallback = projectRef.current.tracks.find(
          (t) => t.type === trackType,
        );
        trackId = fallback?.id ?? (trackType === "video" ? "v1" : "a1");
      }
      handleDropAsset(assetId, trackId, playheadRef.current);
      setSelectedMediaId(assetId);
    },
    [handleDropAsset, selectedTrackId],
  );

  const editorContext = useMemo<EditorContext>(
    () => ({
      selectedClipId,
      selectedTrackId,
      selectedMediaId,
      playheadSec,
    }),
    [selectedClipId, selectedTrackId, selectedMediaId, playheadSec],
  );

  const aspectRatio: AspectRatioPreset = project.aspectRatio ?? "16:9";

  const handleAspectRatioChange = useCallback(
    (next: AspectRatioPreset) => {
      void persistProject({ ...projectRef.current, aspectRatio: next }, true);
    },
    [persistProject],
  );

  const handleZoomToFit = useCallback(() => {
    const dur = Math.max(projectContentDurationSec, 0.25);
    const approxVisible = Math.max(
      480,
      (typeof window !== "undefined" ? window.innerWidth : 1280) - 860,
    );
    const fit = Math.min(
      240,
      Math.max(2, Math.floor((approxVisible - TRACK_HEADER_WIDTH_PX) / dur)),
    );
    setPxPerSec(fit);
  }, [projectContentDurationSec]);

  useEffect(() => {
    if (projectContentDurationSec <= 0) return;
    if (projectContentDurationSec * pxPerSecRef.current < 280) {
      handleZoomToFit();
    }
  }, [projectContentDurationSec, handleZoomToFit]);

  const handleTrimClipStart = useCallback(() => {
    trimStartProjectRef.current = {
      ...structuredClone(projectRef.current),
      playheadSec: playheadRef.current,
    };
  }, []);

  const handleTrimClip = useCallback(
    (clipId: string, newStartSec: number, newEndSec: number) => {
      setProject((prev) => {
        const next = structuredClone(prev);
        const res = trimClip(next, {
          clipId,
          newStartSec,
          newEndSec,
        });
        if (!res.ok) return prev;
        projectRef.current = next;
        return next;
      });
    },
    [],
  );

  const handleTrimClipEnd = useCallback(
    (didTrim: boolean) => {
      const before = trimStartProjectRef.current;
      trimStartProjectRef.current = null;
      if (!didTrim || !before) return;
      void persistProject(projectRef.current, true, before);
    },
    [persistProject],
  );

  const handleToggleTrackMute = useCallback(
    (trackId: string) => {
      const track = projectRef.current.tracks.find((t) => t.id === trackId);
      if (!track) return;
      const next = patchTrackFields(projectRef.current, trackId, {
        muted: !track.muted,
      });
      void persistProject(next, true);
    },
    [persistProject],
  );

  const handleToggleTrackHidden = useCallback(
    (trackId: string) => {
      const track = projectRef.current.tracks.find((t) => t.id === trackId);
      if (!track) return;
      const next = patchTrackFields(projectRef.current, trackId, {
        hidden: !track.hidden,
      });
      void persistProject(next, true);
    },
    [persistProject],
  );

  const handleDeleteTrack = useCallback(
    (trackId: string) => {
      const next = structuredClone(projectRef.current);
      const res = deleteTrackFromProject(next, trackId);
      if (!res.ok) {
        setUploadHint(res.error);
        return;
      }
      if (selectedTrackId === trackId) {
        setSelectedTrackId(next.tracks[0]?.id ?? "v1");
      }
      setSelectedClipId(null);
      void persistProject(next, true);
    },
    [persistProject, selectedTrackId],
  );

  const handleAddTrack = useCallback(
    (type: "video" | "audio") => {
      const next = structuredClone(projectRef.current);
      const res = addTrackToProject(next, { type });
      if (!res.ok) {
        setUploadHint(res.error);
        return;
      }
      setSelectedTrackId(res.track.id);
      void persistProject(next, true);
    },
    [persistProject],
  );

  const handleRippleDeleteClip = useCallback(
    (clipId: string) => {
      const next = structuredClone(projectRef.current);
      const res = rippleDeleteClip(next, clipId);
      if (!res.ok) {
        setUploadHint(res.error);
        return;
      }
      if (selectedClipId === clipId) setSelectedClipId(null);
      void persistProject(next, true);
    },
    [persistProject, selectedClipId],
  );

  const handleDuplicateClip = useCallback(
    (clipId: string) => {
      const next = structuredClone(projectRef.current);
      const res = duplicateClip(next, clipId);
      if (!res.ok) {
        setUploadHint(res.error);
        return;
      }
      setSelectedClipId(res.clipId);
      void persistProject(next, true);
    },
    [persistProject],
  );

  const handlePreviewClipTiming = useCallback(
    (clipId: string, patch: ClipTimingPatch) => {
      setProject((prev) => {
        const next = applyClipTimingPatch(prev, clipId, patch);
        if (!next) return prev;
        projectRef.current = next;
        return next;
      });
    },
    [],
  );

  const handleCommitClipTiming = useCallback(() => {
    const preSnapshot = inspectorEditSnapshotRef.current;
    inspectorEditSnapshotRef.current = null;
    void persistProject(projectRef.current, true, preSnapshot ?? undefined);
  }, [persistProject]);

  const handleBeginClipEdit = useCallback(() => {
    inspectorEditSnapshotRef.current = {
      ...structuredClone(projectRef.current),
      playheadSec: playheadRef.current,
    };
  }, []);

  const handlePreviewClipMeta = useCallback(
    (clipId: string, partial: Partial<ClipEffects>) => {
      setProject((prev) => {
        const next = applyClipMetadataPatch(prev, clipId, partial);
        projectRef.current = next;
        return next;
      });
    },
    [],
  );

  const handleCommitClipMeta = useCallback(
    (clipId: string, partial: Partial<ClipEffects>) => {
      const preSnapshot = inspectorEditSnapshotRef.current;
      inspectorEditSnapshotRef.current = null;
      const next = applyClipMetadataPatch(projectRef.current, clipId, partial);
      void persistProject(next, true, preSnapshot ?? undefined);
    },
    [persistProject],
  );

  const handleSplitAtPlayhead = useCallback(() => {
    const current = projectRef.current;
    const tSec = playheadRef.current;
    const at = findSplittableClipAtPlayhead(
      current,
      tSec,
      selectedClipId,
      selectedTrackId,
    );
    if (!at) return;
    const next = structuredClone(current);
    const res = splitClipAtPlayhead(next, at.clip.id, tSec);
    if (res.ok) void persistProject(next, true);
    else setUploadHint(res.error);
  }, [persistProject, selectedClipId, selectedTrackId]);

  const handleDeleteClip = useCallback(() => {
    if (!selectedClipId) return;
    const next = structuredClone(projectRef.current);
    const r = deleteClip(next, selectedClipId);
    if (r.ok) {
      setSelectedClipId(null);
      void persistProject(next, true);
    }
  }, [persistProject, selectedClipId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      const inField =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        t?.isContentEditable ||
        false;
      if (inField && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) void redo();
        else void undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        void redo();
        return;
      }
      if (inField) return;
      if (e.code === "Space") {
        e.preventDefault();
        handlePlayStateChange(!playingRef.current);
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleSeek(Math.max(0, playheadRef.current - (e.shiftKey ? 5 : 1)));
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        handleSeek(playheadRef.current + (e.shiftKey ? 5 : 1));
      }
      if (
        (e.key === "j" || e.key === "J") &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        handleSeek(Math.max(0, playheadRef.current - 1 / 30));
      }
      if (
        (e.key === "l" || e.key === "L") &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        handleSeek(playheadRef.current + 1 / 30);
      }
      if (e.key === "k" || e.key === "K") {
        handlePlayStateChange(!playingRef.current);
      }
      if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        handleSplitAtPlayhead();
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (!selectedClipId) return;
        e.preventDefault();
        if (e.shiftKey) {
          handleRippleDeleteClip(selectedClipId);
        } else {
          handleDeleteClip();
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        if (!selectedClipId) return;
        e.preventDefault();
        handleDuplicateClip(selectedClipId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    handleDeleteClip,
    handleDuplicateClip,
    handlePlayStateChange,
    handleRippleDeleteClip,
    handleSeek,
    handleSplitAtPlayhead,
    redo,
    selectedClipId,
    undo,
  ]);

  const downloadProjectJson = useCallback(() => {
    const current: ProjectState = {
      ...projectRef.current,
      playheadSec: playheadRef.current,
    };
    const blob = new Blob([JSON.stringify(current, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${current.name.replace(/\s+/g, "-")}-project.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    const tid = setTimeout(() => {
      URL.revokeObjectURL(url);
      pendingRevokeTimersRef.current.delete(tid);
    }, 1000);
    pendingRevokeTimersRef.current.set(tid, url);
  }, []);

  const onImportProjectFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const text = await f.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        setUploadHint("Invalid JSON file.");
        return;
      }
      if (!isValidImportedProjectShape(parsed)) {
        setUploadHint(
          "Invalid project file: expected valid id, name, assets array, tracks array, and playheadSec.",
        );
        return;
      }

      // Validate and persist via PATCH /api/project FIRST before replacing local state or clearing undo history.
      setSaveStatus("saving");
      const r = await fetch("/api/project", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project: parsed,
          ...(typeof serverRevisionRef.current === "number"
            ? { expectedRevision: serverRevisionRef.current }
            : {}),
        }),
      });
      const data = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        project?: ProjectState;
        error?: string;
        details?: unknown;
      };
      if (!r.ok || !data.project) {
        setSaveStatus("error");
        setUploadHint(
          data.error ?? `Project import rejected by server (HTTP ${r.status}).`,
        );
        return;
      }

      cancelPlayheadSaveTimer();
      playingRef.current = false;
      setPlaying(false);
      dragStartProjectRef.current = null;
      inspectorEditSnapshotRef.current = null;

      syncFromServerProject(data.project);
      pastRef.current = [];
      futureRef.current = [];
      setPast([]);
      setFuture([]);
      setSelectedClipId(null);
      setSelectedMediaId(null);
      setConflictNotice(null);
      setUploadHint("Project imported.");
      setSaveStatus("saved");
      scheduleSaveStatusIdle(2000);
    } catch (err) {
      setSaveStatus("error");
      setUploadHint(
        err instanceof Error ? err.message : "Invalid project file",
      );
    } finally {
      e.target.value = "";
    }
  };

  const confirmNewProject = useCallback(async () => {
    setNewProjectConfirm(false);
    playingRef.current = false;
    setPlaying(false);
    cancelPlayheadSaveTimer();
    clearPendingRemove();
    clearSaveStatusTimer();
    clearToastTimer();
    dragStartProjectRef.current = null;
    inspectorEditSnapshotRef.current = null;
    setToast(null);
    setSelectedClipId(null);
    setSelectedMediaId(null);
    setSelectedTrackId("v1");
    playheadRef.current = 0;
    setPlayheadSec(0);

    try {
      const r = await fetch("/api/project/reset", { method: "POST" });
      if (!r.ok) {
        setUploadHint("Could not reset project");
        return;
      }
      const data = (await r.json()) as { project: ProjectState };
      syncFromServerProject(data.project);
      pastRef.current = [];
      futureRef.current = [];
      setPast([]);
      setFuture([]);
      setConflictNotice(null);
      setUploadHint(null);
      setSaveStatus("idle");
      setMessages([]);
      try {
        localStorage.removeItem(CHAT_INPUT_STORAGE_KEY);
      } catch {
        /* ignore */
      }
      setChatResetKey((k) => k + 1);
    } catch (e) {
      setUploadHint(e instanceof Error ? e.message : "Reset failed");
    }
  }, [
    cancelPlayheadSaveTimer,
    clearPendingRemove,
    clearSaveStatusTimer,
    clearToastTimer,
    syncFromServerProject,
  ]);

  const exportSection = useMemo(
    () => (
      <div className="relative flex items-center gap-1">
        <button
          ref={exportButtonRef}
          type="button"
          onClick={() => setExportOpen((o) => !o)}
          className="ui-primary"
          aria-expanded={exportOpen}
          aria-haspopup="dialog"
        >
          Export
        </button>
        <ExportPopover
          open={exportOpen}
          onClose={closeExportPopover}
          triggerRef={exportButtonRef}
          onWatchExport={watchExport}
        />
      </div>
    ),
    [exportOpen, closeExportPopover, watchExport],
  );

  if (!projectReady) {
    return (
      <div
        className="flex h-dvh flex-col items-center justify-center gap-3 bg-[var(--bg)] text-[var(--text)]"
        role="status"
        aria-busy="true"
      >
        <div className="h-8 w-8 animate-pulse rounded-lg bg-[var(--surface-2)]" />
        <p className="text-sm text-[var(--muted)]">Loading project…</p>
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <MemoEditorHeader
        projectName={project.name}
        onRename={handleRename}
        saveStatus={saveStatus}
        onManualSave={handleManualSave}
        onOpenHelp={handleOpenHelp}
        exportSection={exportSection}
        projects={projectsList}
        activeProjectId={activeProjectId ?? project.id}
        projectMenuBusy={projectMenuBusy}
        onSwitchProject={(id) => void handleSwitchProject(id)}
        onCreateProject={() => void handleCreateProject()}
        onDeleteProject={(id) => void handleDeleteActiveProject(id)}
        onSaveAs={downloadProjectJson}
        onOpenProjectFile={() => importProjectRef.current?.click()}
        onStartNew={() => setNewProjectConfirm(true)}
        canUndo={past.length > 0}
        canRedo={future.length > 0}
        onUndo={() => void undo()}
        onRedo={() => void redo()}
      />

      {conflictNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-4 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-100"
        >
          <span>{conflictNotice}</span>
          <button
            type="button"
            onClick={() => setConflictNotice(null)}
            className="ui-quiet text-amber-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {toast && (
        <div
          className="fixed bottom-4 left-1/2 z-[200] -translate-x-1/2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-sm shadow-lg"
          role="status"
        >
          {toast}
          {toast.includes("Undo") && removeDialog === null && (
            <button
              type="button"
              className="ml-3 font-medium text-[var(--accent)] underline"
              onClick={() => {
                clearPendingRemove();
                setToast(null);
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}

      <ConfirmDialog
        open={removeDialog !== null}
        title="Remove media"
        message={
          removeDialog
            ? `Remove "${removeDialog.filename}" from the project and delete the file from disk? Timeline clips using it will be removed. You can undo for 5 seconds after confirming.`
            : ""
        }
        confirmLabel="Remove"
        danger
        onCancel={() => setRemoveDialog(null)}
        onConfirm={() => {
          if (!removeDialog) return;
          const { assetId, filename } = removeDialog;
          setRemoveDialog(null);
          scheduleRemove(assetId, filename);
        }}
      />

      <ConfirmDialog
        open={clipDeleteConfirm}
        title="Delete clip"
        message="Remove this clip from the timeline?"
        confirmLabel="Delete"
        danger
        onCancel={() => setClipDeleteConfirm(false)}
        onConfirm={() => {
          setClipDeleteConfirm(false);
          handleDeleteClip();
        }}
      />

      <ConfirmDialog
        open={trackDeleteId !== null}
        title="Delete track"
        message="Delete this track and its clips? You can undo with Ctrl+Z."
        confirmLabel="Delete track"
        danger
        onCancel={() => setTrackDeleteId(null)}
        onConfirm={() => {
          const id = trackDeleteId;
          setTrackDeleteId(null);
          if (id) handleDeleteTrack(id);
        }}
      />

      <ConfirmDialog
        open={newProjectConfirm}
        title="Start new project"
        message="Start a new empty project? This clears the timeline, undo history, and chat messages."
        confirmLabel="Start new project"
        danger
        onCancel={() => setNewProjectConfirm(false)}
        onConfirm={() => void confirmNewProject()}
      />

      {helpOpen && (
        <div
          className="fixed inset-0 z-[150] flex items-center justify-center bg-black/70 p-4"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setHelpOpen(false);
          }}
        >
          <div
            ref={helpDialogRef}
            className="ui-card max-h-[90vh] w-full max-w-lg overflow-y-auto shadow-xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby={helpTitleId}
          >
            <h2 id={helpTitleId} className="text-lg font-semibold">
              Keyboard & tips
            </h2>
            <ul className="mt-4 list-inside list-disc space-y-2 text-base text-[var(--muted)]">
              <li>Space / K: play or pause. Period: stop.</li>
              <li>J / L: step one frame. Shift+L: loop. M: mute preview.</li>
              <li>← →: nudge playhead (hold Shift for 5s)</li>
              <li>Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y: undo / redo</li>
              <li>Delete / Shift+Delete: remove / ripple delete clip</li>
              <li>Ctrl+D: duplicate clip · S: split at playhead</li>
              <li>Ctrl+wheel on timeline: zoom</li>
              <li>@ in AI chat: mention media</li>
              <li>Drag media onto a track to add a clip</li>
            </ul>
            <button
              ref={helpCloseRef}
              type="button"
              className="ui-quiet mt-6 text-[var(--text)] ring-1 ring-[var(--border)]"
              onClick={() => setHelpOpen(false)}
            >
              Close
            </button>
          </div>
        </div>
      )}

      <div
        className="flex items-center gap-2 bg-[var(--surface)] px-3 py-2 lg:hidden"
        role="toolbar"
        aria-label="Panel visibility"
      >
        <button
          type="button"
          aria-expanded={leftPanelOpen}
          onClick={() => setLeftPanelOpen((o) => !o)}
          className="ui-quiet"
        >
          {leftPanelOpen ? "Hide AI" : "Show AI"}
        </button>
        <button
          type="button"
          aria-expanded={rightPanelOpen}
          onClick={() => setRightPanelOpen((o) => !o)}
          className="ui-quiet"
        >
          {rightPanelOpen ? "Hide media" : "Show media"}
        </button>
      </div>

      <div className="flex min-h-0 flex-1">
        <aside
          className={`min-h-0 w-[400px] shrink-0 flex-col overflow-hidden bg-[var(--surface)] ${
            leftPanelOpen ? "flex" : "hidden"
          } lg:flex`}
        >
          <div className="p-4">
            <div className="ui-seg" role="tablist" aria-label="Left sidebar">
              <button
                type="button"
                role="tab"
                id={leftTabAiId}
                aria-selected={leftTab === "ai"}
                aria-controls={leftPanelId}
                onClick={() => setLeftTab("ai")}
              >
                AI
              </button>
              <button
                type="button"
                role="tab"
                id={leftTabTranscriptId}
                aria-selected={leftTab === "transcript"}
                aria-controls={leftPanelId}
                onClick={() => setLeftTab("transcript")}
              >
                Transcript
              </button>
            </div>
          </div>
          <div
            id={leftPanelId}
            role="tabpanel"
            aria-labelledby={
              leftTab === "ai" ? leftTabAiId : leftTabTranscriptId
            }
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
          {leftTab === "ai" ? (
            <MemoAiChatSidebarExtended
              key={chatResetKey}
              assets={project.assets}
              messages={messages}
              setMessages={setMessages}
              loading={loading}
              setLoading={setLoading}
              onAfterAssistant={handleAfterAssistant}
              editorContext={editorContext}
              abortControllerRef={aiAbortControllerRef}
              onSeekToTime={handleSeek}
              onSelectClip={selectClip}
            />
          ) : (
            <TranscriptPanel
              project={project}
              selectedClipId={selectedClipId}
              playheadSec={playheadSec}
              onSeekToTime={handleSeek}
              onProjectMutated={(next) => persistProject(next, true)}
              onApplySilenceCuts={handleApplySilenceCuts}
            />
          )}
          </div>
        </aside>

        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {reviewExport ? (
            <div className="min-h-0 flex-1 bg-black">
              <ExportReview
                url={reviewExport.url}
                label={reviewExport.label}
                onBack={() => setReviewExport(null)}
              />
            </div>
          ) : (
            <PreviewPlayer
              clips={previewClips}
              audioClips={previewAudioClips}
              speechIntervals={speechIntervals}
              fallbackMediaUrl={fallbackMediaUrl}
              currentSec={playheadSec}
              durationSec={projectContentDurationSec}
              playing={playing}
              onPlayStateChange={handlePlayStateChange}
              onSeek={handleSeek}
              onPlaybackTick={handlePlaybackTick}
              onSplit={handleSplitAtPlayhead}
              canSplit={canSplitAtPlayhead}
              aspectRatio={aspectRatio}
              stageOverlay={
                project.assets.length === 0 ? (
                  <div
                    className={`absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 border border-dashed px-6 text-center ${
                      emptyDropActive
                        ? "border-[var(--accent)] bg-black/80"
                        : "border-white/40 bg-black/75"
                    }`}
                    onDragOver={(e) => {
                      if (!e.dataTransfer.types.includes("Files")) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "copy";
                      setEmptyDropActive(true);
                    }}
                    onDragLeave={() => setEmptyDropActive(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setEmptyDropActive(false);
                      if (e.dataTransfer.files?.length) {
                        void uploadFilesFromList(e.dataTransfer.files);
                      }
                    }}
                  >
                    <p className="text-base font-medium text-white">
                      Drop footage to start
                    </p>
                    <p className="max-w-sm text-sm text-white/80">
                      Or import a file, then ask for a 30-second highlight.
                    </p>
                    <button
                      type="button"
                      onClick={onPickFiles}
                      className="inline-flex h-9 items-center rounded-lg px-4 text-sm font-medium text-white ring-1 ring-white/70"
                    >
                      Import footage
                    </button>
                  </div>
                ) : null
              }
            />
          )}
          {!reviewExport && (
            <div className="flex shrink-0 flex-wrap items-center gap-4 border-t border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm">
              <button
                type="button"
                onClick={() =>
                  selectedClipId ? setClipDeleteConfirm(true) : undefined
                }
                disabled={!selectedClipId}
                title={
                  selectedClipId
                    ? "Remove the selected clip from the timeline"
                    : "Select a clip on the timeline first"
                }
                className="ui-quiet text-[var(--text)]"
              >
                Delete clip
              </button>
              <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                Aspect
                <select
                  value={aspectRatio}
                  onChange={(e) =>
                    handleAspectRatioChange(e.target.value as AspectRatioPreset)
                  }
                  className="ui-input w-auto"
                >
                  <option value="16:9">16:9</option>
                  <option value="9:16">9:16</option>
                  <option value="1:1">1:1</option>
                  <option value="4:5">4:5</option>
                </select>
              </label>
              <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                Zoom
                <input
                  type="range"
                  min={2}
                  max={240}
                  value={pxPerSec}
                  aria-label="Timeline zoom"
                  aria-valuetext={`${pxPerSec} pixels per second`}
                  onChange={(e) => setPxPerSec(parseInt(e.target.value, 10))}
                  className="w-28"
                />
                <span className="tabular-nums text-[var(--text)]">{pxPerSec} px/s</span>
              </label>
            </div>
          )}

          <div className="max-h-[34%] min-h-[148px] shrink-0 overflow-auto bg-[var(--surface)] px-3 py-2">
            <InteractiveTimeline
              project={project}
              playheadSec={playheadSec}
              pxPerSec={pxPerSec}
              selectedClipId={selectedClipId}
              selectedTrackId={selectedTrackId}
              onSelectClip={selectClip}
              onSelectTrack={setSelectedTrackId}
              onSeek={handleSeek}
              onClipMoveStart={handleClipMoveStart}
              onMoveClip={handleMoveClip}
              onClipMoveEnd={handleClipMoveEnd}
              onTrimClipStart={handleTrimClipStart}
              onTrimClip={handleTrimClip}
              onTrimClipEnd={handleTrimClipEnd}
              onPxPerSecChange={setPxPerSec}
              onZoomToFit={handleZoomToFit}
              onToggleTrackMute={handleToggleTrackMute}
              onToggleTrackHidden={handleToggleTrackHidden}
              onDeleteTrack={setTrackDeleteId}
              onAddTrack={handleAddTrack}
              onRippleDeleteClip={handleRippleDeleteClip}
              onDuplicateClip={handleDuplicateClip}
              onDropAssetOnTrack={handleDropAsset}
              dragAssetId={dragAssetId}
              setDragAssetId={setDragAssetId}
            />
          </div>
        </main>

        <aside
          className={`min-h-0 w-[380px] shrink-0 flex-col overflow-hidden bg-[var(--surface)] ${
            rightPanelOpen ? "flex" : "hidden"
          } lg:flex`}
          aria-label="Media and clip inspector"
        >
          <input
            ref={importProjectRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => void onImportProjectFile(e)}
          />
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            accept={UPLOAD_ACCEPT_ATTR}
            multiple
            onChange={(e) => void onFilesSelected(e)}
          />
          <div className="p-4">
            <div className="ui-seg" role="tablist" aria-label="Right sidebar">
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "media"}
                onClick={() => setRightTab("media")}
              >
                Media
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "inspector"}
                onClick={() => setRightTab("inspector")}
              >
                Inspector
              </button>
            </div>
          </div>
          {rightTab === "media" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-end px-4 pb-2">
                <button
                  type="button"
                  onClick={onPickFiles}
                  disabled={uploadBusy}
                  className="ui-quiet text-[var(--text)]"
                  title="Import media"
                >
                  Import footage
                </button>
              </div>
              {uploadHint && (
                <p className="px-4 pb-2 text-sm text-[var(--text)]">{uploadHint}</p>
              )}
              <MediaAssetList
                assets={project.assets}
                duplicateNames={duplicateNames}
                selectedMediaId={selectedMediaId}
                removeAssetBusy={removeAssetBusy}
                uploadBusy={uploadBusy}
                uploadProgressLabel={uploadBusy ? uploadHint : null}
                dropActive={mediaDropActive}
                onDragOver={onMediaDragOver}
                onDragLeave={onMediaDragLeave}
                onDrop={onMediaDrop}
                onSelectMedia={handleSelectMedia}
                onAddToTimeline={handleAddAssetToTimeline}
                onRemoveAsset={onRemoveAsset}
                onDragAssetStart={handleDragAssetStart}
                onDragAssetEnd={handleDragAssetEnd}
              />
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <ClipInspector
                project={project}
                clipId={selectedClipId}
                onBeginEdit={handleBeginClipEdit}
                onPreviewMetadata={handlePreviewClipMeta}
                onCommitMetadata={handleCommitClipMeta}
                onPreviewClipTiming={handlePreviewClipTiming}
                onCommitClipTiming={handleCommitClipTiming}
              />
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
