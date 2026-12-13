import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { Button, Chip, Input } from "@heroui/react";
import { motion } from "framer-motion";
import {
  BiCheck,
  BiCloudDownload,
  BiErrorCircle,
  BiHdd,
  BiLoaderAlt,
  BiPlay,
  BiRefresh,
  BiSearch,
  BiTrash,
  BiWifiOff,
  BiX,
} from "react-icons/bi";
import { MdSubtitles } from "react-icons/md";
import { FiClock } from "react-icons/fi";
import { Layout } from "@/components";
import { useDataContext } from "@/context";
import { useDownloadsStore, type ActiveDownload } from "@/hooks/useDownloads";
import {
  formatBytes,
  offlineStorage,
  type DownloadedEpisodeMeta,
} from "@/utils/offlineStorage";
import { DATA } from "@/data/data";
import { getArcBackground } from "@/utils";

type FilterMode = "all" | "unwatched" | "watched";
type SortMode = "arc" | "recent" | "size";

function ticksToMinutes(ticks?: number): string | undefined {
  if (!ticks || ticks <= 0) return undefined;
  return `${Math.round(ticks / 10_000_000 / 60)}m`;
}

function OfflineEpisodeThumb({
  item,
  fallbackSrc,
}: {
  item: DownloadedEpisodeMeta;
  fallbackSrc?: string;
}) {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!item.hasThumbnail) return;
    let active = true;
    let objectUrl: string | null = null;

    void offlineStorage
      .loadThumbnailBlob(item.arcId, item.episodeId)
      .then((blob) => {
        if (!active || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setThumbUrl(objectUrl);
      })
      .catch(() => {});

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [item.arcId, item.episodeId, item.hasThumbnail]);

  const src = thumbUrl || fallbackSrc;

  return (
    <div className="relative w-full sm:w-44 aspect-video rounded-xl overflow-hidden bg-zinc-900 shrink-0 ring-1 ring-white/10">
      {src ? (
        <img
          src={src}
          alt={item.episodeTitle}
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center text-white/30">
          <BiPlay className="size-8" />
        </div>
      )}
      <div className="absolute inset-0 bg-black/20 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
        <span className="rounded-full p-2 bg-black/70 text-white shadow-lg">
          <BiPlay className="size-5" />
        </span>
      </div>
    </div>
  );
}

export default function DownloadsPage() {
  const navigate = useNavigate();
  const { isEpisodePlayed } = useDataContext();

  const downloads = useDownloadsStore((s) => s.downloads);
  const activeDownloads = useDownloadsStore((s) => s.activeDownloads);
  const storageEstimate = useDownloadsStore((s) => s.storageEstimate);
  const isOnline = useDownloadsStore((s) => s.isOnline);
  const cancelDownload = useDownloadsStore((s) => s.cancelDownload);
  const dismissError = useDownloadsStore((s) => s.dismissError);
  const downloadEpisode = useDownloadsStore((s) => s.downloadEpisode);
  const deleteDownload = useDownloadsStore((s) => s.deleteDownload);
  const deleteArcDownloads = useDownloadsStore((s) => s.deleteArcDownloads);
  const clearAllDownloads = useDownloadsStore((s) => s.clearAllDownloads);
  const refreshStorageEstimate = useDownloadsStore(
    (s) => s.refreshStorageEstimate,
  );

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterMode>("all");
  const [sort, setSort] = useState<SortMode>("arc");
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  useEffect(() => {
    void refreshStorageEstimate();
  }, [refreshStorageEstimate]);

  const downloadedList = useMemo(
    () => Object.values(downloads),
    [downloads],
  );
  const activeList = useMemo(
    () => Object.values(activeDownloads),
    [activeDownloads],
  );

  const totalDownloadedBytes = useMemo(
    () => downloadedList.reduce((acc, item) => acc + (item.sizeBytes || 0), 0),
    [downloadedList],
  );

  const watchedDownloads = useMemo(
    () =>
      downloadedList.filter((item) =>
        isEpisodePlayed(item.arcId, item.episodeId),
      ),
    [downloadedList, isEpisodePlayed],
  );

  const watchedBytes = useMemo(
    () => watchedDownloads.reduce((acc, item) => acc + (item.sizeBytes || 0), 0),
    [watchedDownloads],
  );

  const filteredAndSorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = downloadedList.filter((item) => {
      if (q) {
        const matches =
          item.episodeTitle.toLowerCase().includes(q) ||
          item.arcTitle.toLowerCase().includes(q);
        if (!matches) return false;
      }
      if (filter === "watched") {
        return isEpisodePlayed(item.arcId, item.episodeId);
      }
      if (filter === "unwatched") {
        return !isEpisodePlayed(item.arcId, item.episodeId);
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sort === "recent") return b.downloadedAt - a.downloadedAt;
      if (sort === "size") return b.sizeBytes - a.sizeBytes;
      if (a.arcId !== b.arcId) return a.arcId - b.arcId;
      return a.episodeId - b.episodeId;
    });
  }, [downloadedList, search, filter, sort, isEpisodePlayed]);

  const groupedByArc = useMemo(() => {
    const groups = new Map<
      number,
      { arcId: number; arcTitle: string; totalBytes: number; items: DownloadedEpisodeMeta[] }
    >();
    for (const item of filteredAndSorted) {
      let g = groups.get(item.arcId);
      if (!g) {
        g = {
          arcId: item.arcId,
          arcTitle: item.arcTitle,
          totalBytes: 0,
          items: [],
        };
        groups.set(item.arcId, g);
      }
      g.items.push(item);
      g.totalBytes += item.sizeBytes;
    }
    return Array.from(groups.values());
  }, [filteredAndSorted]);

  const quotaPercent = useMemo(() => {
    if (!storageEstimate?.quota || storageEstimate.quota <= 0) return 0;
    return Math.min(
      100,
      Math.round((storageEstimate.usage / storageEstimate.quota) * 100),
    );
  }, [storageEstimate]);

  const handleRetryActive = (active: ActiveDownload) => {
    const arcObj = DATA.arcs.find((a) => a.id === active.arcId);
    const epObj = arcObj?.episodes.find((e) => e.id === active.episodeId);
    if (arcObj && epObj) {
      void downloadEpisode(arcObj, epObj);
    }
  };

  const handleRemoveWatched = async () => {
    await Promise.all(
      watchedDownloads.map((item) => deleteDownload(item.arcId, item.episodeId)),
    );
  };

  const handleClearAll = async () => {
    setIsClearing(true);
    try {
      await clearAllDownloads();
      setConfirmClearAll(false);
    } finally {
      setIsClearing(false);
    }
  };

  const renderEpisodeRow = (item: DownloadedEpisodeMeta) => {
    const watched = isEpisodePlayed(item.arcId, item.episodeId);
    const arcObj = DATA.arcs.find((a) => a.id === item.arcId);
    const fallbackThumb = arcObj ? getArcBackground(arcObj) : undefined;
    const duration = ticksToMinutes(item.runtimeTicks) || item.length;
    const savedDate = new Date(item.downloadedAt).toLocaleDateString(
      undefined,
      { month: "short", day: "numeric" },
    );

    return (
      <div
        key={item.key}
        className="group flex flex-col sm:flex-row items-start sm:items-center gap-3.5 p-3 rounded-2xl border border-default-200/70 dark:border-white/10 bg-default-50/40 dark:bg-white/[0.02] hover:bg-default-100/70 dark:hover:bg-white/[0.05] transition-colors"
      >
        <button
          type="button"
          onClick={() => navigate(`/${item.arcId}/${item.episodeId}`)}
          className="w-full sm:w-auto cursor-pointer text-left shrink-0 focus-visible:outline-2 focus-visible:outline-accent rounded-xl"
          aria-label={`Play ${item.episodeTitle} offline`}
        >
          <OfflineEpisodeThumb item={item} fallbackSrc={fallbackThumb} />
        </button>

        <div className="flex-1 min-w-0 flex flex-col gap-1.5 w-full">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => navigate(`/${item.arcId}/${item.episodeId}`)}
              className={`text-sm sm:text-base font-semibold text-left hover:text-accent transition-colors cursor-pointer truncate ${
                watched ? "line-through opacity-75" : "text-foreground"
              }`}
            >
              {item.episodeTitle}
            </button>

            {watched && (
              <Chip size="sm" color="success" className="text-[11px] h-5">
                <BiCheck className="size-3.5" /> Watched
              </Chip>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap text-xs text-muted">
            <span className="font-medium text-foreground/80">
              {item.arcTitle}
            </span>
            <span aria-hidden="true">•</span>
            <span className="tabular-nums font-medium">
              {formatBytes(item.sizeBytes)}
            </span>
            {duration && (
              <>
                <span aria-hidden="true">•</span>
                <span className="inline-flex items-center gap-1">
                  <FiClock className="size-3" /> {duration}
                </span>
              </>
            )}
            {item.subtitles.length > 0 && (
              <>
                <span aria-hidden="true">•</span>
                <span className="inline-flex items-center gap-1">
                  <MdSubtitles className="size-3.5" /> {item.subtitles.length}{" "}
                  {item.subtitles.length === 1 ? "sub" : "subs"}
                </span>
              </>
            )}
            <span aria-hidden="true">•</span>
            <span>Saved {savedDate}</span>
          </div>

          {item.description && (
            <p className="text-xs text-muted line-clamp-2 max-w-3xl">
              {item.description}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
          <Button
            size="sm"
            variant="primary"
            className="rounded-lg cursor-pointer text-xs h-8 px-3 flex items-center gap-1"
            onPress={() => navigate(`/${item.arcId}/${item.episodeId}`)}
            aria-label={`Play ${item.episodeTitle}`}
          >
            <BiPlay className="size-4" /> Play
          </Button>
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            className="rounded-lg cursor-pointer text-muted hover:text-danger hover:bg-danger/10 size-8"
            onPress={() => void deleteDownload(item.arcId, item.episodeId)}
            aria-label={`Delete offline copy of ${item.episodeTitle}`}
          >
            <BiTrash className="size-4" />
          </Button>
        </div>
      </div>
    );
  };

  return (
    <Layout>
      <motion.main
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25 }}
        className="max-w-5xl mx-auto w-full px-3 sm:px-5 py-4 flex flex-col gap-6"
      >
        {/* Header */}
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight flex items-center gap-2">
                <BiCloudDownload className="size-7 text-accent" />
                Offline Downloads
              </h1>
              {!isOnline && (
                <Chip size="sm" color="warning" className="gap-1 text-xs">
                  <BiWifiOff className="size-3.5" /> Offline Mode
                </Chip>
              )}
            </div>
            <p className="text-xs sm:text-sm text-muted">
              Watch downloaded episodes without an internet connection and
              manage local storage.
            </p>
          </div>
        </header>

        {/* Storage Summary Card */}
        <section
          aria-labelledby="storage-heading"
          className="rounded-2xl border border-default-200/80 dark:border-white/10 bg-default-50/50 dark:bg-white/[0.03] p-4 sm:p-5 flex flex-col gap-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
                <BiHdd className="size-5" />
              </div>
              <div className="flex flex-col">
                <h2
                  id="storage-heading"
                  className="text-sm font-semibold text-foreground"
                >
                  {formatBytes(totalDownloadedBytes)} used by{" "}
                  {downloadedList.length}{" "}
                  {downloadedList.length === 1 ? "episode" : "episodes"}
                </h2>
                <p className="text-xs text-muted">
                  {storageEstimate?.supported && storageEstimate.quota > 0
                    ? `Browser storage: ${formatBytes(storageEstimate.usage)} of ${formatBytes(storageEstimate.quota)} (${quotaPercent}%)`
                    : "Stored locally in your browser for offline playback"}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {watchedDownloads.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  className="rounded-lg cursor-pointer text-xs flex items-center gap-1.5"
                  onPress={() => void handleRemoveWatched()}
                >
                  <BiCheck className="size-4 text-success" />
                  Remove Watched ({watchedDownloads.length} ·{" "}
                  {formatBytes(watchedBytes)})
                </Button>
              )}

              {(downloadedList.length > 0 || activeList.length > 0) &&
                !confirmClearAll && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="rounded-lg cursor-pointer text-xs text-danger hover:bg-danger/10 flex items-center gap-1"
                    onPress={() => setConfirmClearAll(true)}
                  >
                    <BiTrash className="size-3.5" /> Clear All
                  </Button>
                )}

              {confirmClearAll && (
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    className="rounded-lg cursor-pointer text-xs bg-danger text-white"
                    isDisabled={isClearing}
                    onPress={() => void handleClearAll()}
                  >
                    {isClearing ? "Clearing..." : "Yes, Delete All"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="rounded-lg cursor-pointer text-xs"
                    onPress={() => setConfirmClearAll(false)}
                  >
                    Cancel
                  </Button>
                </div>
              )}
            </div>
          </div>

          {storageEstimate?.supported && storageEstimate.quota > 0 && (
            <div className="w-full h-2 rounded-full bg-default-200/70 dark:bg-white/10 overflow-hidden">
              <div
                role="progressbar"
                aria-label="Browser storage usage"
                aria-valuenow={quotaPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                className={`h-full rounded-full transition-all duration-300 ${
                  quotaPercent > 85 ? "bg-danger" : "bg-accent"
                }`}
                style={{ width: `${Math.max(quotaPercent, totalDownloadedBytes > 0 ? 2 : 0)}%` }}
              />
            </div>
          )}
        </section>

        {/* Active Downloads Section */}
        {activeList.length > 0 && (
          <section
            aria-labelledby="active-downloads-heading"
            className="flex flex-col gap-3"
          >
            <h2
              id="active-downloads-heading"
              className="text-sm font-semibold text-foreground flex items-center gap-2"
            >
              <BiLoaderAlt className="size-4 text-accent animate-spin" />
              Active Downloads ({activeList.length})
            </h2>

            <div className="flex flex-col gap-2">
              {activeList.map((active) => {
                const isError = active.status === "error";
                const statusLabel =
                  active.status === "queued"
                    ? "Queued..."
                    : active.status === "saving"
                      ? "Saving to offline storage..."
                      : isError
                        ? active.error || "Download failed"
                        : active.totalBytes > 0
                          ? `${active.progress}% · ${formatBytes(active.receivedBytes)} / ${formatBytes(active.totalBytes)}`
                          : `Downloading · ${formatBytes(active.receivedBytes)}`;

                return (
                  <div
                    key={active.key}
                    className={`p-3.5 rounded-xl border flex flex-col gap-2 ${
                      isError
                        ? "border-danger/30 bg-danger/5"
                        : "border-default-200/70 dark:border-white/10 bg-default-50/40 dark:bg-white/[0.02]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex flex-col">
                        <span className="text-sm font-semibold truncate">
                          {active.episodeTitle}
                        </span>
                        <span
                          className={`text-xs ${
                            isError ? "text-danger" : "text-muted"
                          }`}
                          role={isError ? "alert" : undefined}
                        >
                          {active.arcTitle} · {statusLabel}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {isError ? (
                          <>
                            <Button
                              size="sm"
                              variant="secondary"
                              className="h-7 px-2.5 text-xs rounded-lg cursor-pointer flex items-center gap-1"
                              onPress={() => handleRetryActive(active)}
                              aria-label={`Retry downloading ${active.episodeTitle}`}
                            >
                              <BiRefresh className="size-4" /> Retry
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              isIconOnly
                              className="size-7 rounded-lg cursor-pointer text-muted"
                              onPress={() =>
                                dismissError(active.arcId, active.episodeId)
                              }
                              aria-label={`Dismiss error for ${active.episodeTitle}`}
                            >
                              <BiX className="size-4" />
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2.5 text-xs text-danger hover:bg-danger/10 rounded-lg cursor-pointer flex items-center gap-1"
                            onPress={() =>
                              cancelDownload(active.arcId, active.episodeId)
                            }
                            aria-label={`Cancel download of ${active.episodeTitle}`}
                          >
                            <BiX className="size-4" /> Cancel
                          </Button>
                        )}
                      </div>
                    </div>

                    {!isError && (
                      <div className="w-full h-1.5 rounded-full bg-default-200/70 dark:bg-white/10 overflow-hidden">
                        <div
                          role="progressbar"
                          aria-label={`Download progress for ${active.episodeTitle}`}
                          aria-valuenow={active.progress}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          className={`h-full rounded-full transition-all duration-200 ${
                            active.status === "queued"
                              ? "bg-muted/50 w-1/4 animate-pulse"
                              : "bg-accent"
                          }`}
                          style={
                            active.status === "queued"
                              ? undefined
                              : { width: `${Math.max(active.progress, 3)}%` }
                          }
                        />
                      </div>
                    )}

                    {isError && (
                      <div className="flex items-center gap-1.5 text-xs text-danger">
                        <BiErrorCircle className="size-3.5 shrink-0" />
                        <span>
                          Check your connection or Jellyfin server and try
                          again.
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Downloaded Episodes Section */}
        <section
          aria-labelledby="saved-episodes-heading"
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2
              id="saved-episodes-heading"
              className="text-base font-semibold text-foreground"
            >
              Saved Episodes ({downloadedList.length})
            </h2>

            {downloadedList.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative flex-1 sm:flex-initial min-w-[180px]">
                  <label htmlFor="downloads-search" className="sr-only">
                    Search downloaded episodes
                  </label>
                  <BiSearch className="size-4 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    id="downloads-search"
                    type="search"
                    variant="secondary"
                    placeholder="Filter episodes..."
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full pl-8 h-8 text-xs"
                  />
                </div>

                <div
                  className="flex items-center rounded-lg border border-default-200/80 dark:border-white/10 p-0.5 bg-default-50/50"
                  role="group"
                  aria-label="Filter by watched status"
                >
                  {(["all", "unwatched", "watched"] as FilterMode[]).map(
                    (mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setFilter(mode)}
                        aria-pressed={filter === mode}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium capitalize cursor-pointer transition-colors ${
                          filter === mode
                            ? "bg-accent text-accent-foreground"
                            : "text-muted hover:text-foreground"
                        }`}
                      >
                        {mode}
                      </button>
                    ),
                  )}
                </div>

                <select
                  aria-label="Sort downloaded episodes"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as SortMode)}
                  className="h-8 rounded-lg border border-default-200 dark:border-white/10 bg-default-100 dark:bg-default-50 px-2.5 text-xs text-foreground cursor-pointer"
                >
                  <option value="arc">Arc Order</option>
                  <option value="recent">Recently Downloaded</option>
                  <option value="size">Largest First</option>
                </select>
              </div>
            )}
          </div>

          {downloadedList.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-default-200 dark:border-white/15 py-14 px-6 flex flex-col items-center justify-center text-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-accent/10 text-accent flex items-center justify-center">
                <BiCloudDownload className="size-6" />
              </div>
              <h3 className="text-base font-semibold text-foreground">
                No downloaded episodes yet
              </h3>
              <p className="text-xs sm:text-sm text-muted max-w-md">
                Open any arc or episode and click the download button to save
                episodes locally with their subtitles for offline viewing.
              </p>
              <Button
                size="sm"
                variant="primary"
                className="mt-1 rounded-lg cursor-pointer"
                onPress={() => navigate("/1")}
              >
                Browse Arcs
              </Button>
            </div>
          ) : filteredAndSorted.length === 0 ? (
            <div className="rounded-2xl border border-default-200/70 dark:border-white/10 py-10 px-6 text-center text-sm text-muted">
              No downloaded episodes match your current filter.
            </div>
          ) : sort === "arc" ? (
            <div className="flex flex-col gap-5">
              {groupedByArc.map((group) => (
                <div key={group.arcId} className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => navigate(`/${group.arcId}`)}
                        className="text-sm font-semibold text-foreground hover:text-accent hover:underline cursor-pointer truncate"
                      >
                        {group.arcTitle}
                      </button>
                      <span className="text-xs text-muted shrink-0">
                        ({group.items.length}{" "}
                        {group.items.length === 1 ? "episode" : "episodes"} ·{" "}
                        {formatBytes(group.totalBytes)})
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-xs h-7 px-2 text-muted hover:text-danger hover:bg-danger/10 rounded-lg cursor-pointer flex items-center gap-1 shrink-0"
                      onPress={() => void deleteArcDownloads(group.arcId)}
                      aria-label={`Remove all downloaded episodes from ${group.arcTitle}`}
                    >
                      <BiTrash className="size-3.5" /> Remove Arc
                    </Button>
                  </div>

                  <div className="flex flex-col gap-2">
                    {group.items.map(renderEpisodeRow)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {filteredAndSorted.map(renderEpisodeRow)}
            </div>
          )}
        </section>
      </motion.main>
    </Layout>
  );
}
