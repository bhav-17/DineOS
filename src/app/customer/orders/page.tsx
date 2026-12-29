'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ClipboardList, RefreshCw } from 'lucide-react';
import { Badge, Card, EmptyState, Spinner } from '@/components/ui/primitives';
import { useRestaurantRealtime } from '@/hooks/useRestaurantRealtime';
import { useLocale } from '@/contexts/LocaleContext';
import { formatDateTime, formatINR } from '@/lib/utils';
import { dedupeAndSortCustomerOrders, type OrderStatus } from '@/services/orders/logic';

interface CustomerOrderRow {
  id: string;
  restaurantName: string;
  tableNumber: string | null;
  tableSessionId: string | null;
  orderNumber: number;
  status: OrderStatus;
  totalAmountPaise: number;
  paymentStatus: string;
  createdAt: string;
  items: Array<{
    id: string;
    itemNameSnapshot: string;
    quantity: number;
  }>;
}

interface CustomerOrdersResponse {
  orders?: CustomerOrderRow[];
  activeSessionId?: string | null;
  nextCursor?: string | null;
  hasMore?: boolean;
}

function statusTone(status: OrderStatus) {
  if (status === 'CANCELLED') return 'red';
  if (status === 'READY' || status === 'SERVED' || status === 'COMPLETED') return 'green';
  if (status === 'PREPARING' || status === 'ACCEPTED') return 'blue';
  return 'amber';
}

export default function CustomerOrdersPage() {
  const { t } = useLocale();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [orders, setOrders] = useState<CustomerOrderRow[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadedPages, setLoadedPages] = useState(1);

  const loadedPagesRef = useRef(1);
  const requestSeqRef = useRef(0);

  const fetchPage = useCallback(async (cursor?: string | null): Promise<CustomerOrdersResponse | null> => {
    const params = new URLSearchParams();
    if (cursor) {
      params.set('cursor', cursor);
    }
    const qs = params.toString();
    const res = await fetch(qs ? `/api/customer/orders?${qs}` : '/api/customer/orders', {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as CustomerOrdersResponse;
  }, []);

  const refreshLoadedPages = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    const targetPages = Math.max(1, loadedPagesRef.current);
    try {
      let cursor: string | null = null;
      let latestSessionId: string | null = null;
      let latestCursor: string | null = null;
      let latestHasMore = false;
      let fetchedCount = 0;
      const collected: CustomerOrderRow[] = [];

      // Rebuild currently loaded pages from page 1 with fresh cursors so live
      // refreshes never collapse an expanded history back to the first page.
      for (let page = 0; page < targetPages; page += 1) {
        const json = await fetchPage(cursor);
        if (seq !== requestSeqRef.current) return;
        if (!json) return;

        collected.push(...(json.orders ?? []));
        latestSessionId = json.activeSessionId ?? null;
        latestCursor = json.nextCursor ?? null;
        latestHasMore = Boolean(json.hasMore && json.nextCursor);
        fetchedCount += 1;

        if (!latestHasMore) break;
        cursor = latestCursor;
      }

      if (seq !== requestSeqRef.current) return;
      loadedPagesRef.current = Math.max(1, fetchedCount);
      setLoadedPages(loadedPagesRef.current);
      setOrders(dedupeAndSortCustomerOrders(collected));
      setActiveSessionId(latestSessionId);
      setNextCursor(latestCursor);
      setHasMore(latestHasMore);
      setLoadMoreError(null);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [fetchPage]);

  const handleLoadMore = useCallback(async () => {
    if (loadingMore || !hasMore || !nextCursor) return;
    const seq = ++requestSeqRef.current;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const json = await fetchPage(nextCursor);
      if (seq !== requestSeqRef.current) return;
      if (!json) {
        setLoadMoreError(t('orders.loadMoreFailed'));
        return;
      }
      const nextOrders = json.orders ?? [];
      setOrders((prev) => dedupeAndSortCustomerOrders([...prev, ...nextOrders]));
      setActiveSessionId(json.activeSessionId ?? null);
      const updatedHasMore = Boolean(json.hasMore && json.nextCursor);
      setNextCursor(updatedHasMore ? (json.nextCursor ?? null) : null);
      setHasMore(updatedHasMore);
      loadedPagesRef.current += 1;
      setLoadedPages(loadedPagesRef.current);
    } catch {
      if (seq === requestSeqRef.current) {
        setLoadMoreError(t('orders.loadMoreFailed'));
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoadingMore(false);
      }
    }
  }, [fetchPage, hasMore, loadingMore, nextCursor, t]);

  useEffect(() => {
    void refreshLoadedPages();
  }, [refreshLoadedPages]);

  useRestaurantRealtime({
    channelName: `customer-orders-${activeSessionId || 'user'}`,
    tables: ['orders'],
    filter: activeSessionId ? `table_session_id=eq.${activeSessionId}` : undefined,
    enabled: Boolean(activeSessionId),
    pollIntervalMs: 8000,
    onChange: refreshLoadedPages,
  });

  if (loading) return <Spinner label={t('orders.loading')} />;

  if (orders.length === 0) {
    return (
      <EmptyState
        icon={<ClipboardList className="h-8 w-8" strokeWidth={1.5} />}
        title={t('orders.empty')}
        subtitle={t('orders.emptyDescription')}
        action={
          <Link
            href="/customer/menu"
            className="inline-flex min-h-10 items-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white"
          >
            {t("common.browseMenu")}
          </Link>
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-tight text-[#1f1b16]">{t('orders.title')}</h1>
          <p className="text-xs text-[#5e554a]">
            {t("orders.subtitle")}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshLoadedPages()}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#171717]/12 bg-white px-3 text-xs font-medium text-[#525252] hover:bg-[#fafafa]"
        >
          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
          {t("common.refresh")}
        </button>
      </div>

      <div className="grid gap-4">
        {orders.map((order) => (
          <Link key={order.id} href={`/customer/orders/${order.id}`} className="block">
            <Card className="p-5 hover:border-[#c2410c]/40 transition-colors">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-[#171717]">
                      {t('orders.orderNumber', { number: order.orderNumber })}
                    </span>
                    <Badge tone={statusTone(order.status)}>
                      {t(`status.${order.status}`)}
                    </Badge>
                    <Badge tone={order.paymentStatus === 'SUCCESS' ? 'green' : 'amber'}>
                      {order.paymentStatus === 'SUCCESS' ? t('orders.paid') : t('orders.payment', { status: order.paymentStatus })}
                    </Badge>
                  </div>
                  <p className="text-xs text-[#525252]">
                    {order.restaurantName}
                    {order.tableNumber ? ` · ${t('common.table', { number: order.tableNumber })}` : ''} ·{' '}
                    {formatDateTime(order.createdAt)}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-semibold tabular-nums text-[#171717]">
                    {formatINR(order.totalAmountPaise)}
                  </span>
                  <ArrowRight className="h-4 w-4 text-[#737373]" strokeWidth={1.75} />
                </div>
              </div>

              <div className="mt-3 flex flex-wrap gap-1.5 text-xs text-[#525252]">
                {order.items.map((item) => (
                  <span
                    key={item.id}
                    className="rounded-md bg-[#f4f4f5] px-2 py-0.5 text-[11px] font-medium"
                  >
                    {item.quantity}× {item.itemNameSnapshot}
                  </span>
                ))}
              </div>
            </Card>
          </Link>
        ))}
      </div>

      {loadMoreError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800"
        >
          <span>{loadMoreError}</span>
          <button
            type="button"
            onClick={() => void handleLoadMore()}
            disabled={loadingMore}
            className="inline-flex min-h-8 items-center rounded-md border border-red-300 bg-white px-3 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
          >
            {t('orders.retry')}
          </button>
        </div>
      ) : null}

      {hasMore ? (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            onClick={() => void handleLoadMore()}
            disabled={loadingMore}
            className="inline-flex min-h-10 items-center justify-center rounded-lg border border-[#171717]/15 bg-white px-5 text-xs font-medium text-[#1f1b16] hover:bg-[#fafafa] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c2410c]/40 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loadingMore ? t('orders.loadingMore') : t('orders.loadMore')}
          </button>
        </div>
      ) : loadedPages > 1 ? (
        <p className="text-center text-xs text-[#5e554a]">{t('orders.allLoaded')}</p>
      ) : null}
    </div>
  );
}
