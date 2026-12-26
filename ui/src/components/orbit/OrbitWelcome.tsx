import { createContext, useContext, useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  FolderOpen,
  Globe,
  Inbox,
  Infinity as Loop,
  ListChecks,
  Pause,
  Play,
  Waves,
} from "lucide-react";
import { useAccountIdentity, useAccountSessionQuery } from "@/api/companies-query";
import { Link } from "@/lib/router";
import { mountOrbit } from "@/lib/orbit-particles";

export const OrbitContext = createContext(false);
export const useOrbit = () => useContext(OrbitContext);

const shapes = [
  { icon: Globe, name: "球體" },
  { icon: Waves, name: "波浪" },
  { icon: Loop, name: "無限環" },
];

export function OrbitParticles({ small = false }: { small?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const animation = useRef<ReturnType<typeof mountOrbit>>(undefined);
  const [shape, setShape] = useState(0);
  const [paused, setPaused] = useState(false);
  const [available, setAvailable] = useState(true);
  useEffect(() => {
    if (!canvas.current) return;
    const renderer = mountOrbit(canvas.current, small, setShape, setPaused);
    animation.current = renderer;
    if (!renderer) setAvailable(false);
    return () => {
      renderer?.destroy();
      animation.current = undefined;
    };
  }, [small]);
  if (!available) return null;
  const action = paused ? "播放動畫" : "暫停動畫";
  return (
    <div className={small ? "orbit-visual orbit-mini" : "orbit-visual"}>
      <canvas ref={canvas} aria-hidden="true" />
      {!small && (
        <div className="orbit-controls" role="group" aria-label="粒子動畫" data-paused={paused}>
          {shapes.map(({ icon: Icon, name }, i) => (
            <button
              key={name}
              type="button"
              title={name}
              aria-label={name}
              aria-pressed={shape === i}
              onClick={() => animation.current?.choose(i)}
            >
              <Icon size={16} />
            </button>
          ))}
          <button
            type="button"
            title={action}
            aria-label={action}
            onClick={() => animation.current?.pause(!paused)}
          >
            {paused ? <Play size={15} /> : <Pause size={15} />}
          </button>
        </div>
      )}
    </div>
  );
}

export function OrbitWelcome() {
  const { current } = useAccountIdentity();
  const { data } = useAccountSessionQuery();
  const name = current && data?.user.name?.trim();
  const hour = new Date().getHours();
  const greeting = hour < 5 || hour >= 18 ? "晚上好" : hour < 12 ? "早安" : "午安";
  return (
    <div className="orbit-welcome">
      <OrbitParticles />
      <h2>
        {greeting}
        {name ? "，" + name : ""}
      </h2>
      <Link disableIssueQuicklook to="/issues/active">
        查看進行中的任務 <ChevronRight size={14} />
      </Link>
    </div>
  );
}

export function OrbitShortcuts({ coordinator }: { coordinator: boolean }) {
  return (
    <nav className="orbit-shortcuts" aria-label="工作捷徑">
      <Link disableIssueQuicklook to="/issues/recent">
        <ListChecks size={15} /> 最近進度
      </Link>
      <Link to={coordinator ? "/decisions" : "/inbox"}>
        <Inbox size={15} /> 查看待確認
      </Link>
      <Link to="/artifacts">
        <FolderOpen size={15} /> 最近的檔案
      </Link>
    </nav>
  );
}
