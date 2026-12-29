import type { RealtimeConnectionMode } from '@/hooks/realtime-polling';

/**
 * Pure connection and freshness rules for the Kitchen Display System, kept
 * free of React so they can be tested without rendering the board.
 * useKitchenQueue owns the timers and requests.
 */

/** A healthy board refreshes at least every 15s, so this is three missed refreshes. */
export const QUEUE_STALE_AFTER_MS = 45_000;
/** Failed refreshes in a row before the board stops saying "reconnecting". */
export const DEGRADED_AFTER_FAILURES = 3;
const MAX_RETRY_DELAY_MS = 30_000;

export type KdsConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'degraded' | 'offline';

/**
 * Whether the loaded tickets may be shown as current. `epoch` goes up each time
 * the connection is interrupted, and every response carries the epoch in which
 * it was requested. A response requested before an interruption therefore never
 * counts, however late it arrives.
 */
export function isQueueCurrent(
  loaded: { epoch: number; requestedAt: number } | undefined,
  now: { epoch: number; nowMs: number; lastRefreshFailed: boolean }
): boolean {
  return (
    loaded !== undefined &&
    !now.lastRefreshFailed &&
    loaded.epoch === now.epoch &&
    now.nowMs - loaded.requestedAt <= QUEUE_STALE_AFTER_MS
  );
}

export function kdsConnectionStatus(input: {
  isCurrent: boolean;
  hasTickets: boolean;
  browserOffline: boolean;
  failures: number;
  realtime: RealtimeConnectionMode;
}): KdsConnectionStatus {
  // A refresh that got through is better evidence than the browser's own flag.
  // With realtime down, polling still keeps the queue current.
  if (input.isCurrent) return input.realtime === 'RECONNECTING' ? 'reconnecting' : 'connected';
  if (input.browserOffline) return 'offline';
  if (input.failures >= DEGRADED_AFTER_FAILURES) return 'degraded';
  return input.hasTickets || input.failures > 0 ? 'reconnecting' : 'connecting';
}

/** 2s, 4s, 8s, 16s, then every 30s. Reconnecting triggers a refresh of its own. */
export function retryDelayMs(failures: number, browserOffline: boolean): number {
  if (browserOffline) return MAX_RETRY_DELAY_MS;
  if (failures <= 0) return 1000;
  return Math.min(MAX_RETRY_DELAY_MS, 1000 * 2 ** Math.min(failures, 10));
}
