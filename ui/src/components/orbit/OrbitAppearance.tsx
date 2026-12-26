import { useEffect, useRef, useState, type RefObject } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

const presets = { orbit: "星環", mist: "暮藍", plain: "夜幕" };
type Paper = { wallpaper: keyof typeof presets | "custom"; shade: number; blur: number };
const initial: Paper = { wallpaper: "orbit", shade: 26, blur: 14 };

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
    )
      return value;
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
  useEffect(() => {
    const shell = anchor.current?.closest<HTMLElement>("[data-orbit]");
    if (!shell) return;
    const url = custom && paper.wallpaper === "custom" ? URL.createObjectURL(custom) : null;
    shell.dataset.wallpaper = paper.wallpaper;
    if (url) shell.style.setProperty("--orbit-picture", "url(" + url + ")");
    shell.style.setProperty("--orbit-shade", String(paper.shade / 100));
    shell.style.setProperty("--orbit-blur", paper.blur + "px");
    return () => {
      if (url) URL.revokeObjectURL(url);
      delete shell.dataset.wallpaper;
      for (const field of ["--orbit-picture", "--orbit-shade", "--orbit-blur"])
        shell.style.removeProperty(field);
    };
  }, [paper, custom]);

  function apply(next: Paper) {
    selection.current++;
    setPaper(next);
    setError("");
    if (next.wallpaper !== "custom") {
      setCustom(undefined);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        setError("瀏覽器無法儲存設定，本次仍可使用。");
      }
    }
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
      apply({ ...paper, wallpaper: "custom" });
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
            預設背景會儲存在這台裝置。自己的圖片只在這次瀏覽使用，不會上傳。
          </DialogDescription>
        </DialogHeader>
        <div className="orbit-options">
          {(Object.keys(presets) as (keyof typeof presets)[]).map((id) => (
            <button
              type="button"
              data-wallpaper={id}
              key={id}
              aria-pressed={paper.wallpaper === id}
              onClick={() => apply({ ...paper, wallpaper: id })}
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
        <Button variant="outline" onClick={() => apply(initial)}>
          還原預設
        </Button>
      </DialogContent>
    </Dialog>
  );
}
