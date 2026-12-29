// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useRestaurantRealtime } from '@/hooks/useRestaurantRealtime';

const mocks = vi.hoisted(() => ({ report: null as unknown as (status: string) => void }));
vi.mock('@/lib/supabase/client', () => ({
  isSupabaseConfigured: () => true,
  createClient: () => ({
    channel: () => ({ on: vi.fn(), subscribe: (callback: (status: string) => void) => { mocks.report = callback; } }),
    removeChannel: vi.fn(),
  }),
}));

it('reports a reconnect only after a drop, before the catch-up refresh', () => {
  const seen: string[] = [];
  const { result, unmount } = renderHook(() =>
    useRestaurantRealtime({
      channelName: 'c', tables: ['orders'],
      onChange: () => void seen.push('change'), onReconnect: () => void seen.push('reconnect'),
    })
  );
  act(() => mocks.report('SUBSCRIBED'));
  expect(seen).toEqual([]);

  act(() => { mocks.report('CHANNEL_ERROR'); mocks.report('CLOSED'); });
  expect(result.current.connectionMode).toBe('RECONNECTING');
  act(() => { mocks.report('SUBSCRIBED'); mocks.report('SUBSCRIBED'); });
  expect(seen).toEqual(['reconnect', 'change']);
  expect(result.current.connectionMode).toBe('LIVE');
  unmount();
});
