import { useEffect, useRef, useState } from "react";
import { EpisodeDownloadButton, Episodes, Layout, VideoPlayer } from "@/components";
import { Breadcrumbs, Button, Chip, Spinner } from "@heroui/react";
import {
  BiBook,
  BiCheck,
  BiChevronLeft,
  BiChevronRight,
  BiCloudDownload,
  BiTv,
  BiWifiOff,
} from "react-icons/bi";
import { motion } from "framer-motion";
import { getArcBackground, offlineStorage } from "@/utils";
import { jellyfinClient } from "@/api/jellyfin/client";
import { useDataContext } from "@/context";
import { useDownloadsStore } from "@/hooks/useDownloads";
import { useParams } from "react-router";
import { DATA } from "@/data/data";
import type { Arc, Episode } from "@/typings";

export default function EpisodePage() {
  const { arcId, episodeId } = useParams();
  const {
    nextEpisode,
    previousEpisode,
    previousArc,
    nextArc,
    arc,
    episode,
    navigate,
    isLoadingArc,
    isLoadingEpisode,
    isEpisodePlayed,
    toggleEpisodePlayed,
  } = useDataContext();
  const isOnline = useDownloadsStore((s) => s.isOnline);

  const parsedArcId = parseInt(arcId || "0", 10);
  const parsedEpisodeId = parseInt(episodeId || "0", 10);
  const episodeKey = `${parsedArcId}-${parsedEpisodeId}`;

  const [loadingObservedForKey, setLoadingObservedForKey] = useState<string | null>(
    null,
  );
  const lastReadyMediaRef = useRef<{
    src: string;
    playbackInfo: NonNullable<Episode["video"]>["info"];
    jellyfinItemId?: string;
    subtitles?: Episode["subtitles"];
    title: string;
    subtitle: string;
    initialPlaybackPositionTicks?: number;
    poster?: string;
    onPositionSave?: (ticks: number) => void;
  } | null>(null);

  useEffect(() => {
    if (isLoadingEpisode) {
      setLoadingObservedForKey(episodeKey);
    }
  }, [isLoadingEpisode, episodeKey]);

  const targetArc = DATA.arcs.find((a) => a.id === parsedArcId) as Arc | undefined;
  const targetEpisode = targetArc?.episodes.find((e) => e.id === parsedEpisodeId) as Episode | undefined;

  const currentArc = arc && arc.id === parsedArcId ? arc : targetArc;
  const currentEpisode: Episode | undefined =
    episode && episode.id === parsedEpisodeId ? episode : targetEpisode;
  const arcBackground = getArcBackground(currentArc);

  const currentEpisodeTitle =
    currentEpisode?.altTitle ||
    (currentArc && currentEpisode
      ? `${currentArc.title} Episode ${currentEpisode.id}`
      : "Episode");

  const nextTargetTitle = nextEpisode
    ? nextEpisode.altTitle || `${currentArc?.title} Episode ${nextEpisode.id}`
    : nextArc
      ? `${nextArc.title} Episode 1`
      : undefined;

  const handlePreviousEpisode = () => {
    if (previousEpisode) {
      return navigate(`/${currentArc?.id}/${previousEpisode.id}`);
    }
    if (previousArc) {
      return navigate(`/${previousArc.id}/${previousArc.episodes.length}`);
    }
  };

  const handleNextEpisode = async () => {
    if (currentArc && currentEpisode) {
      try {
        await toggleEpisodePlayed(currentArc.id, currentEpisode.id);
      } catch (error) {
        console.error("Failed to mark episode played before navigating:", error);
      }
    }

    if (nextEpisode) {
      return navigate(`/${currentArc?.id}/${nextEpisode.id}`);
    }
    if (nextArc) {
      return navigate(`/${nextArc.id}/1`);
    }
  };

  if (!currentArc || !currentEpisode) {
    if (isLoadingArc || isLoadingEpisode) {
      return (
        <Layout>
          <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4 w-full">
            <Spinner size="lg" color="accent" />
            <p className="text-white/60 text-sm animate-pulse">Loading episode...</p>
          </div>
        </Layout>
      );
    }

    return (
      <Layout>
        <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4 w-full text-center">
          <h2 className="text-2xl font-bold text-white">Episode not found</h2>
          <p className="text-muted text-sm">We couldn't find the episode you're looking for.</p>
          <Button
            variant="primary"
            onPress={() => navigate(currentArc ? `/${currentArc.id}` : "/1")}
          >
            {currentArc ? `Back to ${currentArc.title}` : "Go to Romance Dawn"}
          </Button>
        </div>
      </Layout>
    );
  }

  const isVideoReady = Boolean(
    !isLoadingEpisode &&
      episode &&
      episode.id === parsedEpisodeId &&
      episode.video?.url,
  );

  const isWaitingForEpisodeFetch =
    !isVideoReady &&
    (isLoadingEpisode || loadingObservedForKey !== episodeKey);

  const isWatched = Boolean(
    currentEpisode.metadata?.UserData?.Played ??
      isEpisodePlayed(currentArc.id, currentEpisode.id),
  );
  const isOfflinePlayback = Boolean(episode?.offline?.isOfflinePlayback);

  if (isVideoReady && episode) {
    lastReadyMediaRef.current = {
      src: episode.video?.url || "",
      playbackInfo: episode.video?.info,
      jellyfinItemId: episode.metadata?.Id,
      subtitles: episode.subtitles,
      title: currentEpisodeTitle,
      subtitle: currentArc.title,
      initialPlaybackPositionTicks:
        episode.metadata?.UserData?.PlaybackPositionTicks ??
        episode.offline?.playbackPositionTicks,
      poster: episode.offline?.posterUrl
        ? episode.offline.posterUrl
        : episode.metadata?.Id
          ? jellyfinClient.getItemImageUrl(episode.metadata.Id)
          : undefined,
      onPositionSave: isOfflinePlayback
        ? (ticks) => {
            void offlineStorage.updatePlaybackPosition(
              currentArc.id,
              currentEpisode.id,
              ticks,
            );
          }
        : undefined,
    };
  }

  const activePlayerMedia =
    isVideoReady && episode
      ? lastReadyMediaRef.current
      : isOnline || isWaitingForEpisodeFetch
        ? lastReadyMediaRef.current
        : null;

  return (
    <Layout>
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -16 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        id="episode"
        className="flex w-full flex-col gap-6 relative"
      >
        {/* Ambient arc background glow */}
        <div className="absolute top-0 left-0 right-0 h-96 opacity-15 blur-3xl pointer-events-none overflow-hidden -z-10">
          <img
            src={arcBackground}
            alt=""
            className="w-full h-full object-cover"
          />
        </div>

        <motion.header
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
          className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between pt-3 sm:pt-4 px-4 sm:px-2"
        >
          <div>
            <Breadcrumbs>
              <Breadcrumbs.Item href={`/${currentArc.id}`}>
                {currentArc.title}
              </Breadcrumbs.Item>
              <Breadcrumbs.Item href={`/${currentArc.id}/${currentEpisode.id}`}>
                {currentEpisodeTitle}
              </Breadcrumbs.Item>
            </Breadcrumbs>
          </div>
        </motion.header>

        <section className="flex flex-col relative justify-center items-center">
          <motion.div
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.4, delay: 0.08 }}
            className="border-default-100 bg-default-50 relative z-0 w-full overflow-hidden rounded-xl border shadow-sm"
          >
            {activePlayerMedia ? (
              <VideoPlayer
                src={activePlayerMedia.src}
                playbackInfo={activePlayerMedia.playbackInfo}
                jellyfinItemId={activePlayerMedia.jellyfinItemId}
                subtitles={activePlayerMedia.subtitles}
                title={activePlayerMedia.title}
                subtitle={activePlayerMedia.subtitle}
                autoPlay
                isLoading={!isVideoReady}
                loadingMessage={`Loading ${currentEpisodeTitle}...`}
                initialPlaybackPositionTicks={
                  activePlayerMedia.initialPlaybackPositionTicks
                }
                poster={activePlayerMedia.poster}
                onPositionSave={activePlayerMedia.onPositionSave}
                onNextEpisode={nextTargetTitle ? handleNextEpisode : undefined}
                nextEpisodeTitle={nextTargetTitle}
              />
            ) : !isOnline && !isWaitingForEpisodeFetch ? (
              <div className="relative w-full aspect-video bg-zinc-950 flex flex-col items-center justify-center gap-3 px-6 text-center">
                <BiWifiOff className="size-10 text-warning" />
                <p className="text-white text-base font-semibold">
                  You&apos;re offline
                </p>
                <p className="text-white/60 text-sm max-w-md">
                  This episode hasn&apos;t been downloaded for offline viewing.
                  You can watch any episodes you&apos;ve already saved in
                  Downloads.
                </p>
                <Button
                  size="sm"
                  variant="primary"
                  className="mt-1 cursor-pointer"
                  onPress={() => navigate("/downloads")}
                >
                  <BiCloudDownload className="size-4" /> Go to Downloads
                </Button>
              </div>
            ) : (
              <div className="relative w-full aspect-video bg-zinc-950 flex flex-col items-center justify-center gap-3">
                <Spinner size="lg" color="accent" />
                <p className="text-white/70 text-sm font-medium animate-pulse">
                  Loading {currentEpisodeTitle}...
                </p>
              </div>
            )}
          </motion.div>

          <div className="w-full pt-6 pb-6 flex justify-between items-start flex-row px-4 sm:px-6">
            <div className="flex flex-col gap-2 pb-4">
              <div className="flex flex-row gap-4">
                <div className="flex flex-col gap-2 justify-end w-full">
                  <div className="flex flex-row gap-2 sm:hidden w-full justify-between pb-3">
                    <Button
                      variant="ghost"
                      className="rounded-lg cursor-pointer"
                      onPress={handlePreviousEpisode}
                      isDisabled={currentEpisode.id === 1 && currentArc.id === 1}
                      size="sm"
                    >
                      <BiChevronLeft />{" "}
                      {previousEpisode
                        ? "Previous Episode"
                        : previousArc
                          ? previousArc.title
                          : "Previous"}
                    </Button>
                    <Button
                      variant={
                        currentEpisode.id === currentArc.episodes.length
                          ? "primary"
                          : "secondary"
                      }
                      className="rounded-lg cursor-pointer"
                      size="sm"
                      onPress={handleNextEpisode}
                    >
                      {nextEpisode
                        ? "Next Episode"
                        : nextArc
                          ? nextArc.title
                          : "Next"}{" "}
                      <BiChevronRight />
                    </Button>
                  </div>
                  <p className="text-muted text-sm">
                    {currentEpisode.id} of {currentArc.episodes.length}
                  </p>
                  <span className="flex items-center gap-2">
                    <Chip size="sm" color="accent" className="gap-1">
                      <BiBook />
                      {currentEpisode.coverage?.manga}
                    </Chip>
                    <Chip size="sm" color="accent" className="gap-1">
                      <BiTv />
                      {currentEpisode.coverage?.anime}
                    </Chip>
                  </span>
                  <div className="flex items-center gap-3 flex-wrap">
                    <h3 className="text-2xl sm:text-3xl font-semibold flex items-center gap-2 flex-wrap">
                      {currentEpisodeTitle}
                    </h3>
                    {isWatched ? (
                      <Chip
                        size="sm"
                        color="success"
                        className="cursor-pointer hover:bg-success/20 transition-all duration-200"
                        onClick={() => toggleEpisodePlayed(currentArc.id, currentEpisode.id)}
                        title="Click to mark as unplayed"
                      >
                        <BiCheck /> Watched
                      </Chip>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-xs h-7 px-3 text-muted hover:text-success flex items-center gap-1 cursor-pointer"
                        onPress={() => toggleEpisodePlayed(currentArc.id, currentEpisode.id)}
                      >
                        <BiCheck /> Mark as watched
                      </Button>
                    )}

                    {isOfflinePlayback && (
                      <Chip size="sm" color="success" variant="secondary" className="gap-1 text-xs">
                        <BiCloudDownload className="size-3.5" /> Offline Copy
                      </Chip>
                    )}

                    <EpisodeDownloadButton
                      arc={currentArc}
                      episode={currentEpisode}
                      variant="labeled"
                    />
                  </div>

                  <p className="text-muted text-sm max-w-2xl sm:max-w-none w-full">
                    {currentEpisode.description}
                  </p>
                </div>
              </div>
            </div>
            <div className="flex flex-row gap-2 sm:flex hidden">
              <motion.div whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }}>
                <Button
                  variant="ghost"
                  className="rounded-lg cursor-pointer"
                  onPress={handlePreviousEpisode}
                  isDisabled={currentEpisode.id === 1 && currentArc.id === 1}
                  size="sm"
                >
                  <BiChevronLeft />{" "}
                  {previousEpisode
                    ? "Previous Episode"
                    : previousArc
                      ? previousArc.title
                      : "Previous"}
                </Button>
              </motion.div>
              <motion.div whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }}>
                <Button
                  variant={
                    currentEpisode.id === currentArc.episodes.length
                      ? "primary"
                      : "secondary"
                  }
                  className="rounded-lg cursor-pointer"
                  size="sm"
                  onPress={handleNextEpisode}
                >
                  {nextEpisode
                    ? "Next Episode"
                    : nextArc
                      ? nextArc.title
                      : "Next"}{" "}
                  <BiChevronRight />
                </Button>
              </motion.div>
            </div>
          </div>
          {/* all episodes */}
          <Episodes data={currentArc} />
        </section>
      </motion.div>
    </Layout>
  );
}
