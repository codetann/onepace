import { useMemo, useEffect, useState, useCallback, useRef } from "react";
import { DATA } from "@/data/data";
import { Outlet, useNavigate, useParams } from "react-router";
import { jellyfinClient, type JellyfinUser, type JellyfinItem } from "@/api/jellyfin";
import type { Arc, Episode } from "@/typings";
import { DataContext, type EpisodeProgressData, type ContinueWatchingTarget } from "./DataContext";
import { offlineStorage } from "@/utils/offlineStorage";
import { useDownloadsStore } from "@/hooks/useDownloads";

const CONTINUE_KEY = "onepace:continueWatching";

const matchEpisodeItem = (
  episodes: JellyfinItem[],
  targetEpisodeId: number,
  index?: number,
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
      : (typeof index === "number" && episodes[index]) || episodes[targetEpisodeId - 1])
  );
};

const readStoredUser = (): JellyfinUser | null => {
  try {
    const raw = localStorage.getItem("user");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      if ("User" in parsed && parsed.User) return parsed.User as JellyfinUser;
      if ("Id" in parsed && "Name" in parsed) return parsed as JellyfinUser;
    }
  } catch {
    /* ignore */
  }
  return null;
};

export const DataProvider = () => {
  const { arcId, episodeId } = useParams();
  const [arc, setArc] = useState<Arc | null>(() => {
    const initialArcId = parseInt(arcId || "0", 10);
    return DATA.arcs.find((a) => a.id === initialArcId) || null;
  });
  const [episode, setEpisode] = useState<Episode | null>(null);
  const [isLoadingArc, setIsLoadingArc] = useState<boolean>(false);
  const [isLoadingEpisode, setIsLoadingEpisode] = useState<boolean>(false);
  const [user, setUser] = useState<JellyfinUser | null>(readStoredUser);
  const [userDataMap, setUserDataMap] = useState<Record<string, EpisodeProgressData>>({});
  const navigate = useNavigate();
  const arcRef = useRef<Arc | null>(arc);
  arcRef.current = arc;
  const offlineRevokeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    void useDownloadsStore.getState().init();
  }, []);

  useEffect(() => {
    const cachedUser = localStorage.getItem("user");
    if (!cachedUser && location.pathname !== "/login") {
      navigate("/login");
    }
  }, [navigate]);

  const loadAllUserData = useCallback(async () => {
    try {
      const userId = user?.Id || jellyfinClient.getCurrentUserId();
      if (!userId) return;
      const response = await jellyfinClient.getItems(userId, {
        Recursive: true,
        IncludeItemTypes: "Episode",
        Fields: "UserData",
      });

      const map: Record<string, EpisodeProgressData> = {};
      response.Items.forEach((item) => {
        const seasonId = item.SeasonId || item.ParentId;
        let indexNumber = item.IndexNumber;
        if (indexNumber === undefined && item.Name) {
          const match = item.Name.match(/(\d+)\s*$/);
          if (match) {
            indexNumber = parseInt(match[1], 10);
          }
        }
        if (indexNumber === undefined && seasonId) {
          const matchingArc = DATA.arcs.find((a) => a.showId === seasonId);
          if (matchingArc && matchingArc.episodes.length === 1) {
            indexNumber = 1;
          }
        }

        const ticks = item.UserData?.PlaybackPositionTicks || 0;
        const runtime = item.RunTimeTicks || 0;
        const played = Boolean(item.UserData?.Played);
        const percent =
          runtime > 0 ? Math.min(100, Math.round((ticks / runtime) * 100)) : 0;

        const data: EpisodeProgressData = {
          played,
          ticks,
          runtime,
          percent,
          itemId: item.Id,
        };

        if (item.Id) {
          map[item.Id] = data;
        }
        if (seasonId !== undefined) {
          if (indexNumber !== undefined) {
            map[`${seasonId}-${indexNumber}`] = data;
          }
          if (item.IndexNumber !== undefined && item.IndexNumber !== indexNumber) {
            map[`${seasonId}-${item.IndexNumber}`] = data;
          }
        }
      });

      setUserDataMap(map);
    } catch (err) {
      console.warn("Could not load user playback data:", err);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      void loadAllUserData();
    }
  }, [user, loadAllUserData]);

  const login = async (email: string, password: string) => {
    const auth = await jellyfinClient.authenticateUserByName({
      Username: email,
      Pw: password,
    });
    if (!auth?.User?.Id) return;
    setUser(auth.User);
    localStorage.setItem("user", JSON.stringify(auth));
  };

  const logout = useCallback(() => {
    setUser(null);
    setUserDataMap({});
    localStorage.removeItem("user");
    navigate("/login");
  }, [navigate]);

  useEffect(() => {
    return jellyfinClient.onUnauthorized(() => {
      logout();
    });
  }, [logout]);

  const refreshData = useCallback(async () => {
    await loadAllUserData();
    const currentArc = DATA.arcs.find((a) => a.id === parseInt(arcId || "0", 10));
    if (!currentArc) return null;
    try {
      const arcResponse = await jellyfinClient.getItem(currentArc?.showId || "");
      const episodesResponse = await jellyfinClient.getEpisodesForSeason(
        currentArc?.showId || "",
      );
      const updatedArc = {
        ...currentArc,
        metadata: arcResponse,
        episodes: currentArc.episodes.map((ep, index) => {
          const meta = matchEpisodeItem(
            episodesResponse,
            ep.id,
            index,
            currentArc.episodes.length,
          );
          return {
            ...ep,
            metadata: meta,
          };
        }),
      } as Arc;
      setArc(updatedArc);

      if (episodeId) {
        const ep = updatedArc.episodes.find(
          (e) => e.id === parseInt(episodeId, 10),
        );
        if (ep) {
          setEpisode((prev) => (prev ? { ...prev, ...ep } : (ep as Episode)));
        }
      }
    } catch (err) {
      console.error("Failed to refresh Jellyfin data:", err);
    }
  }, [arcId, episodeId, loadAllUserData]);

  const isEpisodePlayed = useCallback(
    (targetArcId: number, targetEpisodeId: number): boolean => {
      const targetArc = DATA.arcs.find((a) => a.id === targetArcId);
      if (!targetArc?.showId) return false;
      const key = `${targetArc.showId}-${targetEpisodeId}`;
      const entry = userDataMap[key];
      if (entry) return entry.played;

      // Fallback to currently loaded arc episodes if in view
      if (arc?.id === targetArcId) {
        const ep = arc.episodes.find((e) => e.id === targetEpisodeId);
        if (ep?.metadata?.Id && userDataMap[ep.metadata.Id]) {
          return userDataMap[ep.metadata.Id].played;
        }
        if (ep?.metadata?.UserData) {
          return Boolean(ep.metadata.UserData.Played);
        }
      }
      return false;
    },
    [arc, userDataMap],
  );

  const getEpisodeProgress = useCallback(
    (targetArcId: number, targetEpisodeId: number): EpisodeProgressData => {
      const targetArc = DATA.arcs.find((a) => a.id === targetArcId);
      const fallback: EpisodeProgressData = {
        played: false,
        ticks: 0,
        runtime: 0,
        percent: 0,
      };
      if (!targetArc?.showId) return fallback;
      const key = `${targetArc.showId}-${targetEpisodeId}`;
      if (userDataMap[key]) {
        return userDataMap[key];
      }
      if (arc?.id === targetArcId) {
        const ep = arc.episodes.find((e) => e.id === targetEpisodeId);
        if (ep?.metadata?.Id && userDataMap[ep.metadata.Id]) {
          return userDataMap[ep.metadata.Id];
        }
        const ud = ep?.metadata?.UserData;
        const runtime = ep?.metadata?.RunTimeTicks || 0;
        const ticks = ud?.PlaybackPositionTicks || 0;
        const played = Boolean(ud?.Played);
        const percent =
          runtime > 0 ? Math.min(100, Math.round((ticks / runtime) * 100)) : 0;
        return {
          played,
          ticks,
          runtime,
          percent,
          itemId: ep?.metadata?.Id,
        };
      }
      return fallback;
    },
    [arc, userDataMap],
  );

  const toggleEpisodePlayed = useCallback(
    async (targetArcId: number, targetEpisodeId: number) => {
      const targetArc = DATA.arcs.find((a) => a.id === targetArcId);
      if (!targetArc?.showId) return;
      const key = `${targetArc.showId}-${targetEpisodeId}`;
      let itemId = userDataMap[key]?.itemId;

      if (!itemId && arc?.id === targetArcId) {
        const ep = arc.episodes.find((e) => e.id === targetEpisodeId);
        itemId = ep?.metadata?.Id;
      }

      if (!itemId) {
        // Resolve from jellyfin if needed
        const eps = await jellyfinClient.getEpisodesForSeason(targetArc.showId);
        const matched = matchEpisodeItem(
          eps,
          targetEpisodeId,
          targetEpisodeId - 1,
          targetArc.episodes.length,
        );
        itemId = matched?.Id;
      }

      if (!itemId) return;

      const currentlyPlayed = isEpisodePlayed(targetArcId, targetEpisodeId);
      if (currentlyPlayed) {
        await jellyfinClient.unmarkPlayedItem(itemId);
      } else {
        await jellyfinClient.markPlayedItem(itemId);
      }
      await refreshData();
    },
    [arc, isEpisodePlayed, userDataMap, refreshData],
  );

  const isArcFinished = useCallback(
    (targetArcIdOrArc: number | Arc) => {
      const arcObj =
        typeof targetArcIdOrArc === "number"
          ? DATA.arcs.find((a) => a.id === targetArcIdOrArc)
          : targetArcIdOrArc;
      if (!arcObj || !arcObj.episodes || arcObj.episodes.length === 0) return false;
      return arcObj.episodes.every((ep) => isEpisodePlayed(arcObj.id, ep.id));
    },
    [isEpisodePlayed],
  );

  const toggleArcPlayed = useCallback(
    async (targetArcId: number, forcePlayed?: boolean) => {
      const targetArc = DATA.arcs.find((a) => a.id === targetArcId);
      if (!targetArc) return;

      const currentlyFinished = isArcFinished(targetArcId);
      const shouldMarkPlayed =
        typeof forcePlayed === "boolean" ? forcePlayed : !currentlyFinished;

      // 1. Optimistically update local userDataMap for instant UI feedback
      setUserDataMap((prev) => {
        const next = { ...prev };
        targetArc.episodes.forEach((ep) => {
          const key = targetArc.showId ? `${targetArc.showId}-${ep.id}` : undefined;
          const loadedEp =
            arc?.id === targetArcId
              ? arc.episodes.find((e) => e.id === ep.id)
              : undefined;
          const existing =
            (key && prev[key]) ||
            (loadedEp?.metadata?.Id && prev[loadedEp.metadata.Id]) ||
            undefined;
          const resolvedItemId = existing?.itemId || loadedEp?.metadata?.Id;
          const updated: EpisodeProgressData = {
            played: shouldMarkPlayed,
            ticks: shouldMarkPlayed ? (existing?.runtime || 1) : 0,
            runtime: existing?.runtime || 0,
            percent: shouldMarkPlayed ? 100 : 0,
            itemId: resolvedItemId,
          };
          if (key) {
            next[key] = updated;
          }
          if (resolvedItemId) {
            next[resolvedItemId] = updated;
          }
        });
        return next;
      });

      // Also update currently loaded arc if it matches targetArcId
      if (arc?.id === targetArcId) {
        setArc((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            episodes: prev.episodes.map((ep) => ({
              ...ep,
              metadata: ep.metadata
                ? {
                    ...ep.metadata,
                    UserData: {
                      ...ep.metadata.UserData,
                      Played: shouldMarkPlayed,
                    },
                  }
                : ep.metadata,
            })),
          };
        });
      }

      // 2. Perform Jellyfin API calls
      try {
        const episodeItemIds: string[] = [];

        // Collect existing known episode item IDs
        targetArc.episodes.forEach((ep) => {
          const key = targetArc.showId ? `${targetArc.showId}-${ep.id}` : "";
          const id =
            userDataMap[key]?.itemId ||
            (arc?.id === targetArcId
              ? arc.episodes.find((e) => e.id === ep.id)?.metadata?.Id
              : undefined);
          if (id && !episodeItemIds.includes(id)) {
            episodeItemIds.push(id);
          }
        });

        // If some episode item IDs are missing and we have showId, fetch season episodes
        if (
          episodeItemIds.length < targetArc.episodes.length &&
          targetArc.showId
        ) {
          try {
            const eps = await jellyfinClient.getEpisodesForSeason(targetArc.showId);
            eps.forEach((e) => {
              if (e.Id && !episodeItemIds.includes(e.Id)) {
                episodeItemIds.push(e.Id);
              }
            });
          } catch (e) {
            console.warn("Could not fetch season episodes for bulk update:", e);
          }
        }

        const tasks: Promise<void>[] = [];

        // Mark the season item in Jellyfin
        if (targetArc.showId) {
          tasks.push(
            shouldMarkPlayed
              ? jellyfinClient.markPlayedItem(targetArc.showId)
              : jellyfinClient.unmarkPlayedItem(targetArc.showId),
          );
        }

        // Mark each episode item in Jellyfin
        episodeItemIds.forEach((id) => {
          tasks.push(
            shouldMarkPlayed
              ? jellyfinClient.markPlayedItem(id)
              : jellyfinClient.unmarkPlayedItem(id),
          );
        });

        await Promise.allSettled(tasks);
      } catch (err) {
        console.error("Failed to toggle arc played in Jellyfin:", err);
      } finally {
        await refreshData();
      }
    },
    [arc, isArcFinished, userDataMap, refreshData],
  );

  // handle setting the arc when the arcId changes
  useEffect(() => {
    if (!arcId) {
      setArc(null);
      setIsLoadingArc(false);
      return;
    }

    const parsedArcId = parseInt(arcId, 10);
    const targetArc = DATA.arcs.find((a) => a.id === parsedArcId);
    if (!targetArc) {
      setArc(null);
      setIsLoadingArc(false);
      return;
    }

    // Immediately supply base arc from static data so UI is instantly responsive
    setArc((prev) => (prev?.id === targetArc.id ? prev : targetArc));
    setIsLoadingArc(true);

    let isCancelled = false;

    const fetchMetadata = async () => {
      try {
        const [arcResponse, episodesResponse] = await Promise.all([
          jellyfinClient.getItem(targetArc.showId || ""),
          jellyfinClient.getEpisodesForSeason(targetArc.showId || ""),
        ]);

        if (isCancelled) return;

        setArc({
          ...targetArc,
          metadata: arcResponse,
          episodes: targetArc.episodes.map((ep, index) => {
            const meta = matchEpisodeItem(
              episodesResponse,
              ep.id,
              index,
              targetArc.episodes.length,
            );
            return {
              ...ep,
              metadata: meta,
            };
          }),
        } as Arc);
      } catch (err) {
        console.error("Failed to fetch arc metadata:", err);
      } finally {
        if (!isCancelled) {
          setIsLoadingArc(false);
        }
      }
    };

    void fetchMetadata();

    return () => {
      isCancelled = true;
    };
  }, [arcId]);

  // handle setting the episode when the episodeId changes
  useEffect(() => {
    const cleanupOfflineUrls = () => {
      if (offlineRevokeRef.current) {
        offlineRevokeRef.current();
        offlineRevokeRef.current = null;
      }
    };

    if (!episodeId || !arcId) {
      cleanupOfflineUrls();
      setEpisode(null);
      setIsLoadingEpisode(false);
      return;
    }

    const parsedArcId = parseInt(arcId, 10);
    const parsedEpisodeId = parseInt(episodeId, 10);
    const targetArc = DATA.arcs.find((a) => a.id === parsedArcId);
    const baseEpisode = targetArc?.episodes.find(
      (e) => e.id === parsedEpisodeId,
    );

    if (!targetArc || !baseEpisode) {
      cleanupOfflineUrls();
      setEpisode(null);
      setIsLoadingEpisode(false);
      return;
    }

    setIsLoadingEpisode(true);
    let isCancelled = false;

    const fetchEpisode = async () => {
      try {
        // 1. Check for a downloaded offline copy first (plays instantaneously & works offline)
        const offlineBundle = await offlineStorage.loadEpisodeMedia(
          parsedArcId,
          parsedEpisodeId,
        );

        if (isCancelled) {
          offlineBundle?.revoke();
          return;
        }

        if (offlineBundle) {
          cleanupOfflineUrls();
          offlineRevokeRef.current = offlineBundle.revoke;

          const currentArcSnapshot = arcRef.current;
          const existingMeta =
            currentArcSnapshot?.id === parsedArcId
              ? currentArcSnapshot.episodes.find(
                  (e) => e.id === parsedEpisodeId,
                )?.metadata
              : undefined;

          const resolvedMeta: JellyfinItem = existingMeta ?? {
            Id: offlineBundle.meta.jellyfinItemId,
            Name: offlineBundle.meta.episodeTitle,
            Type: "Episode",
            RunTimeTicks: offlineBundle.meta.runtimeTicks,
            UserData:
              offlineBundle.meta.playbackPositionTicks !== undefined
                ? {
                    PlaybackPositionTicks:
                      offlineBundle.meta.playbackPositionTicks,
                    Played: false,
                  }
                : undefined,
          };

          setEpisode({
            ...baseEpisode,
            metadata: resolvedMeta,
            video: {
              url: offlineBundle.videoUrl,
            },
            subtitles: offlineBundle.subtitles,
            offline: {
              isOfflinePlayback: true,
              posterUrl: offlineBundle.posterUrl,
              sizeBytes: offlineBundle.meta.sizeBytes,
              downloadedAt: offlineBundle.meta.downloadedAt,
              playbackPositionTicks: offlineBundle.meta.playbackPositionTicks,
            },
          } as Episode);
          setIsLoadingEpisode(false);
          return;
        }

        // 2. Online streaming fallback via Jellyfin
        cleanupOfflineUrls();

        const currentArcSnapshot = arcRef.current;
        let meta =
          currentArcSnapshot?.id === parsedArcId
            ? currentArcSnapshot.episodes.find((e) => e.id === parsedEpisodeId)
                ?.metadata
            : undefined;

        let itemId = meta?.Id;

        if (!itemId && targetArc.showId) {
          const seasonEpisodes = await jellyfinClient.getEpisodesForSeason(
            targetArc.showId,
          );
          meta = matchEpisodeItem(
            seasonEpisodes,
            parsedEpisodeId,
            parsedEpisodeId - 1,
            targetArc.episodes.length,
          );
          itemId = meta?.Id;
        }

        if (isCancelled) return;

        if (!itemId) {
          setIsLoadingEpisode(false);
          return;
        }

        const videoInfo = await jellyfinClient.getEpisodeStreamUrl(itemId);

        if (isCancelled) return;

        const subtitles = jellyfinClient.extractSubtitles(
          videoInfo.info,
          itemId,
        );

        setEpisode({
          ...baseEpisode,
          metadata: meta,
          video: videoInfo,
          subtitles,
        } as Episode);
      } catch (err) {
        console.error("Failed to fetch episode video info:", err);
      } finally {
        if (!isCancelled) {
          setIsLoadingEpisode(false);
        }
      }
    };

    void fetchEpisode();

    return () => {
      isCancelled = true;
      cleanupOfflineUrls();
    };
  }, [arcId, episodeId]);

  const nextArc = useMemo(() => {
    const currentArcId = arc?.id || parseInt(arcId || "0", 10);
    if (!currentArcId) return null;
    return DATA.arcs.find((_arc) => _arc.id === currentArcId + 1) || null;
  }, [arc, arcId]);

  const previousArc = useMemo(() => {
    const currentArcId = arc?.id || parseInt(arcId || "0", 10);
    if (!currentArcId) return null;
    return DATA.arcs.find((_arc) => _arc.id === currentArcId - 1) || null;
  }, [arc, arcId]);

  const nextEpisode = useMemo(() => {
    const parsedArcId = arc?.id || parseInt(arcId || "0", 10);
    const parsedEpisodeId = episode?.id || parseInt(episodeId || "0", 10);
    const targetArc = DATA.arcs.find((a) => a.id === parsedArcId) || arc;
    if (!targetArc || !parsedEpisodeId) return null;
    return (
      targetArc.episodes.find((_ep) => _ep.id === parsedEpisodeId + 1) || null
    );
  }, [arc, arcId, episode, episodeId]);

  const previousEpisode = useMemo(() => {
    const parsedArcId = arc?.id || parseInt(arcId || "0", 10);
    const parsedEpisodeId = episode?.id || parseInt(episodeId || "0", 10);
    const targetArc = DATA.arcs.find((a) => a.id === parsedArcId) || arc;
    if (!targetArc || !parsedEpisodeId) return null;
    return (
      targetArc.episodes.find((_ep) => _ep.id === parsedEpisodeId - 1) || null
    );
  }, [arc, arcId, episode, episodeId]);

  useEffect(() => {
    if (arcId && episodeId) {
      const aId = parseInt(arcId, 10);
      const eId = parseInt(episodeId, 10);
      if (!isNaN(aId) && !isNaN(eId) && aId > 0 && eId > 0) {
        const foundArc = DATA.arcs.find((a) => a.id === aId);
        const foundEp = foundArc?.episodes.find((e) => e.id === eId);
        const data = {
          arcId: aId,
          episodeId: eId,
          arcTitle: foundArc?.title,
          episodeTitle: foundEp?.title || `Episode ${eId}`,
          updatedAt: Date.now(),
        };
        try {
          localStorage.setItem(CONTINUE_KEY, JSON.stringify(data));
        } catch {
          /* ignore */
        }
      }
    }
  }, [arcId, episodeId]);

  const getContinueWatchingTarget = useCallback((): ContinueWatchingTarget => {
    try {
      const raw = localStorage.getItem(CONTINUE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.arcId && parsed?.episodeId) {
          const aId = Number(parsed.arcId);
          const eId = Number(parsed.episodeId);
          const arcObj = DATA.arcs.find((a) => a.id === aId);
          const epObj = arcObj?.episodes.find((e) => e.id === eId);
          if (arcObj && epObj) {
            const isPlayed = isEpisodePlayed(aId, eId);
            if (!isPlayed) {
              return {
                arcId: aId,
                episodeId: eId,
                arcTitle: arcObj.title,
                episodeTitle: epObj.title || `Episode ${eId}`,
              };
            }
            const nextEp = arcObj.episodes.find((e) => e.id === eId + 1);
            if (nextEp) {
              return {
                arcId: aId,
                episodeId: nextEp.id,
                arcTitle: arcObj.title,
                episodeTitle: nextEp.title || `Episode ${nextEp.id}`,
              };
            }
            const nextArcObj = DATA.arcs.find((a) => a.id === aId + 1);
            if (nextArcObj && nextArcObj.episodes.length > 0) {
              return {
                arcId: nextArcObj.id,
                episodeId: 1,
                arcTitle: nextArcObj.title,
                episodeTitle: nextArcObj.episodes[0]?.title || "Episode 1",
              };
            }
          }
        }
      }
    } catch {
      /* ignore */
    }

    for (const arcItem of DATA.arcs) {
      for (const ep of arcItem.episodes) {
        const prog = getEpisodeProgress(arcItem.id, ep.id);
        if (prog.ticks > 0 && !prog.played) {
          return {
            arcId: arcItem.id,
            episodeId: ep.id,
            arcTitle: arcItem.title,
            episodeTitle: ep.title || `Episode ${ep.id}`,
          };
        }
      }
    }

    for (const arcItem of DATA.arcs) {
      for (const ep of arcItem.episodes) {
        const played = isEpisodePlayed(arcItem.id, ep.id);
        if (!played) {
          return {
            arcId: arcItem.id,
            episodeId: ep.id,
            arcTitle: arcItem.title,
            episodeTitle: ep.title || `Episode ${ep.id}`,
          };
        }
      }
    }

    return {
      arcId: 1,
      episodeId: 1,
      arcTitle: DATA.arcs[0]?.title || "Romance Dawn",
      episodeTitle: DATA.arcs[0]?.episodes[0]?.title || "Episode 1",
    };
  }, [isEpisodePlayed, getEpisodeProgress]);

  return (
    <DataContext.Provider
      value={{
        user,
        arc,
        episode,
        arcs: DATA.arcs,
        userDataMap,
        nextArc,
        previousArc,
        nextEpisode,
        previousEpisode,
        navigate,
        refreshData,
        login,
        logout,
        isEpisodePlayed,
        getEpisodeProgress,
        toggleEpisodePlayed,
        isArcFinished,
        toggleArcPlayed,
        getContinueWatchingTarget,
        isLoadingArc,
        isLoadingEpisode,
      }}
    >
      <Outlet />
    </DataContext.Provider>
  );
};
