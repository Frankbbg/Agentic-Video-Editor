/**
 * Render job worker CLI.
 *
 * Usage:
 *   npm run worker:render               # recover stale jobs, drain queued jobs in createdAt order, exit
 *   npm run worker:render -- --daemon   # continuously poll for queued jobs until SIGINT/SIGTERM
 *   npm run worker:render -- --watch    # alias for --daemon
 */
import { listQueuedJobIds, readJob } from "@/render/jobs/job-store";
import {
  cancelRenderJob,
  ensureStaleJobsRecovered,
  getActiveRenderJobIds,
  processOneJob,
} from "@/render/jobs/worker";

const DEFAULT_POLL_MS = 2000;
const MIN_POLL_MS = 200;

function parsePollIntervalMs(argv: string[]): number {
  const flag = argv.find((arg) => arg.startsWith("--poll-ms="));
  const raw = flag
    ? flag.slice("--poll-ms=".length)
    : process.env.RENDER_WORKER_POLL_MS;
  if (!raw) return DEFAULT_POLL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < MIN_POLL_MS) return DEFAULT_POLL_MS;
  return Math.floor(parsed);
}

function isDaemonMode(argv: string[]): boolean {
  return argv.includes("--daemon") || argv.includes("--watch");
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const daemon = isDaemonMode(argv);
  const pollMs = parsePollIntervalMs(argv);

  let shutdownRequested = false;
  let wakeSleep: (() => void) | null = null;

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (shutdownRequested) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        wakeSleep = null;
        resolve();
      }, ms);
      wakeSleep = () => {
        clearTimeout(timer);
        wakeSleep = null;
        resolve();
      };
    });

  const onSignal = (signal: NodeJS.Signals) => {
    if (!shutdownRequested) {
      shutdownRequested = true;
      console.log(`Received ${signal}, shutting down render worker...`);
      wakeSleep?.();
      return;
    }
    console.log(`Received second ${signal}, cancelling active render jobs...`);
    for (const activeId of getActiveRenderJobIds()) {
      void cancelRenderJob(activeId);
    }
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    const recovered = await ensureStaleJobsRecovered();
    if (recovered > 0) {
      console.log(`Recovered ${recovered} stale running job(s).`);
    }

    if (!daemon) {
      const attempted = new Set<string>();
      let processed = 0;

      while (!shutdownRequested) {
        const ids = (await listQueuedJobIds()).filter(
          (id) => !attempted.has(id),
        );
        if (ids.length === 0) break;
        const id = ids[0];
        attempted.add(id);
        console.log("Processing job", id);
        await processOneJob(id);
        processed += 1;
      }

      if (processed === 0) {
        console.log("No queued jobs.");
      } else {
        console.log(`Done. Processed ${processed} job(s).`);
      }
      return;
    }

    console.log(
      `Render worker started in daemon mode (polling every ${pollMs}ms).`,
    );

    while (!shutdownRequested) {
      const ids = await listQueuedJobIds();
      if (ids.length === 0) {
        await sleep(pollMs);
        continue;
      }

      let madeProgress = false;
      for (const id of ids) {
        if (shutdownRequested) break;
        console.log("Processing job", id);
        await processOneJob(id);
        const after = await readJob(id);
        if (!after || after.status !== "queued") {
          madeProgress = true;
          break;
        }
      }

      if (!madeProgress && !shutdownRequested) {
        await sleep(pollMs);
      }
    }

    console.log("Render worker stopped cleanly.");
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
