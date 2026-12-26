import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { Image as Picture } from "lucide-react";
import { useAccountIdentity } from "@/api/companies-query";
import { Button } from "../ui/button";
import { OrbitAppearance } from "./OrbitAppearance";

const OrbitCompany = createContext<string | null>(null);
export const useOrbitCompany = () => useContext(OrbitCompany);
const AppearanceAction = createContext<((trigger: HTMLButtonElement) => void) | null>(null);

// The panel and its tabs can unmount. Keep the session wallpaper and its
// object URL with the workspace instead, and discard them on an account change.
export function OrbitWorkspace({ companyId, children }: { companyId: string | null; children: ReactNode }) {
  const { current, userId } = useAccountIdentity();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const owner = companyId && current ? userId : null;
  return (
    <OrbitCompany.Provider value={companyId}>
      <AppearanceAction.Provider value={owner ? (button) => {
        trigger.current = button;
        setEditing(owner);
      } : null}>
        {children}
        {owner && (
          <OrbitAppearance key={owner} userId={owner} open={editing === owner} trigger={trigger}
            onOpenChange={(open) => setEditing(open ? owner : null)} />
        )}
      </AppearanceAction.Provider>
    </OrbitCompany.Provider>
  );
}

export function OrbitAppearanceButton() {
  const open = useContext(AppearanceAction);
  return open ? (
    <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground"
      onClick={event => open(event.currentTarget)} aria-haspopup="dialog" aria-label="更換背景" title="更換背景">
      <Picture aria-hidden />
    </Button>
  ) : null;
}
