import { useCallback, useEffect, useRef } from "react";
import { useOptionalToastActions } from "@/context/ToastContext";

/**
 * A stable callback that shows a terminal's clipboard problems as a toast.
 * It never changes identity, so passing it to an effect does not reopen a shell.
 */
export function useHostTerminalNotice() {
  const toast = useOptionalToastActions();
  const latest = useRef(toast);
  useEffect(() => { latest.current = toast; }, [toast]);
  return useCallback((message: string) => { latest.current?.pushToast({ title: message, tone: "warn" }); }, []);
}
