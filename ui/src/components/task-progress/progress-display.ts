import { useEffect, useState } from "react";
import type { ProgressErrorCode } from "@paperclipai/shared";
import { usePageVisibility } from "@/lib/page-visibility";

export const progressErrors: Record<ProgressErrorCode, string> = {
  host_not_available: "Source host is unavailable for this company.",
  path_rejected: "Source path is not allowed.",
  not_found: "Source file was not found.",
  not_regular_file: "Source must be a regular file.",
  read_failed: "Could not read the source file.",
  timeout: "Source read timed out.",
  circuit_open: "Source host is temporarily unreachable.",
  parse_no_match: "No matching progress in the source.",
  too_large: "JSON source exceeds 64 KB.",
  invalid_json: "JSON source has an invalid format.",
};
export function useProgressClock(active: boolean) {
  const [now, setNow] = useState(Date.now);
  const { visible } = usePageVisibility();
  useEffect(() => {
    if (!active || !visible) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, [active, visible]);
  return now;
}
export function progressEta(etaAt: string | null, now: number): string | null {
  if (!etaAt) return null;
  const minutes = Math.max(0, Math.ceil((Date.parse(etaAt) - now) / 60000));
  const duration = minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
  return `${duration} (${new Date(etaAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`;
}
export function minutesSince(at: string | null, now: number) {
  return at ? Math.max(0, Math.floor((now - Date.parse(at)) / 60000)) : null;
}
