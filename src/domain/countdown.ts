/** A live countdown to a class: "Starts in 2d 4h", "Starts in 3h 20m", "Starts in 12m 05s", then "Happening now". */
export function countdownText(msUntilStart: number): string {
  if (msUntilStart <= 0) return "Happening now";
  const totalSeconds = Math.floor(msUntilStart / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `Starts in ${days}d ${hours}h`;
  if (hours > 0) return `Starts in ${hours}h ${minutes}m`;
  return `Starts in ${minutes}m ${String(seconds).padStart(2, "0")}s`;
}
