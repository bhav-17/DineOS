import { describe, expect, it } from 'vitest';
import {
  isQueueCurrent,
  kdsConnectionStatus,
  QUEUE_STALE_AFTER_MS,
  retryDelayMs,
} from '@/components/kitchen/kds-connection';

describe('isQueueCurrent', () => {
  const now = { epoch: 2, nowMs: 100_000, lastRefreshFailed: false };

  it('accepts only a recent response requested since the last interruption', () => {
    expect(isQueueCurrent({ epoch: 2, requestedAt: 99_000 }, now)).toBe(true);
    expect(isQueueCurrent({ epoch: 1, requestedAt: 99_999 }, now)).toBe(false);
    expect(isQueueCurrent(undefined, now)).toBe(false);
    expect(isQueueCurrent({ epoch: 2, requestedAt: 99_000 }, { ...now, lastRefreshFailed: true })).toBe(false);
  });

  it('stops trusting old tickets even when nothing reported a failure', () => {
    const requestedAt = now.nowMs - QUEUE_STALE_AFTER_MS;
    expect(isQueueCurrent({ epoch: 2, requestedAt }, now)).toBe(true);
    expect(isQueueCurrent({ epoch: 2, requestedAt: requestedAt - 1 }, now)).toBe(false);
  });
});

describe('kdsConnectionStatus', () => {
  const base = { isCurrent: false, hasTickets: true, browserOffline: false, failures: 0, realtime: 'LIVE' as const };

  it('covers every state', () => {
    expect(kdsConnectionStatus({ ...base, hasTickets: false })).toBe('connecting');
    expect(kdsConnectionStatus({ ...base, isCurrent: true })).toBe('connected');
    expect(kdsConnectionStatus({ ...base, isCurrent: true, realtime: 'POLLING' })).toBe('connected');
    expect(kdsConnectionStatus({ ...base, isCurrent: true, realtime: 'RECONNECTING' })).toBe('reconnecting');
    expect(kdsConnectionStatus(base)).toBe('reconnecting');
    expect(kdsConnectionStatus({ ...base, failures: 2 })).toBe('reconnecting');
    expect(kdsConnectionStatus({ ...base, failures: 3 })).toBe('degraded');
    expect(kdsConnectionStatus({ ...base, browserOffline: true })).toBe('offline');
  });

  it('believes a refresh that got through over the browser offline flag', () => {
    expect(kdsConnectionStatus({ ...base, isCurrent: true, browserOffline: true })).toBe('connected');
  });
});

describe('retryDelayMs', () => {
  it('backs off to a 30 second limit', () => {
    expect([1, 2, 3, 4, 5, 50].map((n) => retryDelayMs(n, false))).toEqual([2000, 4000, 8000, 16_000, 30_000, 30_000]);
    expect(retryDelayMs(0, true)).toBe(30_000);
  });
});
