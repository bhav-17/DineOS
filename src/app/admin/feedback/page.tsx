'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { MessageSquare, Star } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Spinner } from '@/components/ui/primitives';
import { formatDateTime } from '@/lib/utils';

interface FeedbackAnalytics {
  count: number;
  averageOverall: number | null;
  averageFood: number | null;
  averageService: number | null;
  averageWaitTime: number | null;
  complaintsCount: number;
  distribution: Record<1 | 2 | 3 | 4 | 5, number>;
}

interface FeedbackRow {
  id: string;
  orderNumber: number;
  customerName: string | null;
  overallRating: number;
  foodRating: number;
  serviceRating: number;
  waitTimeRating: number;
  review: string | null;
  isComplaint: boolean;
  createdAt: string;
}

export default function AdminFeedbackPage() {
  const [loading, setLoading] = useState(true);
  const [analytics, setAnalytics] = useState<FeedbackAnalytics | null>(null);
  const [rows, setRows] = useState<FeedbackRow[]>([]);
  const [complaintsOnly, setComplaintsOnly] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([]);
  const [currentCursor, setCurrentCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [paging, setPaging] = useState(false);

  const loadFeedback = useCallback(async (cursorOverride?: string | null) => {
    setPaging(true);
    try {
      const params = new URLSearchParams();
      if (complaintsOnly) params.set('complaintsOnly', 'true');
      if (from) params.set('from', from);
      if (to) params.set('to', to);
      const activeCursor = cursorOverride !== undefined ? cursorOverride : currentCursor;
      if (activeCursor) params.set('cursor', activeCursor);
      const res = await fetch(`/api/admin/feedback?${params.toString()}`, { cache: 'no-store' });
      const json = await res.json();
      if (res.ok) {
        setAnalytics(json.analytics);
        setRows(json.feedback || []);
        setNextCursor(json.pagination?.nextCursor ?? null);
        setHasMore(Boolean(json.pagination?.hasMore));
      }
    } finally {
      setLoading(false);
      setPaging(false);
    }
  }, [complaintsOnly, from, to, currentCursor]);

  useEffect(() => {
    const t = setTimeout(() => void loadFeedback(), 0);
    return () => clearTimeout(t);
  }, [loadFeedback]);

  if (loading) return <Spinner label="Loading guest feedback..." />;

  const totalCount = analytics?.count || 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Customer feedback</h1>
          <p className="text-sm text-[#525252]">
            Verified post-meal ratings, complaints, and category averages
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-[#525252]">
            <input
              type="checkbox"
              checked={complaintsOnly}
              onChange={(e) => {
                setCursorStack([]);
                setCurrentCursor(null);
                setComplaintsOnly(e.target.checked);
              }}
              className="h-4 w-4 accent-[#c2410c]"
            />
            Complaints only
          </label>
          <input
            type="date"
            aria-label="From date"
            value={from}
            onChange={(e) => {
              setCursorStack([]);
              setCurrentCursor(null);
              setFrom(e.target.value);
            }}
            className="h-9 rounded-lg border border-[#171717]/15 px-2.5 text-xs"
          />
          <input
            type="date"
            aria-label="To date"
            value={to}
            onChange={(e) => {
              setCursorStack([]);
              setCurrentCursor(null);
              setTo(e.target.value);
            }}
            className="h-9 rounded-lg border border-[#171717]/15 px-2.5 text-xs"
          />
          <Button size="sm" variant="outline" onClick={() => void loadFeedback()}>
            Filter
          </Button>
        </div>
      </div>

      {analytics && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card className="p-5">
            <p className="text-xs text-[#737373]">Overall rating</p>
            <p className="mt-1 text-2xl font-semibold text-[#171717] flex items-center gap-1.5">
              {analytics.averageOverall ?? '—'}
              <Star className="h-5 w-5 text-[#c2410c] fill-[#c2410c]" />
            </p>
            <p className="text-xs text-[#525252] mt-1">{analytics.count} review(s)</p>
          </Card>
          <Card className="p-5">
            <p className="text-xs text-[#737373]">Food quality</p>
            <p className="mt-1 text-2xl font-semibold text-[#171717]">
              {analytics.averageFood ?? '—'} / 5
            </p>
          </Card>
          <Card className="p-5">
            <p className="text-xs text-[#737373]">Service &amp; wait time</p>
            <p className="mt-1 text-2xl font-semibold text-[#171717]">
              {analytics.averageService ?? '—'} / {analytics.averageWaitTime ?? '—'}
            </p>
          </Card>
          <Card className="p-5">
            <p className="text-xs text-[#737373]">Rating distribution</p>
            <div className="mt-2 space-y-1">
              {([5, 4, 3, 2, 1] as const).map((star) => {
                const count = analytics.distribution[star] || 0;
                const pct = totalCount > 0 ? Math.round((count / totalCount) * 100) : 0;
                return (
                  <div key={star} className="flex items-center gap-2 text-[11px]">
                    <span className="w-6 font-mono">{star}★</span>
                    <div className="h-1.5 flex-1 rounded-full bg-[#f4f4f5] overflow-hidden">
                      <div className="h-full bg-[#c2410c]" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="w-5 text-right font-mono text-[#737373]">{count}</span>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      )}

      {rows.length === 0 ? (
        <EmptyState
          icon={<MessageSquare className="h-8 w-8" strokeWidth={1.5} />}
          title="No feedback submissions yet"
          subtitle="Reviews appear after diners rate served or completed orders."
        />
      ) : (
        <div className="grid gap-3">
          {rows.map((fb) => (
            <Card key={fb.id} className="p-5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge tone={fb.overallRating >= 4 ? 'green' : fb.overallRating <= 2 ? 'red' : 'amber'}>
                    {fb.overallRating} / 5 ★
                  </Badge>
                  <span className="text-xs font-mono text-[#525252]">Order #{fb.orderNumber}</span>
                  {fb.isComplaint && <Badge tone="red">Complaint</Badge>}
                </div>
                <span className="text-xs text-[#737373]">
                  {fb.customerName || 'Guest Diner'} · {formatDateTime(fb.createdAt)}
                </span>
              </div>
              {fb.review && <p className="text-sm text-[#171717]">{fb.review}</p>}
              <p className="text-xs text-[#737373]">
                Food: {fb.foodRating}/5 · Service: {fb.serviceRating}/5 · Wait time:{' '}
                {fb.waitTimeRating}/5
              </p>
            </Card>
          ))}
        </div>
      )}
      {(cursorStack.length > 0 || hasMore) && (
        <div className="flex items-center justify-between pt-2">
          <button
            type="button"
            disabled={cursorStack.length === 0 || paging}
            onClick={() => {
              const prevCursor = cursorStack[cursorStack.length - 1] ?? null;
              setCursorStack((s) => s.slice(0, -1));
              setCurrentCursor(prevCursor);
              void loadFeedback(prevCursor);
            }}
            className="rounded-lg border border-[#171717]/15 bg-white px-3 py-1.5 text-xs font-medium text-[#171717] disabled:opacity-40"
          >
            Previous
          </button>
          <span className="text-xs text-[#737373]">Page {cursorStack.length + 1}</span>
          <button
            type="button"
            disabled={!hasMore || !nextCursor || paging}
            onClick={() => {
              if (!nextCursor) return;
              setCursorStack((s) => [...s, currentCursor]);
              setCurrentCursor(nextCursor);
              void loadFeedback(nextCursor);
            }}
            className="rounded-lg border border-[#171717]/15 bg-white px-3 py-1.5 text-xs font-medium text-[#171717] disabled:opacity-40"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
