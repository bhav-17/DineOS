'use client';

import React, { useEffect, useState } from 'react';
import { Award, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, Card, Spinner } from '@/components/ui/primitives';

interface LoyaltyLedgerItem {
  id: string;
  transactionType: 'earn' | 'redeem' | 'adjustment' | 'refund_reversal';
  pointsDelta: number;
  description: string;
  orderId: string | null;
  createdAt: string;
}

interface LoyaltySummaryResponse {
  program: {
    isEnabled: boolean;
    pointValuePaise: number;
    minRedeemPoints: number;
  };
  balance: number;
  ledger: {
    entries: LoyaltyLedgerItem[];
    total: number;
    page: number;
    pageSize: number;
  };
}

export function CustomerLoyaltyCard() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<LoyaltySummaryResponse | null>(null);
  const [page, setPage] = useState(1);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch(`/api/customer/loyalty?page=${page}&pageSize=10`, { cache: 'no-store' })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json?.error || 'Unable to load loyalty points');
        }
        return json as LoyaltySummaryResponse;
      })
      .then((json) => {
        if (active) {
          setData(json);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load loyalty points');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [page]);

  if (loading && !data) {
    return (
      <Card className="flex items-center justify-center p-6">
        <Spinner />
      </Card>
    );
  }

  if (error) {
    return (
      <Card className="p-4 text-sm text-neutral-600">
        {error}
      </Card>
    );
  }

  if (!data) return null;

  const totalPages = Math.max(1, Math.ceil(data.ledger.total / data.ledger.pageSize));

  return (
    <Card className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Award className="h-5 w-5 text-amber-500" />
          <div>
            <h2 className="text-base font-semibold text-neutral-900">Loyalty Points</h2>
            <p className="text-xs text-neutral-500">
              {data.program.isEnabled ? 'Programme active' : 'Programme currently paused'}
            </p>
          </div>
        </div>
        <div className="text-right">
          <p className="text-2xl font-bold text-neutral-900">{data.balance}</p>
          <p className="text-xs text-neutral-500">Available points</p>
        </div>
      </div>

      {data.ledger.entries.length === 0 ? (
        <p className="text-sm text-neutral-500">No loyalty transactions yet.</p>
      ) : (
        <div className="divide-y divide-neutral-100">
          {data.ledger.entries.map((entry) => (
            <div key={entry.id} className="flex items-center justify-between py-2.5 text-sm">
              <div>
                <p className="font-medium text-neutral-800">{entry.description || entry.transactionType}</p>
                <p className="text-xs text-neutral-500">
                  {new Date(entry.createdAt).toLocaleString()} · {entry.transactionType.replace('_', ' ')}
                </p>
              </div>
              <span
                className={
                  entry.pointsDelta >= 0
                    ? 'font-semibold text-emerald-600'
                    : 'font-semibold text-rose-600'
                }
              >
                {entry.pointsDelta >= 0 ? `+${entry.pointsDelta}` : entry.pointsDelta}
              </span>
            </div>
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-2 text-xs text-neutral-600">
          <span>
            Page {data.ledger.page} of {totalPages}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
