'use client';

import { useEffect, useRef, useState } from 'react';
import { createClient, isSupabaseConfigured } from '@/lib/supabase/client';
import {
  connectionModeForChannelStatus,
  createRealtimePollingController,
  type RealtimeConnectionMode,
} from './realtime-polling';

export type { RealtimeConnectionMode };

interface UseRestaurantRealtimeOptions {
  channelName: string;
  tables: string[];
  filter?: string;
  enabled?: boolean;
  enableRealtime?: boolean;
  pollIntervalMs?: number;
  onChange: () => void | Promise<void>;
  /** The channel is back after a drop. Called before the catch-up `onChange`. */
  onReconnect?: () => void;
}

export function useRestaurantRealtime({
  channelName,
  tables,
  filter,
  enabled = true,
  enableRealtime = true,
  pollIntervalMs = 6000,
  onChange,
  onReconnect,
}: UseRestaurantRealtimeOptions) {
  const [connectionMode, setConnectionMode] = useState<RealtimeConnectionMode>('POLLING');
  const onChangeRef = useRef(onChange);
  const onReconnectRef = useRef(onReconnect);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tablesKey = tables.join(',');

  useEffect(() => {
    onChangeRef.current = onChange;
    onReconnectRef.current = onReconnect;
  }, [onChange, onReconnect]);

  useEffect(() => {
    if (!enabled) return;

    const realtimeAttempted = enableRealtime && isSupabaseConfigured();

    // Polling only runs while realtime is not healthy; the controller
    // also serialises refreshes so polls and realtime events cannot
    // overlap and land out of order.
    const polling = createRealtimePollingController({
      pollIntervalMs,
      realtimeEnabled: realtimeAttempted,
      onRefresh: () => onChangeRef.current(),
    });

    // Late callbacks from a removed channel (unmount, restaurant switch,
    // StrictMode remount) must not touch the new effect's state.
    let active = true;

    const triggerDebounced = () => {
      if (!active) return;
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        polling.requestRefresh();
      }, 300);
    };

    let cleanupRealtime: (() => void) | undefined;

    if (realtimeAttempted) {
      try {
        const supabase = createClient();
        const channel = supabase.channel(channelName);

        for (const table of tablesKey.split(',').filter(Boolean)) {
          channel.on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table,
              ...(filter ? { filter } : {}),
            },
            () => {
              triggerDebounced();
            }
          );
        }

        let dropped = false;
        channel.subscribe((status) => {
          if (!active) return;
          const mode = connectionModeForChannelStatus(status);
          if (mode === 'RECONNECTING') dropped = true;
          if (mode === 'LIVE' && dropped) {
            dropped = false;
            onReconnectRef.current?.();
          }
          polling.handleChannelStatus(status);
          // CLOSED is RECONNECTING too (see realtime-polling.ts), so
          // the badge never stays on "Realtime Live" while the
          // fallback poller is the thing keeping the board fresh.
          if (mode) setConnectionMode(mode);
        });

        cleanupRealtime = () => {
          supabase.removeChannel(channel);
        };
      } catch {
        // Realtime setup failed: the polling fallback is already
        // running and connectionMode is already 'POLLING'.
      }
    }

    return () => {
      active = false;
      polling.dispose();
      // Don't carry a stale LIVE badge into the next restaurant/effect
      // while its channel is still connecting and polling is running.
      setConnectionMode('POLLING');
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (cleanupRealtime) cleanupRealtime();
    };
  }, [channelName, enabled, enableRealtime, filter, pollIntervalMs, tablesKey]);

  return { connectionMode };
}
