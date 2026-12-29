// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KitchenBoardClient } from '@/components/kitchen/KitchenBoardClient';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  mode: 'POLLING',
  realtime: null as null | { onChange: () => Promise<void>; onReconnect: () => void },
}));
vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/hooks/useRestaurantRealtime', () => ({
  useRestaurantRealtime: (options: NonNullable<typeof mocks.realtime>) => {
    mocks.realtime = options;
    return { connectionMode: mocks.mode };
  },
}));

const queue = (status = 'PLACED') => ({
  tickets: [{
    id: 'o1', orderNumber: 5, tableNumber: 'T1', tableSection: 'Main', status, specialInstructions: null,
    createdAt: '2026-01-01T10:00:00.000Z', updatedAt: '2026-01-01T10:00:00.000Z', isOverdue: false, items: [],
  }],
  nextCursor: null, stations: [], overdueThresholdMinutes: 15, stockAlerts: [],
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Each request waits until the test answers it. */
interface Call { method: string; answer: (response: Response) => Promise<void>; fail: () => Promise<void> }
let calls: Call[];
const reads = () => calls.filter((c) => c.method === 'GET');
const writes = () => calls.filter((c) => c.method === 'PATCH');
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const button = (name: string) => screen.getByRole('button', { name });
const status = () => screen.getByRole('status').textContent;
const network = (event: 'online' | 'offline') => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(event === 'online');
  return act(async () => { window.dispatchEvent(new Event(event)); });
};

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-01-01T10:05:00.000Z') });
  calls = [];
  mocks.mode = 'POLLING';
  vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    calls.push({
      method: init?.method ?? 'GET',
      answer: async (response) => { resolve(response); await advance(1); },
      fail: async () => { reject(new TypeError('Failed to fetch')); await advance(1); },
    });
  })));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <KitchenBoardClient restaurantId="r1" authMethod="PIN" />
    </QueryClientProvider>
  );
  await reads()[0].answer(json(queue()));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  mocks.toast.mockReset();
});

describe('kitchen board connection', () => {
  it('keeps the tickets but marks them stale and sends nothing while offline', async () => {
    expect(status()).toContain('Connected');
    await network('offline');

    expect(status()).toContain('Offline');
    expect(status()).toContain('will not be saved');
    expect(screen.getByText('#5')).toBeTruthy();
    fireEvent.click(button('Accept Order'));
    fireEvent.focus(screen.getByRole('article'));
    fireEvent.keyDown(window, { key: 'a' });
    expect(writes()).toHaveLength(0);
    expect(mocks.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Order #5 was not changed' }));
  });

  it('is current again only after a refresh requested since reconnecting', async () => {
    // This one starts before the drop and must not count.
    act(() => void mocks.realtime!.onChange());
    const before = reads()[1];
    await network('offline');
    await network('online');
    expect(reads()).toHaveLength(3);
    await before.answer(json(queue('READY')));

    expect(status()).toContain('Reconnecting');
    expect(button('Accept Order').getAttribute('aria-disabled')).toBe('true');

    await reads()[2].answer(json(queue('ACCEPTED')));
    expect(status()).toContain('Connected');
    expect(button('Start Preparing').getAttribute('aria-disabled')).toBeNull();
  });

  it('does not count a response that was already on its way when the connection dropped', async () => {
    act(() => void mocks.realtime!.onChange());
    await network('offline');
    await reads()[1].answer(json(queue('READY')));
    expect(status()).toContain('Offline');
  });

  it('refreshes once when realtime comes back', async () => {
    await act(async () => {
      mocks.realtime!.onReconnect();
      void mocks.realtime!.onChange();
    });
    expect(reads()).toHaveLength(2);
    expect(status()).toContain('Reconnecting');
    await reads()[1].answer(json(queue()));
    expect(status()).toContain('Connected');
  });

  it('backs off when refreshes fail, and polls cannot get around it', async () => {
    act(() => void mocks.realtime!.onChange());
    await reads()[1].fail();
    expect(status()).toContain('Reconnecting');
    for (const [read, delay] of [[2, 2000], [3, 4000], [4, 8000]]) {
      await advance(delay - 10);
      await act(() => mocks.realtime!.onChange());
      expect(reads()).toHaveLength(read);
      await advance(10);
      expect(reads()).toHaveLength(read + 1);
      await reads()[read].fail();
    }
    expect(status()).toContain('Not updating');

    fireEvent.click(button('Refresh'));
    await reads()[5].answer(json(queue()));
    expect(status()).toContain('Connected');
  });

  it('keeps the loaded filter available when another one cannot be loaded offline', async () => {
    await network('offline');
    fireEvent.click(screen.getByRole('button', { name: /^Ready/ }));
    await reads()[1].fail();
    expect(screen.getByRole('alert').textContent).toContain('switch back');

    fireEvent.click(screen.getByRole('button', { name: /^All/ }));
    expect(screen.getByText('#5')).toBeTruthy();
    await reads()[2].fail();
    expect(screen.getByText('#5')).toBeTruthy();
    expect(status()).toContain('Offline');
  });

  it('shows when the answer arrived, not when it was requested', async () => {
    act(() => void mocks.realtime!.onChange());
    await advance(8000);
    await reads()[1].answer(json(queue()));
    const shown = screen.getByText(/^Last updated:/).textContent;
    expect(shown).toContain(':08');
  });

  it('gives up on a refresh that never answers', async () => {
    act(() => void mocks.realtime!.onChange());
    await advance(10_001);
    expect(status()).toContain('Reconnecting');
  });
});

describe('kitchen board status changes', () => {
  it('sends one request for repeated taps and keeps the ticket locked until it is refreshed', async () => {
    fireEvent.click(button('Accept Order'));
    fireEvent.click(button('Accept Order'));
    fireEvent.focus(screen.getByRole('article'));
    fireEvent.keyDown(window, { key: 'a' });
    expect(writes()).toHaveLength(1);

    await writes()[0].answer(json({ order: {} }));
    expect((button('Accept Order') as HTMLButtonElement).disabled).toBe(true);
    await reads()[1].answer(json(queue('ACCEPTED')));
    expect((button('Start Preparing') as HTMLButtonElement).disabled).toBe(false);
  });

  it('explains a stale transition and loads the real status', async () => {
    fireEvent.click(button('Accept Order'));
    await writes()[0].answer(json({ error: 'Order is already PREPARING.' }, 409));
    expect(mocks.toast).toHaveBeenLastCalledWith({
      title: 'Order #5 was not changed',
      msg: 'Order is already PREPARING. Loading its latest status.',
      kind: 'error',
    });
    await reads()[1].answer(json(queue('PREPARING')));
    expect(button('Mark Ready for Pickup')).toBeTruthy();
  });

  it('does not claim success or allow a repeat when no answer comes back', async () => {
    fireEvent.click(button('Accept Order'));
    await writes()[0].fail();
    expect(mocks.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'No answer for Order #5', kind: 'error' }));

    await reads()[1].fail();
    fireEvent.click(button('Accept Order'));
    expect(writes()).toHaveLength(1);
  });
});
