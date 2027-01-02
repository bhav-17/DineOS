'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChefHat,
  Clock,
  Flame,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useToast } from '@/components/ui/Toast';
import { useKitchenQueue } from '@/hooks/useKitchenQueue';
import { useNotificationDelivery } from '@/hooks/useNotificationDelivery';
import { requestJson } from '@/lib/http/request-json';
import { cn, formatDateTime } from '@/lib/utils';
import { KitchenTicketPrint } from '@/components/kitchen/KitchenTicketPrint';
import { KitchenConnectionBar } from '@/components/kitchen/KitchenConnectionBar';
import {
  canAdvanceTicket,
  isEditableTarget,
  KDS_SHORTCUT_REFERENCE,
  nextFocusIndex,
  nextKitchenStatus,
  resolveKdsShortcut,
} from '@/components/kitchen/kds-shortcuts';
import {
  sortKitchenTickets,
  type KitchenProjectedTicket,
  type KitchenTicketSortMode,
  type OrderStatus,
} from '@/services/orders/logic';

const ACTION_TIMEOUT_MS = 15_000;

function playKitchenChime() {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // Audio playback may be blocked prior to gesture
  }
}

function formatTimer(createdAtIso: string, nowMs: number): { text: string; minutes: number } {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(createdAtIso).getTime()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return {
    text: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
    minutes: mins,
  };
}

export function KitchenBoardClient({
  restaurantId,
  authMethod,
  view = 'active',
}: {
  restaurantId: string;
  authMethod: 'SUPABASE' | 'PIN';
  view?: 'active' | 'history';
}) {
  const { toast } = useToast();
  const [stationFilter, setStationFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sortMode, setSortMode] = useState<KitchenTicketSortMode>('oldest');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const deliverNotifications = useNotificationDelivery(playKitchenChime);
  const pendingRef = useRef(new Set<string>());
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());
  const [actionMessage, setActionMessage] = useState('');
  const [focusedTicketId, setFocusedTicketId] = useState<string | null>(null);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const ticketRefs = useRef(new Map<string, HTMLElement>());
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const {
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
    lastUpdatedAt,
    signInRequired,
    connectionMode,
    connectionStatus,
  } = useKitchenQueue({
    restaurantId,
    enableRealtime: authMethod === 'SUPABASE',
    view,
    status: statusFilter,
    stationId: stationFilter,
    search: query,
  });

  const firstPage = data?.pages[0];
  const stations = firstPage?.stations ?? [];
  const overdueThreshold = firstPage?.overdueThresholdMinutes ?? 15;
  const stockAlerts = firstPage?.stockAlerts ?? [];
  const criticalAlerts = firstPage?.notificationEvents?.filter(e => e.type === 'ORDER_DELAYED') ?? [];
  useEffect(() => {
    if (view === 'active' && firstPage?.notificationPreferences) {
      deliverNotifications(firstPage.notificationEvents ?? [], firstPage.notificationPreferences);
    }
  }, [deliverNotifications, firstPage, view]);

  const notify = useCallback(
    (title: string, msg: string | undefined, kind: 'success' | 'error' | 'info') => {
      toast({ title, msg, kind });
      setActionMessage(msg ? `${title}. ${msg}` : title);
    },
    [toast]
  );

  const handleTransition = useCallback(
    async (ticket: KitchenProjectedTicket, nextStatus: OrderStatus) => {
      // The ref, not the state, so two events in one render cannot both send.
      if (pendingRef.current.has(ticket.id)) return;
      const label = ticket.stationTicketId
        ? `${ticket.stationName ?? 'Station'} · Order #${ticket.orderNumber}`
        : `Order #${ticket.orderNumber}`;
      if (!isCurrent) {
        notify(`${label} was not changed`, 'Nothing was sent. Try again once the board is up to date.', 'info');
        return;
      }

      const setPending = (pending: boolean) => {
        if (pending) pendingRef.current.add(ticket.id);
        else pendingRef.current.delete(ticket.id);
        setPendingIds(new Set(pendingRef.current));
      };
      setPending(true);
      let saved = false;
      try {
        const res = await requestJson(
          ticket.stationTicketId
            ? `/api/kitchen/station-tickets/${ticket.stationTicketId}`
            : `/api/orders/${ticket.id}/status`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(ticket.stationTicketId
              ? { expectedStatus: ticket.status, status: nextStatus }
              : { status: nextStatus }),
          },
          ACTION_TIMEOUT_MS
        );
        saved = res.ok;
        if (res.ok) {
          notify(`${label} → ${nextStatus}`, undefined, 'success');
        } else {
          const reason = (res.body as { error?: string } | undefined)?.error;
          if (res.status === 409) {
            notify(`${label} was not changed`, `${reason ?? 'It changed on another screen.'} Loading its latest status.`, 'error');
          } else {
            notify(reason ?? 'Could not update order', undefined, 'error');
          }
        }
      } catch {
        // The request may have been saved even though no answer came back.
        notify(`No answer for ${label}`, 'It may not have been saved. Checking its latest status.', 'error');
      }
      // The ticket stays locked until the board has read its real status.
      await (saved ? refresh(true) : resync());
      setPending(false);
    },
    [isCurrent, notify, refresh, resync]
  );

  const filteredTickets = useMemo(() => {
    const unique = new Map<string, KitchenProjectedTicket>();
    for (const page of data?.pages ?? []) {
      for (const ticket of page.tickets) unique.set(ticket.id, ticket);
    }
    return sortKitchenTickets([...unique.values()], sortMode);
  }, [data, sortMode]);

  const counts = useMemo(() => {
    const map: Record<string, number> = { ALL: filteredTickets.length };
    for (const t of filteredTickets) {
      map[t.status] = (map[t.status] ?? 0) + 1;
    }
    return map;
  }, [filteredTickets]);

  const filterTabs =
    view === 'active'
      ? [
          { key: 'ALL', label: 'All' },
          { key: 'PLACED', label: 'Incoming' },
          { key: 'ACCEPTED', label: 'Accepted' },
          { key: 'PREPARING', label: 'Preparing' },
          { key: 'READY', label: 'Ready' },
        ]
      : [
          { key: 'ALL', label: 'All' },
          { key: 'READY', label: 'Ready' },
          { key: 'SERVED', label: 'Served' },
          { key: 'COMPLETED', label: 'Completed' },
          { key: 'CANCELLED', label: 'Cancelled' },
        ];

  // Keyboard shortcuts (see kds-shortcuts.ts for the rules). Enter only
  // selects the focused ticket; advancing goes through the same
  // handleTransition path as the on-card button, so the status API's
  // validation and role checks still decide.
  useEffect(() => {
    const focusTicketAt = (index: number) => {
      const ticket = filteredTickets[index];
      if (!ticket) return;
      setFocusedTicketId(ticket.id);
      const el = ticketRefs.current.get(ticket.id);
      el?.focus({ preventScroll: true });
      el?.scrollIntoView({ block: 'nearest' });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('[role=dialog]')) return;
      const action = resolveKdsShortcut(event, {
        editable: isEditableTarget(event.target),
        helpOpen: showShortcuts,
      });
      if (!action) return;
      const focusedIndex = filteredTickets.findIndex((t) => t.id === focusedTicketId);
      const focused = focusedIndex >= 0 ? filteredTickets[focusedIndex] : null;

      switch (action.type) {
        case 'move':
          event.preventDefault();
          focusTicketAt(nextFocusIndex(focusedIndex, filteredTickets.length, action.delta));
          break;
        case 'first':
          event.preventDefault();
          focusTicketAt(0);
          break;
        case 'last':
          event.preventDefault();
          focusTicketAt(filteredTickets.length - 1);
          break;
        case 'select':
          // A focused button already handles Enter natively; only claim
          // it when focus is on a ticket card / the board itself.
          if ((event.target as HTMLElement | null)?.tagName === 'BUTTON') return;
          if (focused) {
            event.preventDefault();
            setSelectedTicketId(focused.id);
          }
          break;
        case 'advance':
          if (view === 'active' && focused && canAdvanceTicket(focused, pendingIds.has(focused.id) ? focused.id : null)) {
            event.preventDefault();
            const next = nextKitchenStatus(focused.status);
            if (next) void handleTransition(focused, next);
          }
          break;
        case 'refresh':
          event.preventDefault();
          void refresh();
          break;
        case 'focus-search':
          event.preventDefault();
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
          break;
        case 'toggle-help':
          event.preventDefault();
          setShowShortcuts((open) => !open);
          break;
        case 'close-help':
          event.preventDefault();
          setShowShortcuts(false);
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filteredTickets, focusedTicketId, handleTransition, pendingIds, refresh, showShortcuts, view]);

  return (
    <div className="space-y-5">
      {view === 'active' && criticalAlerts.map(alert => (
        <div key={alert.id} role="alert" className="rounded-lg border border-red-500 bg-red-950 p-3 text-sm text-red-100">{alert.title}</div>
      ))}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">
            {view === 'active' ? 'Live Preparation Queue' : 'Kitchen Ticket History'}
          </h1>
          <p className="text-xs text-[#a1a1a6]">
            {view === 'active'
              ? `Tickets marked overdue after ${overdueThreshold} minutes`
              : 'Recently completed, served, and cancelled kitchen tickets'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowShortcuts((open) => !open)}
            aria-expanded={showShortcuts}
            aria-label="Keyboard shortcuts"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-[#d4d4d8] hover:bg-white/10"
          >
            Shortcuts (?)
          </button>

          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-[#d4d4d8] hover:bg-white/10"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
            Refresh
          </button>
        </div>
      </div>

      <KitchenConnectionBar
        status={connectionStatus}
        isCurrent={isCurrent}
        lastUpdatedAt={lastUpdatedAt}
        realtime={connectionMode}
        signInRequired={signInRequired}
        canChangeOrders={view === 'active'}
      />
      <p className="sr-only" aria-live="polite">{actionMessage}</p>

      {showShortcuts && (
        <div
          role="region"
          aria-label="Keyboard shortcuts"
          className="rounded-xl border border-white/10 bg-[#19191b] px-4 py-3 text-xs text-[#d4d4d8]"
        >
          <p className="mb-2 font-semibold text-white">Keyboard shortcuts</p>
          <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {KDS_SHORTCUT_REFERENCE.map((shortcut) => (
              <li key={shortcut.keys} className="flex items-baseline gap-2">
                <kbd className="min-w-14 rounded bg-white/10 px-1.5 py-0.5 text-center font-mono text-[11px] text-white">
                  {shortcut.keys}
                </kbd>
                <span>{shortcut.action}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[#a1a1a6]">
            Shortcuts pause while you are typing in search or another field.
          </p>
        </div>
      )}

      {stockAlerts.length > 0 && view === 'active' && (
        <div
          role="region"
          aria-label="Low stock alerts"
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 flex flex-wrap items-center gap-3"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" strokeWidth={1.75} />
          <div className="flex flex-wrap gap-2">
            <span className="font-semibold">Stock Alerts:</span>
            {stockAlerts.map((a) => (
              <span key={a.id} className="rounded bg-amber-500/20 px-2 py-0.5">
                {a.title}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {filterTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={statusFilter === tab.key}
              onClick={() => setStatusFilter(tab.key)}
              className={cn(
                'min-h-9 rounded-lg px-3.5 text-xs font-medium transition-colors',
                statusFilter === tab.key
                  ? 'bg-white text-[#171717]'
                  : 'bg-[#19191b] text-[#a1a1a6] border border-white/10 hover:text-white'
              )}
            >
              {tab.label}
              {data && (statusFilter === tab.key || (statusFilter === 'ALL' && !hasNextPage)) &&
                ` (${counts[tab.key] ?? 0}${hasNextPage ? '+' : ''})`}
            </button>
          ))}
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {(stations.length > 0 || stationFilter !== 'ALL') && (
            <select aria-label="Preparation station" value={stationFilter}
              onChange={event=>setStationFilter(event.target.value)}
              className="h-10 max-w-44 rounded-lg border border-white/15 bg-[#19191b] px-2.5 text-xs text-white">
              <option value="ALL">All permitted stations</option>
              {stations.map(station=>(
                <option key={station.id} value={station.id}>
                  {station.name}{station.isActive?'':' (inactive)'}
                </option>
              ))}
            </select>
          )}
          <label htmlFor="kds-sort" className="text-xs font-medium text-[#a1a1a6]">
            Sort
          </label>
          <select
            id="kds-sort"
            aria-label="Sort kitchen tickets"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as KitchenTicketSortMode)}
            className="h-10 rounded-lg border border-white/15 bg-[#19191b] px-2.5 text-xs text-white focus:border-[#c2410c] focus:outline-none"
          >
            <option value="oldest">Oldest first</option>
            <option value="newest">Newest first</option>
            <option value="longest-waiting">Longest waiting (overdue first)</option>
          </select>
        </div>

        <div className="relative w-full sm:w-64">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#737373]"
            strokeWidth={1.75}
          />
          <input
            ref={searchInputRef}
            type="search"
            aria-label="Filter tickets by order number, table, or dish"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Order #, table, or dish..."
            className="h-10 w-full rounded-lg border border-white/15 bg-[#19191b] pl-9 pr-3 text-xs text-white placeholder:text-[#737373] focus:border-[#c2410c] focus:outline-none"
          />
        </div>
      </div>

      {isError && !data && (
        <p role="alert" className="text-sm text-amber-200">
          {connectionStatus === 'reconnecting'
            ? 'Could not load kitchen tickets. Trying again automatically.'
            : 'Could not load kitchen tickets. If you just changed a filter, switch back to see the tickets loaded before the connection dropped.'}
        </p>
      )}
      {isPending || query !== search.trim() ? (
        <div className="rounded-xl border border-white/10 bg-[#19191b] p-12 text-center text-sm text-[#a1a1a6]">
          Loading kitchen queue...
        </div>
      ) : !data ? null : filteredTickets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 bg-[#19191b] p-12 text-center space-y-2">
          <ChefHat className="mx-auto h-8 w-8 text-[#737373]" strokeWidth={1.5} />
          <p className="text-sm font-medium text-white">
            {query || statusFilter !== 'ALL' || stationFilter !== 'ALL'
              ? 'No matching tickets'
              : view === 'history' ? 'No matching ticket history'
              : isCurrent ? 'Kitchen queue is clear' : 'No tickets at the last update'}
          </p>
          <p className="text-xs text-[#a1a1a6]">
            {isCurrent
              ? 'New table orders appear here automatically as customers place them.'
              : 'There may be new orders that this screen has not received yet.'}
          </p>
        </div>
      ) : (
        <div
          className="grid gap-4"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))' }}
        >
          {filteredTickets.map((ticket) => {
            const timer = formatTimer(ticket.createdAt, nowMs);
            const isOverdue =
              view === 'active' &&
              ['PLACED', 'ACCEPTED', 'PREPARING'].includes(ticket.status) &&
              (ticket.isOverdue || timer.minutes >= overdueThreshold);

            const statusBadgeClass =
              ticket.status === 'PLACED'
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                : ticket.status === 'ACCEPTED'
                ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                : ticket.status === 'PREPARING'
                ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                : ticket.status === 'READY'
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : 'bg-white/10 text-[#d4d4d8] border-white/15';

            return (
              <article
                key={ticket.id}
                ref={(el) => {
                  if (el) ticketRefs.current.set(ticket.id, el);
                  else ticketRefs.current.delete(ticket.id);
                }}
                tabIndex={0}
                aria-label={`Order ${ticket.orderNumber}, table ${ticket.tableNumber}, ${ticket.status}`}
                aria-current={selectedTicketId === ticket.id || undefined}
                onFocus={() => setFocusedTicketId(ticket.id)}
                onClick={() => setSelectedTicketId(ticket.id)}
                className={cn(
                  'flex flex-col justify-between rounded-2xl border bg-[#19191b] p-5 transition-colors',
                  'focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c2410c]',
                  selectedTicketId === ticket.id && 'ring-2 ring-[#c2410c]/70',
                  isOverdue ? 'border-red-500/70 ring-1 ring-red-500/30' : 'border-white/10'
                )}
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-2 border-b border-white/10 pb-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xl font-bold text-white">
                          #{ticket.orderNumber}
                        </span>
                        <span className="rounded-md bg-white/10 px-2 py-0.5 text-xs font-semibold text-white">
                          Table {ticket.tableNumber}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#a1a1a6]">
                        {ticket.tableSection || 'Main'} · {formatDateTime(ticket.createdAt)}
                      </p>
                    </div>

                    <div className="flex flex-col items-end gap-1.5">
                      <span
                        className={cn(
                          'rounded-md border px-2 py-0.5 text-[11px] font-semibold',
                          statusBadgeClass
                        )}
                      >
                        {ticket.status}
                      </span>
                      {view === 'active' && (
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 font-mono text-xs font-semibold tabular-nums',
                            isOverdue ? 'text-red-400' : 'text-[#a1a1a6]'
                          )}
                        >
                          <Clock className="h-3.5 w-3.5" strokeWidth={1.75} />
                          {timer.text}
                          {isOverdue && ' OVERDUE'}
                        </span>
                      )}
                    </div>
                  </div>

                  {ticket.stationName && (
                    <div className="inline-flex rounded-full border border-orange-500/30 bg-orange-500/10 px-2 py-1 text-xs font-semibold text-orange-300">
                      {ticket.stationName} · Order-level: {ticket.orderId ? 'station-managed' : 'legacy'}
                    </div>
                  )}
                  <ul className="space-y-2.5">
                    {ticket.items.map((item) => (
                      <li key={item.id} className="rounded-xl bg-white/[0.04] p-3 space-y-1">
                        <div className="flex items-start gap-2.5">
                          <span className="flex h-6 min-w-6 items-center justify-center rounded-md bg-[#c2410c] px-1.5 font-mono text-xs font-bold text-white tabular-nums">
                            {item.quantity}×
                          </span>
                          <p className="text-sm font-semibold text-white leading-snug">
                            {item.itemNameSnapshot}
                          </p>
                        </div>

                        {item.customizationSnapshot.length > 0 && (
                          <div className="flex flex-wrap gap-1 pl-8">
                            {item.customizationSnapshot.map((c, idx) => (
                              <span
                                key={`${c.customizationId}-${idx}`}
                                className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-[#e4e4e7]"
                              >
                                {c.groupName}: {c.name}
                              </span>
                            ))}
                          </div>
                        )}

                        {item.specialInstructions && (
                          <p className="pl-8 text-xs font-medium text-amber-300">
                            Note: {item.specialInstructions}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>

                  {ticket.specialInstructions && (
                    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                      <span className="font-semibold">Order note:</span>{' '}
                      {ticket.specialInstructions}
                    </div>
                  )}
                </div>

                {view === 'active' && (
                  <div className="mt-4 border-t border-white/10 pt-3">
                    {ticket.status === 'PLACED' && (
                      <button
                        type="button"
                        disabled={pendingIds.has(ticket.id)}
                        aria-disabled={!isCurrent || undefined}
                        onClick={() => handleTransition(ticket, 'ACCEPTED')}
                        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-sky-700 px-4 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                      >
                        <Check className="h-4 w-4" strokeWidth={2} />
                        Accept Order
                      </button>
                    )}

                    {ticket.status === 'ACCEPTED' && (
                      <button
                        type="button"
                        disabled={pendingIds.has(ticket.id)}
                        aria-disabled={!isCurrent || undefined}
                        onClick={() => handleTransition(ticket, 'PREPARING')}
                        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#c2410c] px-4 text-sm font-semibold text-white hover:bg-[#ea580c] disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                      >
                        <Flame className="h-4 w-4" strokeWidth={2} />
                        Start Preparing
                      </button>
                    )}

                    {ticket.status === 'PREPARING' && (
                      <button
                        type="button"
                        disabled={pendingIds.has(ticket.id)}
                        aria-disabled={!isCurrent || undefined}
                        onClick={() => handleTransition(ticket, 'READY')}
                        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                      >
                        <Check className="h-4 w-4" strokeWidth={2} />
                        Mark Ready for Pickup
                      </button>
                    )}

                    {ticket.status === 'READY' && (
                      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 py-2.5 text-center text-xs font-medium text-emerald-300">
                        {ticket.stationTicketId && ticket.orderStatus !== 'READY'
                          ? 'Station finished · Waiting for other preparation stations'
                          : `Waiting for floor staff to serve Table ${ticket.tableNumber}`}
                      </div>
                    )}
                  </div>
                )}
                <KitchenTicketPrint ticket={ticket} current={isCurrent} />
              </article>
            );
          })}
        </div>
      )}
      {hasNextPage && query === search.trim() && (
        <div className="flex justify-center">
          <button
            type="button"
            disabled={isFetching || !isCurrent}
            onClick={() => void fetchNextPage()}
            className="min-h-11 rounded-lg border border-white/15 bg-white/5 px-4 text-sm text-white hover:bg-white/10 disabled:opacity-50"
          >
            {isFetchingNextPage ? 'Loading tickets…' : 'Load more tickets'}
          </button>
        </div>
      )}
    </div>
  );
}
