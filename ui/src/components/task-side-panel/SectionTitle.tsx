import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The one heading style of the conversation Tasks tab, its Progress card and the Progress tab. */
export function SectionTitle({ children, count, className }: { children: ReactNode; count?: number; className?: string }) {
  return (
    <h3 className={cn("flex items-center gap-1.5 text-xs font-medium uppercase tracking-(--tracking-caps) text-muted-foreground", className)}>
      {children}
      {count !== undefined && <span className="rounded-full bg-muted px-1.5 font-mono text-xs normal-case tracking-normal">{count}</span>}
    </h3>
  );
}
