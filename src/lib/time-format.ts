/** Consistent timeline-style time: HH:MM:SS.mmm (handles millisecond rollover cleanly). */
export function formatTimeHMS(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00:00.000";
  const totalMs = Math.round(sec * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const wholeSec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(wholeSec).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}
