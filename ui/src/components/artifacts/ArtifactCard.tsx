import { htmlPreviewHref } from "@/lib/html-preview";
import { type SyntheticEvent, useEffect, useRef, useState } from "react";
import { Download, ExternalLink, MessageSquare, Paperclip, Play } from "lucide-react";
import type { CompanyArtifact } from "@/api/artifacts";
import { usePdfThumbnail } from "@/hooks/usePdfThumbnail";
import { artifactFileLink } from "@/lib/artifact-file-link";
import { pdfPreviewSource } from "@/lib/pdf-preview";
import { useArtifactPreviewClick } from "./ArtifactPreviewProvider";
import { Link } from "@/lib/router";
import { cn, formatDate } from "@/lib/utils";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { ViewportImage } from "@/components/ViewportImage";

interface ArtifactCardProps {
  artifact: CompanyArtifact;
}

/**
 * Stable, fixed-height preview region shared by every card variant. The fixed
 * aspect ratio is what keeps image / video / text / placeholder cards from
 * shifting layout as previews load (or fail to load).
 */
function PreviewFrame({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("relative aspect-video w-full overflow-hidden bg-accent/20", className)}>
      {children}
    </div>
  );
}

function PlaceholderPreview({ label }: { label?: string }) {
  return (
    <PreviewFrame className="flex items-center justify-center">
      <div className="flex flex-col items-center gap-1.5 text-muted-foreground">
        <Paperclip className="h-7 w-7" aria-hidden="true" />
        {label ? <span className="text-(length:--text-micro) font-medium uppercase tracking-wide">{label}</span> : null}
      </div>
    </PreviewFrame>
  );
}

type PreviewArtifact = Pick<CompanyArtifact, "mediaKind" | "contentPath" | "title"> & Partial<Pick<CompanyArtifact, "source" | "previewText" | "contentType">>;

function ImagePreview({ artifact, deferMedia }: { artifact: PreviewArtifact; deferMedia: boolean }) {
  const [errored, setErrored] = useState(false);
  if (errored || !artifact.contentPath) {
    return <PlaceholderPreview label="Image" />;
  }
  const Image = deferMedia ? ViewportImage : "img";
  return (
    <PreviewFrame>
      <Image
        src={artifact.contentPath}
        alt={artifact.title}
        loading="lazy"
        className="h-full w-full object-cover"
        onError={() => setErrored(true)}
      />
    </PreviewFrame>
  );
}

function VideoPlaceholder() {
  return (
    <PreviewFrame className="flex items-center justify-center bg-background">
      <Play className="size-5 text-muted-foreground" aria-hidden="true" />
    </PreviewFrame>
  );
}

function VideoPreview({ artifact }: { artifact: PreviewArtifact }) {
  const [errored, setErrored] = useState(false);
  const [frameReady, setFrameReady] = useState(false);
  const thumbnailSeekRequested = useRef(false);
  const frameReadyFallbackTimer = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (frameReadyFallbackTimer.current !== null) {
        window.clearTimeout(frameReadyFallbackTimer.current);
      }
    };
  }, []);
  if (errored || !artifact.contentPath) {
    return (
      <PreviewFrame className="flex items-center justify-center bg-black/80">
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white/15">
          <Play className="h-5 w-5 translate-x-0.5 text-white" aria-hidden="true" />
        </div>
      </PreviewFrame>
    );
  }

  const markFrameReady = () => {
    if (frameReadyFallbackTimer.current !== null) {
      window.clearTimeout(frameReadyFallbackTimer.current);
      frameReadyFallbackTimer.current = null;
    }
    setFrameReady(true);
  };
  const scheduleFrameReadyFallback = () => {
    if (frameReadyFallbackTimer.current !== null) {
      window.clearTimeout(frameReadyFallbackTimer.current);
    }
    frameReadyFallbackTimer.current = window.setTimeout(markFrameReady, 3000);
  };
  const loadThumbnailFrame = (event: SyntheticEvent<HTMLVideoElement>) => {
    if (thumbnailSeekRequested.current) return;
    thumbnailSeekRequested.current = true;
    const video = event.currentTarget;
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const seekTarget = duration > 0 ? Math.min(1, duration / 4) : 0.05;
    try {
      if (Math.abs(video.currentTime - seekTarget) > 0.001) {
        video.currentTime = seekTarget;
        scheduleFrameReadyFallback();
      } else {
        markFrameReady();
      }
    } catch {
      markFrameReady();
    }
  };
  const handleLoadedData = (event: SyntheticEvent<HTMLVideoElement>) => {
    if (thumbnailSeekRequested.current || event.currentTarget.currentTime > 0) {
      markFrameReady();
    }
  };

  return (
    <PreviewFrame className="bg-black">
      <video
        src={artifact.contentPath}
        preload="metadata"
        muted
        playsInline
        data-frame-ready={frameReady ? "true" : "false"}
        className={cn("h-full w-full object-contain transition-opacity", frameReady ? "opacity-100" : "opacity-0")}
        onLoadedMetadata={loadThumbnailFrame}
        onLoadedData={handleLoadedData}
        onSeeked={markFrameReady}
        onError={() => setErrored(true)}
      />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-black/55">
          <Play className="h-5 w-5 translate-x-0.5 text-white" aria-hidden="true" />
        </div>
      </div>
    </PreviewFrame>
  );
}

/** First page of a PDF, drawn once the card is near the viewport; the file placeholder stays when it cannot be read. */
function PdfPreview({ artifact }: { artifact: PreviewArtifact }) {
  const frame = useRef<HTMLDivElement>(null);
  const source = artifact.contentPath
    ? pdfPreviewSource({ href: artifact.contentPath, filename: artifact.title, contentType: artifact.contentType })
    : null;
  const state = usePdfThumbnail(frame, source);
  if (!source || state.status === "failed") return <PlaceholderPreview label="PDF" />;
  return (
    <PreviewFrame>
      <div ref={frame} className="absolute inset-0" data-pdf-thumbnail={state.status}>
        {state.status === "ready" ? (
          <img
            src={state.thumbnail.url}
            alt={artifact.title}
            className="h-full w-full object-cover object-top"
            draggable={false}
          />
        ) : null}
      </div>
    </PreviewFrame>
  );
}

function TextPreview({ artifact }: { artifact: PreviewArtifact }) {
  const preview = artifact.previewText?.trim();
  if (!preview) {
    return <PlaceholderPreview label={artifact.source === "document" ? "Document" : "Text"} />;
  }
  return (
    <PreviewFrame className="bg-card">
      <div className="absolute inset-0 overflow-hidden p-3">
        {/* Always masked in session replay, even for a company whose work
            content shows: the server strips hyphens and underscores from this
            text and cuts it at 280 characters (`normalizePreviewText`), so a
            credential in it no longer matches any format the redaction knows. */}
        <p className={cn("max-h-full overflow-hidden whitespace-pre-wrap break-words text-base leading-6 text-muted-foreground/75", ANALYTICS_MASK_CLASS)}>
          {preview}
        </p>
      </div>
      <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-10 bg-gradient-to-t from-card to-transparent" />
    </PreviewFrame>
  );
}

export function ArtifactPreview({ artifact, deferMedia = false }: { artifact: PreviewArtifact; deferMedia?: boolean }) {
  switch (artifact.mediaKind) {
    case "image":
      return <ImagePreview key={artifact.contentPath} artifact={artifact} deferMedia={deferMedia} />;
    case "video":
      return deferMedia ? <VideoPlaceholder /> : <VideoPreview key={artifact.contentPath} artifact={artifact} />;
    case "text":
    case "document":
      return <TextPreview artifact={artifact} />;
    case "file":
      return pdfPreviewSource({ href: artifact.contentPath ?? "", filename: artifact.title, contentType: artifact.contentType })
        ? <PdfPreview key={artifact.contentPath} artifact={artifact} />
        : <PlaceholderPreview label="File" />;
    case "empty":
    default:
      return <PlaceholderPreview />;
  }
}

function SecondaryAction({
  href,
  download,
  sameTab,
  title,
  children,
}: {
  href: string;
  download?: boolean;
  /** An in-app page (the artifact's task) opens in place. */
  sameTab?: boolean;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      {...(download ? { download: "" } : sameTab ? {} : { target: "_blank", rel: "noreferrer" })}
      title={title}
      aria-label={title}
      onClick={(event) => event.stopPropagation()}
      className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      {children}
    </a>
  );
}

const CARD_CLASS = "group flex flex-col overflow-hidden rounded-lg border border-border bg-card cursor-pointer transition-colors hover:border-foreground/20 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * A file-backed artifact opens its stored file in the preview window (a
 * modifier click opens a new tab); the task stays one click away. Documents and
 * work products without a file keep opening their task.
 */
export function ArtifactCard({ artifact }: ArtifactCardProps) {
  const file = artifactFileLink(artifact);
  const onFileClick = useArtifactPreviewClick();
  const html = file && htmlPreviewHref(file.href, file.filename, file.contentType);
  const body = (
    <>
      <ArtifactPreview artifact={artifact} />

      <div className="flex flex-1 flex-col gap-1 p-3">
        <div className="flex h-7 items-start justify-between gap-2">
          <h3
            className="min-w-0 flex-1 truncate text-sm font-medium leading-7 text-foreground/85"
            title={artifact.title}
          >
            {artifact.title}
          </h3>
          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            {file ? (
              <SecondaryAction href={artifact.href} sameTab title={`Open ${artifact.issue.identifier}`}>
                <MessageSquare className="h-3.5 w-3.5" />
              </SecondaryAction>
            ) : artifact.openPath ? (
              <SecondaryAction href={html ?? artifact.openPath} title="Open file in new tab">
                <ExternalLink className="h-3.5 w-3.5" />
              </SecondaryAction>
            ) : null}
            {artifact.downloadPath ? (
              <SecondaryAction href={artifact.downloadPath} download title="Download file">
                <Download className="h-3.5 w-3.5" />
              </SecondaryAction>
            ) : null}
          </div>
        </div>

        <div className="mt-0.5 flex items-center gap-1.5 text-(length:--text-micro) text-muted-foreground/65">
          <span>Last edited {formatDate(artifact.updatedAt)}</span>
          {artifact.createdByAgent ? (
            <>
              <span className="text-muted-foreground/50">·</span>
              <span className="truncate">{artifact.createdByAgent.name}</span>
            </>
          ) : null}
        </div>
      </div>
    </>
  );
  if (file) {
    return (
      // design-allow(card-pattern): file <a> card, as the navigation <Link> card below; Card renders a div and would break anchor semantics.
      <a
        href={html ?? file.href}
        target="_blank"
        rel="noreferrer"
        data-testid="artifact-card"
        data-media-kind={artifact.mediaKind}
        className={CARD_CLASS}
        onClick={html ? undefined : (event) => onFileClick(event, file)}
      >
        {body}
      </a>
    );
  }
  return (
    <Link
      // design-allow(card-pattern): navigation <Link> card; Card renders a div and would break anchor semantics (C5a Run 3)
      to={artifact.href}
      disableIssueQuicklook
      data-testid="artifact-card"
      data-media-kind={artifact.mediaKind}
      className={CARD_CLASS}
    >
      {body}
    </Link>
  );
}
