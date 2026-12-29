'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { isQueueCurrent, kdsConnectionStatus, retryDelayMs } from '@/components/kitchen/kds-connection';
import { requestJson } from '@/lib/http/request-json';
import type { EffectivePreferences } from '@/services/notifications/preferences';
import type { KitchenProjectedTicket } from '@/services/orders/logic';
import { useRestaurantRealtime } from './useRestaurantRealtime';

const REQUEST_TIMEOUT_MS = 10_000;

interface KitchenResponse {
  tickets: KitchenProjectedTicket[];
  nextCursor: string | null;
  stations: Array<{ id: string; name: string; isActive: boolean }>;
  overdueThresholdMinutes: number;
  stockAlerts: Array<{ id: string; title: string; description: string; createdAt: string }>;
  notificationEvents?: Array<{ id: string; type: string; title: string }>;
  notificationPreferences?: EffectivePreferences;
}

interface KitchenPage extends KitchenResponse {
  /** Connection epoch and time at which this page was requested. Decides freshness. */
  epoch: number;
  requestedAt: number;
  /** When the answer arrived. Shown to staff as the last update. */
  receivedAt: number;
}

class KitchenLoadError extends Error {
  constructor(readonly status: number) {
    super('Could not load kitchen tickets');
  }
}

function subscribeToNetwork(onChange: () => void) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

/** Loads the kitchen queue, keeps it fresh and says whether it can be trusted. */
export function useKitchenQueue({
  restaurantId,
  enableRealtime,
  view,
  status,
  stationId,
  search,
}: {
  restaurantId: string;
  enableRealtime: boolean;
  view: 'active' | 'history';
  status: string;
  stationId: string;
  search: string;
}) {
  const browserOffline = useSyncExternalStore(
    subscribeToNetwork,
    () => navigator.onLine === false,
    () => false
  );
  const [failures, setFailures] = useState(0);
  const [epoch, setEpoch] = useState(0);
  const epochRef = useRef(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const markInterrupted = useCallback(() => {
    epochRef.current += 1;
    setEpoch(epochRef.current);
  }, []);

  const { data, error, isError, isPending, isFetching, isFetchingNextPage, hasNextPage, fetchNextPage, refetch } =
    useInfiniteQuery({
      queryKey: ['kitchen-orders', restaurantId, view, status, stationId, search],
      // While disconnected, keep loaded filters so staff can switch back to them.
      gcTime: browserOffline || failures > 0 ? 5 * 60_000 : 0,
      // Retries and reconnects are handled below, with backoff.
      retry: false,
      networkMode: 'always',
      refetchOnReconnect: false,
      initialPageParam: null as string | null,
      getNextPageParam: (page: KitchenPage) => page.nextCursor,
      queryFn: async ({ pageParam, signal }): Promise<KitchenPage> => {
        const requested = { epoch: epochRef.current, requestedAt: Date.now() };
        const params = new URLSearchParams({ view });
        if (status !== 'ALL') params.set('status', status);
        if (stationId !== 'ALL') params.set('stationId', stationId);
        if (search) params.set('search', search);
        let cursor = pageParam;
        // Station visibility and filters can leave a whole order page empty.
        for (;;) {
          if (cursor) params.set('cursor', cursor);
          const res = await requestJson(
            `/api/kitchen/orders?${params}`,
            { cache: 'no-store', signal },
            REQUEST_TIMEOUT_MS
          );
          if (!res.ok || !res.body) throw new KitchenLoadError(res.status);
          const page = res.body as KitchenResponse;
          if (page.tickets.length || !page.nextCursor) return { ...page, ...requested, receivedAt: Date.now() };
          cursor = page.nextCursor;
        }
      },
    });

  const isCurrent = isQueueCurrent(data?.pages[0], { epoch, nowMs, lastRefreshFailed: isError });
  // Changing a filter also loads tickets, without going through refresh().
  if (isCurrent && failures > 0) setFailures(0);

  /**
   * Rebuilds the loaded pages from the beginning. Joins a refresh that is already
   * running, unless `fresh` asks for one that starts now.
   */
  const inFlight = useRef<{ done: Promise<void> } | null>(null);
  const refresh = useCallback(
    (fresh = false): Promise<void> => {
      if (!fresh && inFlight.current) return inFlight.current.done;
      const run = { done: Promise.resolve() };
      inFlight.current = run;
      run.done = refetch({ cancelRefetch: fresh }).then((result) => {
        // A newer refresh replaced this one. Its answer is the one to wait for.
        if (inFlight.current !== run) return inFlight.current?.done;
        inFlight.current = null;
        if (result.isError) {
          setFailures((count) => count + 1);
          markInterrupted();
        } else {
          setFailures(0);
        }
      });
      return run.done;
    },
    [markInterrupted, refetch]
  );

  /** Stops trusting the loaded tickets until a request that starts now succeeds. */
  const resync = useCallback(() => {
    markInterrupted();
    return refresh(true);
  }, [markInterrupted, refresh]);

  // Polls and realtime events keep a healthy board fresh. Once a refresh fails,
  // the retry timer below takes over, so they cannot get around its backoff.
  const isCurrentRef = useRef(isCurrent);
  useEffect(() => {
    isCurrentRef.current = isCurrent;
  }, [isCurrent]);
  const autoRefresh = useCallback(async () => {
    if (isCurrentRef.current) await refresh();
  }, [refresh]);

  const { connectionMode } = useRestaurantRealtime({
    channelName: `kitchen-${restaurantId}-${view}`,
    tables: ['orders', 'alerts', 'preparation_station_tickets'],
    filter: `restaurant_id=eq.${restaurantId}`,
    enabled: true,
    enableRealtime,
    pollIntervalMs: 5000,
    onChange: autoRefresh,
    onReconnect: () => void resync(),
  });

  // JWT RLS may intentionally fail closed for users who belong to multiple
  // restaurants, even while the realtime channel is connected. A low-frequency
  // independent refresh keeps their server-authorized station view current.
  // Without realtime, the hook above already polls more often than this.
  useEffect(() => {
    if (connectionMode !== 'LIVE') return;
    const timer = setInterval(() => void autoRefresh(), 15000);
    return () => clearInterval(timer);
  }, [autoRefresh, connectionMode]);

  useEffect(() => {
    if (isCurrent || isFetching) return;
    const timer = setTimeout(() => void refresh(), retryDelayMs(failures, browserOffline));
    return () => clearTimeout(timer);
  }, [browserOffline, failures, isCurrent, isFetching, refresh]);

  useEffect(() => {
    const onOnline = () => {
      setFailures(0);
      void resync();
    };
    window.addEventListener('offline', markInterrupted);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', markInterrupted);
      window.removeEventListener('online', onOnline);
    };
  }, [markInterrupted, resync]);

  // Drives the ticket timers and the staleness check. Browsers slow timers down
  // in the background, so check again as soon as the board is visible.
  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const timer = setInterval(tick, view === 'active' ? 1000 : 5000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [view]);

  return {
    data,
    isPending,
    isError,
    isFetching,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    nowMs,
    refresh,
    resync,
    isCurrent,
    lastUpdatedAt: data?.pages[0]?.receivedAt ?? null,
    signInRequired: error instanceof KitchenLoadError && (error.status === 401 || error.status === 403),
    connectionMode,
    connectionStatus: kdsConnectionStatus({
      isCurrent,
      hasTickets: data !== undefined,
      browserOffline,
      failures,
      realtime: connectionMode,
    }),
  };
}
