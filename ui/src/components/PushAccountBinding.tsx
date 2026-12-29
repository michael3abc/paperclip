import { useEffect, useRef, useState } from "react";
import { useAccountIdentity } from "../api/companies-query";
import { useCompany } from "../context/CompanyContext";
import { reconcilePushAccount, refreshPushBinding } from "../lib/web-push";

export function PushAccountBinding() {
  const { userId, settled } = useAccountIdentity();
  const { selectedCompanyId } = useCompany();
  const reconciled = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!settled || !userId) return; // Expiry is not an explicit sign-out.
    let attempt = 0;
    const sync = (work: Promise<void>) => {
      const current = ++attempt;
      void work.then(() => { if (current === attempt) setError(null); },
        reason => { if (current === attempt) setError(reason instanceof Error ? reason.message : "推播帳號同步失敗。"); });
    };
    // The in-page feed disconnects in the background and follows one company.
    // Keep the independent, account-wide worker ready at those transitions.
    const refresh = () => sync(refreshPushBinding(userId));
    const onVisibilityChange = () => { if (document.hidden) refresh(); };
    navigator.serviceWorker?.addEventListener("controllerchange", refresh);
    // A desktop window can lose focus before (or without) being marked hidden.
    window.addEventListener("blur", refresh);
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (reconciled.current !== userId) {
      reconciled.current = userId;
      sync(reconcilePushAccount(userId));
    } else refresh();
    return () => {
      attempt++;
      navigator.serviceWorker?.removeEventListener("controllerchange", refresh);
      window.removeEventListener("blur", refresh);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [userId, settled, selectedCompanyId]);
  return error ? <p role="alert" className="p-2 text-sm text-destructive">{error}</p> : null;
}
