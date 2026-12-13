import type { SubtitleTrackInfo } from "@/api/jellyfin/types";

const DB_NAME = "onepace-offline-db";
const DB_VERSION = 1;
const META_STORE = "metadata";
const MEDIA_STORE = "media";

export interface OfflineSubtitleMeta {
  id: string | number;
  index: number;
  label: string;
  language?: string;
  isDefault?: boolean;
  isForced?: boolean;
}

export interface DownloadedEpisodeMeta {
  /** Composite key: `${arcId}-${episodeId}` */
  key: string;
  arcId: number;
  episodeId: number;
  arcTitle: string;
  episodeTitle: string;
  description?: string;
  jellyfinItemId: string;
  mediaSourceId?: string;
  mimeType: string;
  sizeBytes: number;
  runtimeTicks?: number;
  length?: string;
  downloadedAt: number;
  subtitles: OfflineSubtitleMeta[];
  hasThumbnail: boolean;
  playbackPositionTicks?: number;
}

export interface OfflineMediaBundle {
  meta: DownloadedEpisodeMeta;
  videoUrl: string;
  posterUrl?: string;
  subtitles: SubtitleTrackInfo[];
  /** Call when unmounting / switching episodes to free object URLs */
  revoke: () => void;
}

export interface StorageEstimateInfo {
  usage: number;
  quota: number;
  supported: boolean;
}

interface MediaRecord {
  key: string;
  blob: Blob;
}

export const getEpisodeDownloadKey = (
  arcId: number,
  episodeId: number,
): string => `${arcId}-${episodeId}`;

const videoMediaKey = (episodeKey: string) => `video:${episodeKey}`;
const thumbMediaKey = (episodeKey: string) => `thumb:${episodeKey}`;
const subMediaKey = (episodeKey: string, index: number) =>
  `sub:${episodeKey}:${index}`;

let dbPromise: Promise<IDBDatabase> | null = null;

const openDb = (): Promise<IDBDatabase> => {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(
      new Error("Offline storage (IndexedDB) is not supported in this browser."),
    );
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(MEDIA_STORE)) {
        db.createObjectStore(MEDIA_STORE, { keyPath: "key" });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error("Failed to open offline database."));
    };
  });

  return dbPromise;
};

const txComplete = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted."));
  });

const reqPromise = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request error."));
  });

export const offlineStorage = {
  isSupported(): boolean {
    return typeof indexedDB !== "undefined";
  },

  async requestPersistence(): Promise<boolean> {
    try {
      if (navigator?.storage?.persist) {
        return await navigator.storage.persist();
      }
    } catch {
      /* ignore */
    }
    return false;
  },

  async getStorageEstimate(): Promise<StorageEstimateInfo> {
    try {
      if (navigator?.storage?.estimate) {
        const est = await navigator.storage.estimate();
        return {
          usage: est.usage ?? 0,
          quota: est.quota ?? 0,
          supported: true,
        };
      }
    } catch {
      /* ignore */
    }
    return { usage: 0, quota: 0, supported: false };
  },

  async getAllMetadata(): Promise<DownloadedEpisodeMeta[]> {
    if (!this.isSupported()) return [];
    const db = await openDb();
    const tx = db.transaction(META_STORE, "readonly");
    const store = tx.objectStore(META_STORE);
    const items = await reqPromise(store.getAll());
    return (items as DownloadedEpisodeMeta[]) ?? [];
  },

  async getMetadata(
    arcId: number,
    episodeId: number,
  ): Promise<DownloadedEpisodeMeta | null> {
    if (!this.isSupported()) return null;
    const db = await openDb();
    const tx = db.transaction(META_STORE, "readonly");
    const store = tx.objectStore(META_STORE);
    const result = await reqPromise(
      store.get(getEpisodeDownloadKey(arcId, episodeId)),
    );
    return (result as DownloadedEpisodeMeta | undefined) ?? null;
  },

  async saveEpisode(params: {
    meta: DownloadedEpisodeMeta;
    videoBlob: Blob;
    thumbnailBlob?: Blob | null;
    subtitleBlobs?: Array<{ index: number; blob: Blob }>;
  }): Promise<void> {
    const db = await openDb();
    const { meta, videoBlob, thumbnailBlob, subtitleBlobs = [] } = params;

    const tx = db.transaction([MEDIA_STORE, META_STORE], "readwrite");
    const mediaStore = tx.objectStore(MEDIA_STORE);
    const metaStore = tx.objectStore(META_STORE);

    mediaStore.put({
      key: videoMediaKey(meta.key),
      blob: videoBlob,
    } satisfies MediaRecord);

    if (thumbnailBlob) {
      mediaStore.put({
        key: thumbMediaKey(meta.key),
        blob: thumbnailBlob,
      } satisfies MediaRecord);
    }

    for (const sub of subtitleBlobs) {
      mediaStore.put({
        key: subMediaKey(meta.key, sub.index),
        blob: sub.blob,
      } satisfies MediaRecord);
    }

    metaStore.put(meta);
    await txComplete(tx);
  },

  async updatePlaybackPosition(
    arcId: number,
    episodeId: number,
    positionTicks: number,
  ): Promise<void> {
    if (!this.isSupported()) return;
    const db = await openDb();
    const key = getEpisodeDownloadKey(arcId, episodeId);
    const tx = db.transaction(META_STORE, "readwrite");
    const store = tx.objectStore(META_STORE);
    const existing = (await reqPromise(store.get(key))) as
      | DownloadedEpisodeMeta
      | undefined;
    if (existing) {
      store.put({
        ...existing,
        playbackPositionTicks: positionTicks,
      });
    }
    await txComplete(tx);
  },

  async loadEpisodeMedia(
    arcId: number,
    episodeId: number,
  ): Promise<OfflineMediaBundle | null> {
    if (!this.isSupported()) return null;
    const db = await openDb();
    const key = getEpisodeDownloadKey(arcId, episodeId);

    const tx = db.transaction([META_STORE, MEDIA_STORE], "readonly");
    const metaStore = tx.objectStore(META_STORE);
    const mediaStore = tx.objectStore(MEDIA_STORE);

    const meta = (await reqPromise(metaStore.get(key))) as
      | DownloadedEpisodeMeta
      | undefined;
    if (!meta) return null;

    const videoRec = (await reqPromise(
      mediaStore.get(videoMediaKey(key)),
    )) as MediaRecord | undefined;
    if (!videoRec?.blob) return null;

    const urlsToRevoke: string[] = [];
    const videoUrl = URL.createObjectURL(videoRec.blob);
    urlsToRevoke.push(videoUrl);

    let posterUrl: string | undefined;
    if (meta.hasThumbnail) {
      const thumbRec = (await reqPromise(
        mediaStore.get(thumbMediaKey(key)),
      )) as MediaRecord | undefined;
      if (thumbRec?.blob) {
        posterUrl = URL.createObjectURL(thumbRec.blob);
        urlsToRevoke.push(posterUrl);
      }
    }

    const subtitles: SubtitleTrackInfo[] = [];
    for (const subMeta of meta.subtitles) {
      const subRec = (await reqPromise(
        mediaStore.get(subMediaKey(key, subMeta.index)),
      )) as MediaRecord | undefined;
      if (subRec?.blob) {
        const subUrl = URL.createObjectURL(subRec.blob);
        urlsToRevoke.push(subUrl);
        subtitles.push({
          id: subMeta.id,
          index: subMeta.index,
          label: subMeta.label,
          language: subMeta.language,
          isDefault: subMeta.isDefault,
          isForced: subMeta.isForced,
          isExternal: true,
          src: subUrl,
          deliveryMethod: "External",
        });
      }
    }

    return {
      meta,
      videoUrl,
      posterUrl,
      subtitles,
      revoke: () => {
        for (const u of urlsToRevoke) {
          try {
            URL.revokeObjectURL(u);
          } catch {
            /* ignore */
          }
        }
      },
    };
  },

  async loadThumbnailBlob(
    arcId: number,
    episodeId: number,
  ): Promise<Blob | null> {
    if (!this.isSupported()) return null;
    const db = await openDb();
    const key = getEpisodeDownloadKey(arcId, episodeId);
    const tx = db.transaction(MEDIA_STORE, "readonly");
    const rec = (await reqPromise(
      tx.objectStore(MEDIA_STORE).get(thumbMediaKey(key)),
    )) as MediaRecord | undefined;
    return rec?.blob ?? null;
  },

  async deleteEpisode(arcId: number, episodeId: number): Promise<void> {
    if (!this.isSupported()) return;
    const db = await openDb();
    const key = getEpisodeDownloadKey(arcId, episodeId);

    const tx = db.transaction([META_STORE, MEDIA_STORE], "readwrite");
    const metaStore = tx.objectStore(META_STORE);
    const mediaStore = tx.objectStore(MEDIA_STORE);

    const meta = (await reqPromise(metaStore.get(key))) as
      | DownloadedEpisodeMeta
      | undefined;

    mediaStore.delete(videoMediaKey(key));
    mediaStore.delete(thumbMediaKey(key));
    if (meta?.subtitles?.length) {
      for (const sub of meta.subtitles) {
        mediaStore.delete(subMediaKey(key, sub.index));
      }
    }
    metaStore.delete(key);

    await txComplete(tx);
  },

  async clearAll(): Promise<void> {
    if (!this.isSupported()) return;
    const db = await openDb();
    const tx = db.transaction([META_STORE, MEDIA_STORE], "readwrite");
    tx.objectStore(META_STORE).clear();
    tx.objectStore(MEDIA_STORE).clear();
    await txComplete(tx);
  },
};

export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const val = bytes / 1024 ** idx;
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(idx >= 2 ? 1 : 0)} ${units[idx]}`;
};
