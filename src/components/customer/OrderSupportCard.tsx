'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Card, Select } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { useLocale } from '@/contexts/LocaleContext';
import { useRestaurantRealtime } from '@/hooks/useRestaurantRealtime';
import type { MessageKey } from '@/lib/i18n/messages';
import { formatDateTime } from '@/lib/utils';
import type { CustomerSupportWorkspace } from '@/services/support';
import type { SupportCategory } from '@/services/support/logic';

const newKey = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? `sup-${crypto.randomUUID()}`
    : `sup-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function OrderSupportCard({ orderId, orderStatus }: { orderId: string; orderStatus: string }) {
  const { t } = useLocale();
  const { toast } = useToast();
  const [data, setData] = useState<CustomerSupportWorkspace | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [category, setCategory] = useState<SupportCategory | ''>('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Kept while the report stays the same, so sending again after a lost reply cannot create a second one.
  const attempt = useRef<{ report: string; key: string } | null>(null);
  const url = `/api/customer/orders/${encodeURIComponent(orderId)}/support-requests`;

  const load = useCallback(async () => {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error();
      setData(await res.json());
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [url]);

  // A new order status can change which problems may be reported.
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load, orderStatus]);

  // The support tables are not readable from the browser, so this always polls.
  useRestaurantRealtime({
    channelName: `order-support-${orderId}`,
    tables: [],
    enableRealtime: false,
    pollIntervalMs: 15_000,
    onChange: load,
  });

  const options = data?.reportableCategories ?? [];
  const selected = category && options.includes(category) ? category : (options[0] ?? '');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = description.trim();
    if (!selected || !text) return;
    const report = JSON.stringify([selected, text]);
    if (attempt.current?.report !== report) attempt.current = { report, key: newKey() };
    setSubmitting(true);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: selected, description: text, idempotencyKey: attempt.current.key }),
      });
      if (!res.ok) {
        const title = res.status === 429 ? 'support.tooMany' : res.status === 409 ? 'support.conflict' : 'support.failed';
        toast({ title: t(title), kind: 'error' });
        if (res.status === 409) await load();
        return;
      }
      attempt.current = null;
      setDescription('');
      setCategory('');
      toast({ title: t('support.sent'), kind: 'success' });
      await load();
    } catch {
      toast({ title: t('support.failed'), kind: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  if (!data && !loadFailed) return null;
  if (data && options.length === 0 && data.requests.length === 0) return null;

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h2 className="text-sm font-semibold text-[#171717]">{t('support.title')}</h2>
        <p className="text-xs text-[#525252]">{t('support.intro')}</p>
      </div>
      {loadFailed && (
        <p role="status" className="text-xs text-[#b91c1c]">
          {t('support.loadFailed')}
        </p>
      )}

      {data && data.requests.length > 0 && (
        <section aria-label={t('support.yourReports')} aria-live="polite">
          <ul className="space-y-3">
            {data.requests.map((request) => (
              <li key={request.id} className="space-y-2 rounded-xl border border-[#171717]/10 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-medium text-[#171717]">{t(`support.category.${request.category}`)}</h3>
                  <Badge
                    tone={request.status === 'RESOLVED' ? 'green' : request.status === 'IN_PROGRESS' ? 'blue' : 'amber'}
                  >
                    {t(`support.status.${request.status}`)}
                  </Badge>
                </div>
                <p className="whitespace-pre-wrap break-words text-sm text-[#525252]">{request.description}</p>
                <ol className="space-y-2 border-l-2 border-[#c2410c]/30 pl-3 text-xs">
                  {request.updates.map((update) => (
                    <li key={update.id}>
                      <p className="font-medium text-[#171717]">{t(`support.event.${update.kind}` as MessageKey)}</p>
                      {update.message && (
                        <p className="whitespace-pre-wrap break-words text-[#525252]">{update.message}</p>
                      )}
                      <p className="text-[#525252]">{formatDateTime(update.createdAt)}</p>
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ul>
        </section>
      )}

      {options.length > 0 && (
        <form onSubmit={submit} className="space-y-3">
          <Select
            label={t('support.category')}
            value={selected}
            onChange={(e) => setCategory(e.target.value as SupportCategory)}
          >
            {options.map((option) => (
              <option key={option} value={option}>
                {t(`support.category.${option}`)}
              </option>
            ))}
          </Select>
          <div className="space-y-1.5">
            <label htmlFor="support-description" className="block text-[13px] font-medium text-[#525252]">
              {t('support.description')}
            </label>
            <textarea
              id="support-description"
              required
              rows={3}
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-lg border border-[#171717]/15 p-3 text-sm"
            />
          </div>
          <Button type="submit" size="sm" loading={submitting}>
            {t('support.submit')}
          </Button>
        </form>
      )}
    </Card>
  );
}
