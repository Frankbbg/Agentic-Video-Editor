"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ExportFormat } from "@/render/export-format";
import type { RenderJobStatus as BaseRenderJobStatus } from "@/render/jobs/types";

export type RenderJobStatus = BaseRenderJobStatus | "cancelled";

export type ExportPreset =
  | "ultrafast"
  | "superfast"
  | "veryfast"
  | "faster"
  | "fast"
  | "medium"
  | "slow";

export type ExportPayload = {
  outputFilename: string;
  format: ExportFormat;
  width?: number;
  height?: number;
  fps?: number;
  crf?: number;
  preset?: ExportPreset;
};

export type RenderJobState = {
  id: string;
  status: RenderJobStatus;
  outputFilename?: string;
  format?: ExportFormat;
  outputFormat?: ExportFormat;
  width?: number;
  height?: number;
  fps?: number;
  progressPct?: number;
  etaSec?: number | null;
  error?: string;
  createdAt?: string;
  updatedAt?: string;
  downloadReady?: boolean;
};

export type UseRenderJobResult = {
  job: RenderJobState | null;
  starting: boolean;
  polling: boolean;
  cancelling: boolean;
  error: string | null;
  progressPct: number;
  etaSec: number | null;
  history: RenderJobState[];
  historyLoading: boolean;
  startExport: (payload: ExportPayload) => Promise<void>;
  cancelJob: () => Promise<void>;
  refreshHistory: () => Promise<void>;
  resetJob: () => void;
};

const POLL_INTERVAL_MS = 1000;
const MAX_TRANSIENT_ERRORS = 3;

export function formatEtaSec(etaSec: number | null | undefined): string | null {
  if (typeof etaSec !== "number" || !Number.isFinite(etaSec) || etaSec < 0) {
    return null;
  }
  const rounded = Math.round(etaSec);
  if (rounded < 60) return `${rounded}s`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

export function useRenderJob(initialJobId?: string | null): UseRenderJobResult {
  const [activeJobId, setActiveJobId] = useState<string | null>(
    initialJobId ?? null,
  );
  const [job, setJob] = useState<RenderJobState | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<RenderJobState[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const startAbortRef = useRef<AbortController | null>(null);
  const historyAbortRef = useRef<AbortController | null>(null);
  const cancelAbortRef = useRef<AbortController | null>(null);
  const jobRef = useRef<RenderJobState | null>(job);
  jobRef.current = job;

  const activeJobIdRef = useRef<string | null>(activeJobId);
  activeJobIdRef.current = activeJobId;

  useEffect(() => {
    if (initialJobId !== undefined) {
      setActiveJobId(initialJobId ?? null);
    }
  }, [initialJobId]);

  useEffect(() => {
    return () => {
      startAbortRef.current?.abort();
      startAbortRef.current = null;
      historyAbortRef.current?.abort();
      historyAbortRef.current = null;
      cancelAbortRef.current?.abort();
      cancelAbortRef.current = null;
    };
  }, []);

  const refreshHistory = useCallback(async () => {
    historyAbortRef.current?.abort();
    const ac = new AbortController();
    historyAbortRef.current = ac;
    setHistoryLoading(true);
    try {
      const res = await fetch("/api/render", {
        signal: ac.signal,
        cache: "no-store",
      });
      if (!res.ok || ac.signal.aborted) return;
      const data = (await res.json()) as { jobs?: RenderJobState[] };
      if (!ac.signal.aborted && Array.isArray(data.jobs)) {
        setHistory(data.jobs);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
    } finally {
      if (!ac.signal.aborted) {
        setHistoryLoading(false);
      }
      if (historyAbortRef.current === ac) {
        historyAbortRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    if (!activeJobId) return;

    const jobId = activeJobId;
    let cancelled = false;
    let consecutiveErrors = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pollController: AbortController | null = null;

    const scheduleNext = () => {
      if (cancelled) return;
      timer = setTimeout(() => {
        timer = null;
        void pollOnce();
      }, POLL_INTERVAL_MS);
    };

    const pollOnce = async () => {
      if (cancelled) return;
      pollController?.abort();
      const ac = new AbortController();
      pollController = ac;

      try {
        const res = await fetch(`/api/render/${encodeURIComponent(jobId)}`, {
          signal: ac.signal,
          cache: "no-store",
        });
        if (cancelled) return;

        if (!res.ok) {
          let serverError: string | undefined;
          try {
            const body = (await res.json()) as { error?: string };
            serverError = body.error;
          } catch {
            /* ignore non-JSON error body */
          }

          if (res.status >= 500) {
            consecutiveErrors += 1;
            if (consecutiveErrors > MAX_TRANSIENT_ERRORS) {
              setError(
                serverError ??
                  `Render status check failed repeatedly (HTTP ${res.status}).`,
              );
              setActiveJobId(null);
              return;
            }
            scheduleNext();
            return;
          }

          setError(
            serverError ?? `Failed to fetch render status (HTTP ${res.status}).`,
          );
          setActiveJobId(null);
          return;
        }

        const data = (await res.json()) as RenderJobState;
        if (cancelled) return;

        consecutiveErrors = 0;
        setJob(data);

        if (data.status === "failed") {
          setError(data.error ?? "Render failed.");
          setActiveJobId(null);
          void refreshHistory();
          return;
        }
        if (data.status === "cancelled") {
          setError(null);
          setActiveJobId(null);
          void refreshHistory();
          return;
        }
        if (data.status === "completed") {
          setError(null);
          setActiveJobId(null);
          void refreshHistory();
          return;
        }

        scheduleNext();
      } catch (err) {
        if (cancelled) return;
        if (err instanceof Error && err.name === "AbortError") return;

        consecutiveErrors += 1;
        if (consecutiveErrors > MAX_TRANSIENT_ERRORS) {
          setError(
            err instanceof Error
              ? `Lost connection while polling render job: ${err.message}`
              : "Lost connection while polling render job.",
          );
          setActiveJobId(null);
          return;
        }
        scheduleNext();
      }
    };

    if (jobRef.current?.id === jobId) {
      scheduleNext();
    } else {
      void pollOnce();
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      pollController?.abort();
    };
  }, [activeJobId, refreshHistory]);

  const startExport = useCallback(
    async (payload: ExportPayload) => {
      startAbortRef.current?.abort();
      const ac = new AbortController();
      startAbortRef.current = ac;

      setStarting(true);
      setError(null);
      setJob(null);
      setActiveJobId(null);

      try {
        const res = await fetch("/api/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            outputFilename: payload.outputFilename,
            format: payload.format,
            ...(payload.width != null ? { width: payload.width } : {}),
            ...(payload.height != null ? { height: payload.height } : {}),
            ...(payload.fps != null ? { fps: payload.fps } : {}),
            ...(payload.crf != null ? { crf: payload.crf } : {}),
            ...(payload.preset != null ? { preset: payload.preset } : {}),
          }),
          signal: ac.signal,
        });

        let data: {
          jobId?: string;
          status?: RenderJobStatus;
          error?: string;
          format?: ExportFormat;
          outputFormat?: ExportFormat;
          width?: number;
          height?: number;
          fps?: number;
          progressPct?: number;
          etaSec?: number | null;
        } = {};
        try {
          data = (await res.json()) as typeof data;
        } catch {
          /* ignore non-JSON body */
        }

        if (ac.signal.aborted) return;

        if (!res.ok) {
          setError(data.error ?? `Export request failed (HTTP ${res.status}).`);
          return;
        }

        if (!data.jobId) {
          setError("Export response did not return a job ID.");
          return;
        }

        const initialStatus: RenderJobStatus = data.status ?? "queued";
        const nextJob: RenderJobState = {
          id: data.jobId,
          status: initialStatus,
          outputFilename: payload.outputFilename,
          format: data.format ?? data.outputFormat ?? payload.format,
          outputFormat: data.outputFormat ?? data.format ?? payload.format,
          width: data.width ?? payload.width,
          height: data.height ?? payload.height,
          fps: data.fps ?? payload.fps,
          progressPct:
            data.progressPct ?? (initialStatus === "completed" ? 100 : 0),
          etaSec: data.etaSec ?? null,
          error: data.error,
          downloadReady: initialStatus === "completed",
        };
        setJob(nextJob);
        void refreshHistory();

        if (initialStatus === "failed") {
          setError(data.error ?? "Render failed.");
          return;
        }
        if (initialStatus === "completed" || initialStatus === "cancelled") {
          setError(null);
          return;
        }

        setActiveJobId(data.jobId);
      } catch (err) {
        if (ac.signal.aborted) return;
        if (err instanceof Error && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Export failed.");
      } finally {
        if (!ac.signal.aborted) {
          setStarting(false);
        }
        if (startAbortRef.current === ac) {
          startAbortRef.current = null;
        }
      }
    },
    [refreshHistory],
  );

  const cancelJob = useCallback(async () => {
    const targetId = activeJobIdRef.current ?? jobRef.current?.id;
    if (!targetId) return;

    cancelAbortRef.current?.abort();
    const ac = new AbortController();
    cancelAbortRef.current = ac;
    setCancelling(true);
    setError(null);

    try {
      const res = await fetch(`/api/render/${encodeURIComponent(targetId)}`, {
        method: "DELETE",
        signal: ac.signal,
      });
      let data: { ok?: boolean; status?: RenderJobStatus; error?: string } = {};
      try {
        data = (await res.json()) as typeof data;
      } catch {
        /* ignore non-JSON body */
      }
      if (ac.signal.aborted) return;

      if (!res.ok) {
        setError(data.error ?? `Could not cancel render (HTTP ${res.status}).`);
        return;
      }

      setActiveJobId(null);
      setJob((prev) =>
        prev && prev.id === targetId
          ? { ...prev, status: "cancelled", etaSec: null }
          : prev,
      );
      void refreshHistory();
    } catch (err) {
      if (ac.signal.aborted) return;
      if (err instanceof Error && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Failed to cancel render.");
    } finally {
      if (!ac.signal.aborted) {
        setCancelling(false);
      }
      if (cancelAbortRef.current === ac) {
        cancelAbortRef.current = null;
      }
    }
  }, [refreshHistory]);

  const resetJob = useCallback(() => {
    startAbortRef.current?.abort();
    startAbortRef.current = null;
    cancelAbortRef.current?.abort();
    cancelAbortRef.current = null;
    setActiveJobId(null);
    setJob(null);
    setError(null);
    setStarting(false);
    setCancelling(false);
  }, []);

  const progressPct =
    typeof job?.progressPct === "number" && Number.isFinite(job.progressPct)
      ? Math.max(0, Math.min(100, Math.round(job.progressPct)))
      : job?.status === "completed"
        ? 100
        : 0;

  const etaSec =
    typeof job?.etaSec === "number" && Number.isFinite(job.etaSec)
      ? job.etaSec
      : null;

  return {
    job,
    starting,
    polling: activeJobId !== null,
    cancelling,
    error,
    progressPct,
    etaSec,
    history,
    historyLoading,
    startExport,
    cancelJob,
    refreshHistory,
    resetJob,
  };
}
