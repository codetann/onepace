import { useState } from "react";
import { Button, Tooltip } from "@heroui/react";
import {
  BiCheckCircle,
  BiDownload,
  BiErrorCircle,
  BiLoaderAlt,
  BiTrash,
  BiX,
} from "react-icons/bi";
import { useDownloadsStore } from "@/hooks/useDownloads";
import { formatBytes, getEpisodeDownloadKey } from "@/utils/offlineStorage";
import type { Arc, Episode } from "@/typings";

interface EpisodeDownloadButtonProps {
  arc: Arc;
  episode: Episode;
  /** "compact" for episode cards, "labeled" for episode detail page */
  variant?: "compact" | "labeled";
}

export default function EpisodeDownloadButton({
  arc,
  episode,
  variant = "compact",
}: EpisodeDownloadButtonProps) {
  const key = getEpisodeDownloadKey(arc.id, episode.id);
  const downloaded = useDownloadsStore((s) => s.downloads[key]);
  const active = useDownloadsStore((s) => s.activeDownloads[key]);
  const isOnline = useDownloadsStore((s) => s.isOnline);
  const downloadEpisode = useDownloadsStore((s) => s.downloadEpisode);
  const cancelDownload = useDownloadsStore((s) => s.cancelDownload);
  const deleteDownload = useDownloadsStore((s) => s.deleteDownload);

  const [isHovered, setIsHovered] = useState(false);

  const episodeLabel =
    episode.altTitle || `${arc.title} Episode ${episode.id}`;

  const stop = (e: React.MouseEvent) => {
    e.stopPropagation();
  };

  // 1. Active download state (queued / downloading / saving / error)
  if (active) {
    if (active.status === "error") {
      return (
        <Tooltip delay={200}>
          <Tooltip.Trigger>
            <Button
              size="sm"
              variant="ghost"
              className="text-xs h-7 px-2 text-danger hover:bg-danger/10 flex items-center gap-1 cursor-pointer z-10 rounded-lg"
              onClick={stop}
              onPress={() => void downloadEpisode(arc, episode)}
              aria-label={`Retry downloading ${episodeLabel}`}
            >
              <BiErrorCircle className="size-4 shrink-0" />
              <span>Retry</span>
            </Button>
          </Tooltip.Trigger>
          <Tooltip.Content placement="top">
            {active.error || "Download failed — click to retry"}
          </Tooltip.Content>
        </Tooltip>
      );
    }

    const statusText =
      active.status === "queued"
        ? "Queued"
        : active.status === "saving"
          ? "Saving..."
          : active.totalBytes > 0
            ? `${active.progress}%`
            : formatBytes(active.receivedBytes);

    return (
      <Tooltip delay={200}>
        <Tooltip.Trigger>
          <Button
            size="sm"
            variant="ghost"
            className="text-xs h-7 px-2 text-accent hover:text-danger hover:bg-danger/10 flex items-center gap-1.5 cursor-pointer z-10 rounded-lg transition-colors"
            onClick={stop}
            onPress={() => cancelDownload(arc.id, episode.id)}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            aria-label={`Cancel download of ${episodeLabel} (${statusText})`}
          >
            {isHovered ? (
              <BiX className="size-4 shrink-0" />
            ) : (
              <BiLoaderAlt className="size-3.5 shrink-0 animate-spin" />
            )}
            <span className="tabular-nums font-medium">
              {isHovered ? "Cancel" : statusText}
            </span>
          </Button>
        </Tooltip.Trigger>
        <Tooltip.Content placement="top">
          {active.status === "downloading" && active.totalBytes > 0
            ? `Downloading ${formatBytes(active.receivedBytes)} / ${formatBytes(active.totalBytes)} — click to cancel`
            : "Click to cancel download"}
        </Tooltip.Content>
      </Tooltip>
    );
  }

  // 2. Downloaded state
  if (downloaded) {
    return (
      <Tooltip delay={250}>
        <Tooltip.Trigger>
          <Button
            size="sm"
            variant="ghost"
            className={`text-xs h-7 px-2 flex items-center gap-1 cursor-pointer z-10 rounded-lg transition-colors ${
              isHovered
                ? "text-danger bg-danger/10"
                : "text-emerald-500 hover:bg-danger/10"
            }`}
            onClick={stop}
            onPress={() => void deleteDownload(arc.id, episode.id)}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            aria-label={`Remove offline copy of ${episodeLabel} (${formatBytes(downloaded.sizeBytes)})`}
          >
            {isHovered ? (
              <>
                <BiTrash className="size-3.5 shrink-0" />
                <span>Remove</span>
              </>
            ) : (
              <>
                <BiCheckCircle className="size-4 shrink-0" />
                <span>
                  {variant === "labeled"
                    ? `Downloaded (${formatBytes(downloaded.sizeBytes)})`
                    : "Offline"}
                </span>
              </>
            )}
          </Button>
        </Tooltip.Trigger>
        <Tooltip.Content placement="top">
          Saved offline ({formatBytes(downloaded.sizeBytes)}) — click to remove
        </Tooltip.Content>
      </Tooltip>
    );
  }

  // 3. Idle (not downloaded)
  return (
    <Tooltip delay={300}>
      <Tooltip.Trigger>
        <Button
          size="sm"
          variant="ghost"
          isDisabled={!isOnline}
          className="text-xs h-7 px-2 text-muted hover:text-accent hover:bg-accent/10 flex items-center gap-1 cursor-pointer z-10 rounded-lg transition-colors"
          onClick={stop}
          onPress={() => void downloadEpisode(arc, episode)}
          aria-label={`Download ${episodeLabel} for offline viewing`}
        >
          <BiDownload className="size-4 shrink-0" />
          {variant === "labeled" && <span>Download</span>}
        </Button>
      </Tooltip.Trigger>
      <Tooltip.Content placement="top">
        {isOnline
          ? "Download episode for offline viewing"
          : "Connect to the internet to download"}
      </Tooltip.Content>
    </Tooltip>
  );
}
