'use client';

import { useEffect, useState } from 'react';
import { Button, Card } from '@/components/ui/primitives';
import { restaurantLocalInput, type BookingKind } from '@/services/reservations/logic';

type History = {
  timezone: string; total: number; page: number; pageSize: number;
  noShows: Array<{
    id: string; kind: BookingKind; guestName: string; partySize: number; startsAt: string;
    recordedAt: string | null; recordedBy: string | null;
  }>;
};

export function NoShowHistory({ refreshKey }: { refreshKey: number }) {
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const res = await fetch('/api/staff/bookings/no-shows?page=' + page, {
          cache: 'no-store', signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Unable to load no-show history.');
        setHistory(data);
        setError('');
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Unable to load no-show history.');
      }
    }
    void load();
    return () => controller.abort();
  }, [page, refreshKey, attempt]);

  const pages = history ? Math.max(1, Math.ceil(history.total / history.pageSize)) : 1;
  const local = (value: string) => restaurantLocalInput(value, history?.timezone ?? 'UTC').replace('T', ' ');

  return (
    <section aria-label="No-show history" className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">No-show history{history ? ` (${history.total})` : ''}</h2>
        <p className="text-xs text-neutral-600">All dates, latest first. Visible to floor staff only.</p>
      </div>
      {error ? <p role="alert">{error} <Button variant="outline" onClick={() => setAttempt(a => a + 1)}>Retry</Button></p>
        : !history ? <p>Loading no-show history…</p>
        : history.total === 0 ? <Card className="p-4 text-sm text-neutral-600">No no-shows recorded.</Card>
        : <Card className="space-y-3 p-4">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Bookings marked as no-show</caption>
              <thead><tr>{['Guest', 'Booked for', 'Type', 'Recorded'].map(h =>
                <th key={h} scope="col" className="py-2 pr-4 text-xs text-neutral-600">{h}</th>)}</tr></thead>
              <tbody>{history.noShows.map(n => <tr key={n.id} className="border-t border-[#171717]/10">
                <th scope="row" className="py-2 pr-4 font-medium">{n.guestName} · {n.partySize} guests</th>
                <td className="py-2 pr-4">{local(n.startsAt)}</td>
                <td className="py-2 pr-4">{n.kind === 'WAITLIST' ? 'Waitlist' : 'Reservation'}</td>
                <td className="py-2">{n.recordedAt ? `${local(n.recordedAt)} by ${n.recordedBy ?? 'unknown staff'}` : 'Not recorded'}</td>
              </tr>)}</tbody>
            </table>
          </div>
          {(pages > 1 || page > 1) && <div className="flex items-center gap-3">
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</Button>
            <span className="text-sm">Page {page} of {pages}</span>
            <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Next</Button>
          </div>}
        </Card>}
    </section>
  );
}
