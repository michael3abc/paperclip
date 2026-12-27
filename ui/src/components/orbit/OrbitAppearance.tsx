import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Check, Pipette } from "lucide-react";
import { Button } from "@/components/ui/button";

const presets = { orbit: "星環", mist: "暮藍", plain: "夜幕" };
const accents = { lavender: "薰衣紫", sky: "晴空藍", mint: "薄荷綠", amber: "琥珀橙", rose: "玫瑰粉" };
type Accent = keyof typeof accents | `#${string}`;
type Paper = { wallpaper: keyof typeof presets; shade: number; blur: number; accent: Accent };
const initial: Paper = { wallpaper: "orbit", shade: 26, blur: 14, accent: "lavender" };

function isCustomColor(value: unknown): value is `#${string}` {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

function isAccent(value: unknown): value is Accent {
  return typeof value === "string" && (Object.hasOwn(accents, value) || isCustomColor(value));
}

function readPaper(key: string): Paper {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      value &&
      typeof value.wallpaper === "string" &&
      Object.hasOwn(presets, value.wallpaper) &&
      Number.isInteger(value.shade) &&
      value.shade >= 15 &&
      value.shade <= 85 &&
      Number.isInteger(value.blur) &&
      value.blur >= 0 &&
      value.blur <= 32
    ) {
      const { wallpaper, shade, blur, accent } = value;
      return {
        wallpaper, shade, blur,
        accent: isAccent(accent) ? accent : initial.accent,
      };
    }
  } catch {
    /* Storage may be unavailable in a private window. */
  }
  return initial;
}

export function OrbitAppearance({ userId, open, onOpenChange, trigger }: {
  userId: string;
  open: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
  onOpenChange: (open: boolean) => void;
}) {
  const key = "paperclip.orbit.v1." + userId;
  const [paper, setPaper] = useState(() => readPaper(key));
  const [custom, setCustom] = useState<File>();
  const [error, setError] = useState("");
  const anchor = useRef<HTMLSpanElement>(null);
  const selection = useRef(0);
  useEffect(
    () => () => {
      selection.current++;
    },
    [],
  );
  // The menu, settings dialog and mobile inspector are portals. Share Orbit
  // preferences with them and clear the account's values before the next paint.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const accent = paper.accent;
    if (isCustomColor(accent)) {
      root.dataset.orbitTone = "custom";
      root.style.setProperty("--orbit-custom", accent);
    } else {
      root.dataset.orbitTone = accent;
    }
    return () => {
      delete root.dataset.orbitTone;
      root.style.removeProperty("--orbit-custom");
    };
  }, [paper.accent]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--orbit-glass-blur", paper.blur + "px");
    return () => { root.style.removeProperty("--orbit-glass-blur"); };
  }, [paper.blur]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--orbit-shade", String(paper.shade / 100));
    return () => { root.style.removeProperty("--orbit-shade"); };
  }, [paper.shade]);
  // Keep one object URL per image, including while the color picker is open.
  useLayoutEffect(() => {
    const shell = anchor.current?.closest<HTMLElement>("[data-orbit]");
    if (!shell) return;
    const url = custom ? URL.createObjectURL(custom) : null;
    shell.dataset.wallpaper = custom ? "custom" : paper.wallpaper;
    const root = document.documentElement;
    if (url) root.style.setProperty("--orbit-upload", "url(" + url + ")");
    return () => {
      if (url) URL.revokeObjectURL(url);
      delete shell.dataset.wallpaper;
      if (url) root.style.removeProperty("--orbit-upload");
    };
  }, [paper.wallpaper, custom]);

  function apply(next: Paper) {
    setPaper(next);
    setError("");
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setError("瀏覽器無法儲存設定，本次仍可使用。");
    }
  }
  function choosePreset(next: Paper) {
    selection.current++;
    setCustom(undefined);
    apply(next);
  }
  async function select(file: File) {
    const id = ++selection.current;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) {
      setError("請選擇 10 MB 以內的 JPG、PNG 或 WebP。");
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (id !== selection.current) return;
      if (image.naturalWidth * image.naturalHeight > 32_000_000) {
        setError("圖片過大，請選擇 3,200 萬像素以內的圖片。");
        return;
      }
      setCustom(file);
      setError("");
    } catch {
      if (id === selection.current) setError("無法讀取這張圖片，請重新選擇。");
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <span ref={anchor} hidden />
      <DialogContent className="orbit-settings" onCloseAutoFocus={event => {
        if (!trigger.current?.isConnected) return;
        event.preventDefault();
        trigger.current.focus();
      }}>
        <DialogHeader>
          <DialogTitle>更換背景</DialogTitle>
          <DialogDescription>
            背景與輔色會記在這台裝置。自己的圖片只在本次瀏覽使用。
          </DialogDescription>
        </DialogHeader>
        <div className="orbit-options">
          {(Object.keys(presets) as (keyof typeof presets)[]).map((id) => (
            <button
              type="button"
              data-wallpaper={id}
              key={id}
              aria-pressed={!custom && paper.wallpaper === id}
              onClick={() => choosePreset({ ...paper, wallpaper: id })}
            >
              {presets[id]}
            </button>
          ))}
        </div>
        <label>
          自己的圖片
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void select(file);
            }}
          />
        </label>
        <fieldset className="orbit-palette">
          <legend>
            輔色 <span>{isCustomColor(paper.accent) ? paper.accent.toUpperCase() : accents[paper.accent]}</span>
          </legend>
          <div className="orbit-swatches">
            {(Object.keys(accents) as (keyof typeof accents)[]).map(tone => (
              <button
                key={tone}
                type="button"
                data-orbit-tone={tone}
                title={accents[tone]}
                aria-label={accents[tone]}
                aria-pressed={paper.accent === tone}
                onClick={() => apply({ ...paper, accent: tone })}
              >
                {paper.accent === tone && <Check aria-hidden />}
              </button>
            ))}
            <label className="orbit-custom-color" title="自訂輔色" data-selected={isCustomColor(paper.accent)}>
              <Pipette aria-hidden />
              <input
                type="color"
                aria-label="自訂輔色"
                defaultValue={isCustomColor(paper.accent) ? paper.accent : undefined}
                onClick={event => {
                  const color = getComputedStyle(document.documentElement).getPropertyValue("--orbit-accent")
                    .trim().replace(/^#([a-f0-9])([a-f0-9])([a-f0-9])$/i, "#$1$1$2$2$3$3");
                  if (isCustomColor(color)) event.currentTarget.value = color;
                }}
                onChange={event => {
                  const accent = event.currentTarget.value;
                  if (isCustomColor(accent)) apply({ ...paper, accent });
                }}
              />
            </label>
          </div>
        </fieldset>
        <label>
          背景壓暗 {paper.shade}%
          <input
            type="range"
            min={15}
            max={85}
            value={paper.shade}
            onChange={(e) => apply({ ...paper, shade: e.target.valueAsNumber })}
          />
        </label>
        <label>
          玻璃模糊 {paper.blur} px
          <input
            type="range"
            min={0}
            max={32}
            value={paper.blur}
            onChange={(e) => apply({ ...paper, blur: e.target.valueAsNumber })}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <Button variant="outline" onClick={() => choosePreset(initial)}>
          還原預設
        </Button>
      </DialogContent>
    </Dialog>
  );
}
