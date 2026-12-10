import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { cn } from "@/lib/utils";

const pendingImages = new Map<Element, () => void>();
let observer: IntersectionObserver | undefined;

function stopObserving(element: Element) {
  pendingImages.delete(element);
  observer?.unobserve(element);
  if (!pendingImages.size) {
    observer?.disconnect();
    observer = undefined;
  }
}

/** The browser clips intersections to scroll containers and hidden panels. */
export function ViewportImage({ src, className, ...props }: ComponentPropsWithoutRef<"img">) {
  const ref = useRef<HTMLImageElement>(null);
  const [visibleSrc, setVisibleSrc] = useState<string>();
  const visible = visibleSrc === src;
  useEffect(() => {
    const image = ref.current;
    if (!image || visible || !src || typeof IntersectionObserver === "undefined") return;
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        pendingImages.get(entry.target)?.();
        stopObserving(entry.target);
      }
    });
    pendingImages.set(image, () => setVisibleSrc(src));
    observer.observe(image);
    return () => stopObserving(image);
  }, [src, visible]);
  const shouldLoad = visible || typeof IntersectionObserver === "undefined";
  return <img {...props} ref={ref} src={shouldLoad ? src : undefined} loading="lazy" decoding="async"
    className={cn(!shouldLoad && "min-h-6 min-w-6", className)} />;
}
