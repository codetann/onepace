import { create } from "zustand";
import { jellyfinClient, type JellyfinItem } from "@/api/jellyfin";
import type { Arc, Episode } from "@/typings";
import {
  offlineStorage,
  getEpisodeDownloadKey,
  type DownloadedEpisodeMeta,
  type OfflineSubtitleMeta,
  type StorageEstimateInfo,
} from "@/utils/offlineStorage";

export type DownloadStatus = "queued" | "downloading" | "saving" | "error";

export interface ActiveDownload {
  key: string;
  arcId: number;
  episodeId: number;
  arcTitle: string;
  episodeTitle: string;
  status: DownloadStatus;
  progress: number;
  receivedBytes: number;
  totalBytes: number;
  error?: string;
}

interface QueuedTask {
  key: string;
  arc: Arc;
  episode: Episode;
}

const MAX_CONCURRENT_DOWNLOADS = 2;

const activeControllers = new Map<string, AbortController>();
const pendingQueue: QueuedTask[] = [];
let runningCount = 0;
let listenersAttached = false;

const matchJellyfinEpisode = (
  episodes: JellyfinItem[],
  targetEpisodeId: number,
  totalEpisodes?: number,
): JellyfinItem | undefined => {
  return (
    episodes.find((item) => item.IndexNumber === targetEpisodeId) ??
    episodes.find((item) => {
      if (!item.Name) return false;
      const m = item.Name.match(/(\d+)\s*$/);
      return m ? parseInt(m[1], 10) === targetEpisodeId : false;
    }) ??
    (totalEpisodes === 1 && episodes.length === 1
      ? episodes[0]
      : episodes[targetEpisodeId - 1])
  );
};

interface DownloadsState {
  downloads: Record<string, DownloadedEpisodeMeta>;
  activeDownloads: Record<string, ActiveDownload>;
  storageEstimate: StorageEstimateInfo | null;
  isInitialized: boolean;
  isOnline: boolean;

  init: () => Promise<void>;
  refreshStorageEstimate: () => Promise<void>;
  downloadEpisode: (arc: Arc, episode: Episode) => Promise<void>;
  downloadArc: (arc: Arc) => Promise<void>;
  cancelDownload: (arcId: number, episodeId: number) => void;
  dismissError: (arcId: number, episodeId: number) => void;
  deleteDownload: (arcId: number, episodeId: number) => Promise<void>;
  deleteArcDownloads: (arcId: number) => Promise<void>;
  clearAllDownloads: () => Promise<void>;
  isDownloaded: (arcId: number, episodeId: number) => boolean;
  getDownload: (arcId: number, episodeId: number) => DownloadedEpisodeMeta | undefined;
  getActiveDownload: (arcId: number, episodeId: number) => ActiveDownload | undefined;
}

export const useDownloadsStore = create<DownloadsState>((set, get) => {
  const pumpQueue = () => {
    while (runningCount < MAX_CONCURRENT_DOWNLOADS && pendingQueue.length > 0) {
      const next = pendingQueue.shift();
      if (!next) break;
      const currentActive = get().activeDownloads[next.key];
      if (!currentActive) continue;
      runningCount += 1;
      void runDownloadTask(next).finally(() => {
        runningCount = Math.max(0, runningCount - 1);
        pumpQueue();
      });
    }
  };

  const runDownloadTask = async (task: QueuedTask) => {
    const { key, arc, episode } = task;
    const controller = new AbortController();
    activeControllers.set(key, controller);

    const episodeTitle =
      episode.altTitle || `${arc.title} Episode ${episode.id}`;

    const patchActive = (partial: Partial<ActiveDownload>) => {
      set((state) => {
        const prev = state.activeDownloads[key];
        if (!prev) return state;
        return {
          activeDownloads: {
            ...state.activeDownloads,
            [key]: { ...prev, ...partial },
          },
        };
      });
    };

    try {
      patchActive({ status: "downloading", error: undefined });

      // 1. Resolve Jellyfin item ID and metadata
      let meta = episode.metadata;
      let itemId = meta?.Id;

      if (!itemId && arc.showId) {
        const seasonEps = await jellyfinClient.getEpisodesForSeason(arc.showId);
        meta = matchJellyfinEpisode(
          seasonEps,
          episode.id,
          arc.episodes.length,
        );
        itemId = meta?.Id;
      }

      if (controller.signal.aborted) return;

      if (!itemId) {
        throw new Error("Could not locate episode on Jellyfin server.");
      }

      // 2. Get playback info & direct stream URL
      const videoInfo = await jellyfinClient.getEpisodeStreamUrl(itemId);
      if (controller.signal.aborted) return;

      const mediaSourceId = videoInfo.info.MediaSources?.[0]?.Id;
      let downloadUrl = videoInfo.url;
      // Avoid downloading HLS .m3u8 manifest text as a video blob; prefer direct stream
      if (/\.m3u8(\?|$)/i.test(downloadUrl)) {
        downloadUrl = jellyfinClient.getDirectStreamUrl(itemId, mediaSourceId);
      }

      // 3. Stream video bytes with real-time progress
      const response = await fetch(downloadUrl, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(
          `Download failed (${response.status} ${response.statusText})`,
        );
      }

      const contentLengthHeader = response.headers.get("Content-Length");
      const totalBytes = contentLengthHeader
        ? parseInt(contentLengthHeader, 10)
        : 0;
      const mimeType =
        response.headers.get("Content-Type")?.split(";")[0]?.trim() ||
        "video/mp4";

      let videoBlob: Blob;
      if (response.body) {
        const reader = response.body.getReader();
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let receivedBytes = 0;
        let lastUiUpdate = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value as Uint8Array<ArrayBuffer>);
            receivedBytes += value.byteLength;

            const now = Date.now();
            if (now - lastUiUpdate >= 150) {
              lastUiUpdate = now;
              const progress =
                totalBytes > 0
                  ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100))
                  : 0;
              patchActive({
                receivedBytes,
                totalBytes,
                progress,
              });
            }
          }
        }

        if (controller.signal.aborted) return;
        videoBlob = new Blob(chunks, { type: mimeType });
        patchActive({
          receivedBytes: videoBlob.size,
          totalBytes: totalBytes || videoBlob.size,
          progress: 99,
          status: "saving",
        });
      } else {
        videoBlob = await response.blob();
        if (controller.signal.aborted) return;
        patchActive({
          receivedBytes: videoBlob.size,
          totalBytes: videoBlob.size,
          progress: 99,
          status: "saving",
        });
      }

      // 4. Download subtitles (best-effort)
      const extractedSubs = jellyfinClient.extractSubtitles(
        videoInfo.info,
        itemId,
      );
      const savedSubMetas: OfflineSubtitleMeta[] = [];
      const savedSubBlobs: Array<{ index: number; blob: Blob }> = [];

      await Promise.allSettled(
        extractedSubs.map(async (sub) => {
          try {
            const subRes = await fetch(sub.src, { signal: controller.signal });
            if (!subRes.ok) return;
            const text = await subRes.text();
            if (!text.trim()) return;
            const blob = new Blob([text], { type: "text/vtt;charset=utf-8" });
            savedSubBlobs.push({ index: sub.index, blob });
            savedSubMetas.push({
              id: sub.id,
              index: sub.index,
              label: sub.label,
              language: sub.language,
              isDefault: sub.isDefault,
              isForced: sub.isForced,
            });
          } catch {
            /* non-fatal: continue without this subtitle track */
          }
        }),
      );

      if (controller.signal.aborted) return;

      // 5. Download thumbnail (best-effort)
      let thumbnailBlob: Blob | null = null;
      try {
        thumbnailBlob = await jellyfinClient.getItemImage(itemId, "Primary", {
          maxWidth: 640,
          quality: 80,
        });
      } catch {
        thumbnailBlob = null;
      }

      if (controller.signal.aborted) return;

      // 6. Request persistent storage (best-effort) & save to IndexedDB
      void offlineStorage.requestPersistence();

      const totalSavedBytes =
        videoBlob.size +
        (thumbnailBlob?.size ?? 0) +
        savedSubBlobs.reduce((sum, s) => sum + s.blob.size, 0);

      const downloadedMeta: DownloadedEpisodeMeta = {
        key,
        arcId: arc.id,
        episodeId: episode.id,
        arcTitle: arc.title,
        episodeTitle,
        description: episode.description,
        jellyfinItemId: itemId,
        mediaSourceId,
        mimeType,
        sizeBytes: totalSavedBytes,
        runtimeTicks: meta?.RunTimeTicks,
        length: episode.length,
        downloadedAt: Date.now(),
        subtitles: savedSubMetas,
        hasThumbnail: Boolean(thumbnailBlob),
      };

      await offlineStorage.saveEpisode({
        meta: downloadedMeta,
        videoBlob,
        thumbnailBlob,
        subtitleBlobs: savedSubBlobs,
      });

      set((state) => {
        const nextActive = { ...state.activeDownloads };
        delete nextActive[key];
        return {
          downloads: {
            ...state.downloads,
            [key]: downloadedMeta,
          },
          activeDownloads: nextActive,
        };
      });

      void get().refreshStorageEstimate();
    } catch (err: unknown) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return;
      }
      const message =
        err instanceof Error ? err.message : "Failed to download episode.";
      patchActive({
        status: "error",
        error: message,
      });
    } finally {
      activeControllers.delete(key);
    }
  };

  return {
    downloads: {},
    activeDownloads: {},
    storageEstimate: null,
    isInitialized: false,
    isOnline: typeof navigator !== "undefined" ? navigator.onLine : true,

    init: async () => {
      if (!listenersAttached && typeof window !== "undefined") {
        listenersAttached = true;
        window.addEventListener("online", () => set({ isOnline: true }));
        window.addEventListener("offline", () => set({ isOnline: false }));
      }

      if (get().isInitialized) return;

      try {
        const all = await offlineStorage.getAllMetadata();
        const map: Record<string, DownloadedEpisodeMeta> = {};
        for (const item of all) {
          map[item.key] = item;
        }
        set({ downloads: map, isInitialized: true });
        void get().refreshStorageEstimate();
      } catch (err) {
        console.warn("Could not initialize offline downloads:", err);
        set({ isInitialized: true });
      }
    },

    refreshStorageEstimate: async () => {
      const estimate = await offlineStorage.getStorageEstimate();
      set({ storageEstimate: estimate });
    },

    downloadEpisode: async (arc, episode) => {
      if (!get().isInitialized) {
        await get().init();
      }

      const key = getEpisodeDownloadKey(arc.id, episode.id);
      if (get().downloads[key]) return;

      const existingActive = get().activeDownloads[key];
      if (
        existingActive &&
        (existingActive.status === "queued" ||
          existingActive.status === "downloading" ||
          existingActive.status === "saving")
      ) {
        return;
      }

      const episodeTitle =
        episode.altTitle || `${arc.title} Episode ${episode.id}`;

      set((state) => ({
        activeDownloads: {
          ...state.activeDownloads,
          [key]: {
            key,
            arcId: arc.id,
            episodeId: episode.id,
            arcTitle: arc.title,
            episodeTitle,
            status: "queued",
            progress: 0,
            receivedBytes: 0,
            totalBytes: 0,
          },
        },
      }));

      pendingQueue.push({ key, arc, episode });
      pumpQueue();
    },

    downloadArc: async (arc) => {
      if (!get().isInitialized) {
        await get().init();
      }
      for (const ep of arc.episodes) {
        const key = getEpisodeDownloadKey(arc.id, ep.id);
        if (!get().downloads[key] && !get().activeDownloads[key]) {
          await get().downloadEpisode(arc, ep);
        }
      }
    },

    cancelDownload: (arcId, episodeId) => {
      const key = getEpisodeDownloadKey(arcId, episodeId);
      const controller = activeControllers.get(key);
      if (controller) {
        controller.abort();
        activeControllers.delete(key);
      }
      const qIdx = pendingQueue.findIndex((t) => t.key === key);
      if (qIdx !== -1) {
        pendingQueue.splice(qIdx, 1);
      }
      set((state) => {
        const next = { ...state.activeDownloads };
        delete next[key];
        return { activeDownloads: next };
      });
    },

    dismissError: (arcId, episodeId) => {
      const key = getEpisodeDownloadKey(arcId, episodeId);
      set((state) => {
        const next = { ...state.activeDownloads };
        delete next[key];
        return { activeDownloads: next };
      });
    },

    deleteDownload: async (arcId, episodeId) => {
      const key = getEpisodeDownloadKey(arcId, episodeId);
      await offlineStorage.deleteEpisode(arcId, episodeId);
      set((state) => {
        const next = { ...state.downloads };
        delete next[key];
        return { downloads: next };
      });
      void get().refreshStorageEstimate();
    },

    deleteArcDownloads: async (arcId) => {
      const toDelete = Object.values(get().downloads).filter(
        (d) => d.arcId === arcId,
      );
      await Promise.all(
        toDelete.map((d) => offlineStorage.deleteEpisode(d.arcId, d.episodeId)),
      );
      set((state) => {
        const next = { ...state.downloads };
        for (const d of toDelete) {
          delete next[d.key];
        }
        return { downloads: next };
      });
      void get().refreshStorageEstimate();
    },

    clearAllDownloads: async () => {
      // Cancel all active downloads too
      for (const controller of activeControllers.values()) {
        controller.abort();
      }
      activeControllers.clear();
      pendingQueue.length = 0;

      await offlineStorage.clearAll();
      set({ downloads: {}, activeDownloads: {} });
      void get().refreshStorageEstimate();
    },

    isDownloaded: (arcId, episodeId) =>
      Boolean(get().downloads[getEpisodeDownloadKey(arcId, episodeId)]),

    getDownload: (arcId, episodeId) =>
      get().downloads[getEpisodeDownloadKey(arcId, episodeId)],

    getActiveDownload: (arcId, episodeId) =>
      get().activeDownloads[getEpisodeDownloadKey(arcId, episodeId)],
  };
});
