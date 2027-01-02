'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input, Modal, Select, Spinner } from '@/components/ui/primitives';
import { requestJson } from '@/lib/http/request-json';
import { formatDateTime, formatINR, toPaise } from '@/lib/utils';
import {
  RECOVERY_CATEGORIES, RECOVERY_CATEGORY_LABELS, type RecoveryHistory, type RecoveryRecord,
} from '@/services/service-recovery/logic';

const endpoint = '/api/admin/service-recovery';

async function request(path: string, options: RequestInit) {
  const { ok, body } = await requestJson(endpoint + path, { ...options, cache: 'no-store' }, 15000).catch(() => {
    throw new Error('Connection interrupted. Please try again.');
  });
  if (!ok || !body) {
    throw new Error((body as { error?: string })?.error || 'Could not reach the service recovery records.');
  }
  return body;
}

function CreateForm({ memberId, onSaved }: { memberId: string; onSaved: () => void }) {
  // One key per opened form, so sending it again cannot create a second record.
  const [idempotencyKey] = useState(() => `rec-${crypto.randomUUID()}`);
  const create = useMutation({
    mutationFn: (form: FormData) => request('', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Recovery-Member': memberId },
      body: JSON.stringify({
        orderNumber: Number(form.get('orderNumber')),
        linkFeedback: form.has('linkFeedback'),
        category: form.get('category'),
        reason: form.get('reason'),
        details: form.get('details'),
        valuePaise: form.get('value') ? toPaise(Number(form.get('value'))) : undefined,
        idempotencyKey,
      }),
    }),
    onSuccess: onSaved,
  });
  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      if (!create.isPending) create.mutate(new FormData(event.currentTarget));
    }}>
      <Input name="orderNumber" label="Order number" type="number" min={1} step={1} required />
      <label className="flex items-center gap-2 text-sm text-[#525252]">
        <input type="checkbox" name="linkFeedback" className="h-4 w-4 accent-[#c2410c]" />
        Link this order&apos;s feedback
      </label>
      <Select name="category" label="Category">
        {RECOVERY_CATEGORIES.map((c) => <option key={c} value={c}>{RECOVERY_CATEGORY_LABELS[c]}</option>)}
      </Select>
      <Input name="reason" label="Reason" maxLength={300} required placeholder="What went wrong?" />
      <div className="space-y-1.5">
        <label htmlFor="recovery-details" className="block text-[13px] font-medium text-[#525252]">Details</label>
        <textarea
          id="recovery-details" name="details" rows={3} maxLength={1000} required
          aria-describedby="recovery-details-hint" placeholder="What did you offer?"
          className="w-full rounded-lg border border-[#171717]/15 px-3 py-2 text-sm placeholder:text-[#737373] focus:border-[#c2410c] focus:outline-none focus:ring-2 focus:ring-[#c2410c]/15"
        />
        <p id="recovery-details-hint" className="text-xs text-[#525252]">
          Do not enter customer names, phone numbers or other personal details.
        </p>
      </div>
      <Input name="value" label="Value in ₹ (optional)" type="number" min={0.01} step={0.01}
        hint="For information only. Nothing is refunded or paid." />
      {create.error && <p role="alert" className="text-sm text-red-700">{create.error.message}</p>}
      <Button type="submit" className="w-full" loading={create.isPending}>Save record</Button>
    </form>
  );
}

function CancelForm({ record, onSaved }: { record: RecoveryRecord; onSaved: () => void }) {
  const cancel = useMutation({
    mutationFn: (form: FormData) => request(`/${record.id}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: form.get('reason') }),
    }),
    onSuccess: onSaved,
  });
  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      if (!cancel.isPending) cancel.mutate(new FormData(event.currentTarget));
    }}>
      <p className="text-sm">{RECOVERY_CATEGORY_LABELS[record.category]} · Order #{record.orderNumber}</p>
      <Input name="reason" label="Reason for cancelling" maxLength={300} required />
      {cancel.error && <p role="alert" className="text-sm text-red-700">{cancel.error.message}</p>}
      <Button type="submit" variant="danger" className="w-full" loading={cancel.isPending}>Cancel this record</Button>
    </form>
  );
}

function RecordRow({ record, onCancel }: { record: RecoveryRecord; onCancel: () => void }) {
  return (
    <li className="space-y-2 p-4 sm:p-5 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{RECOVERY_CATEGORY_LABELS[record.category]}</span>
        <Badge tone={record.status === 'ACTIVE' ? 'green' : 'neutral'}>
          {record.status === 'ACTIVE' ? 'Active' : 'Cancelled'}
        </Badge>
        <span className="text-xs text-[#525252]">
          Order #{record.orderNumber}
          {record.feedbackRating !== null && ` · Feedback ${record.feedbackRating}/5`}
          {record.valuePaise !== null && ` · Worth ${formatINR(record.valuePaise)}`}
        </span>
      </div>
      <p className="text-sm">{record.reason}</p>
      <p className="whitespace-pre-wrap text-sm text-[#525252]">{record.details}</p>
      <div className="flex flex-wrap items-end justify-between gap-2 text-xs text-[#525252]">
        <div>
          <p>Recorded by {record.createdBy || 'Staff member'} · {formatDateTime(record.createdAt)}</p>
          {record.cancelledAt && (
            <p>
              Cancelled by {record.cancelledBy || 'Staff member'} · {formatDateTime(record.cancelledAt)}: {record.cancelReason}
            </p>
          )}
        </div>
        {record.status === 'ACTIVE' && (
          <Button variant="outline" size="sm" onClick={onCancel}>
            Cancel record<span className="sr-only"> for order #{record.orderNumber}</span>
          </Button>
        )}
      </div>
    </li>
  );
}

export function ServiceRecoveryBoard({ memberId }: { memberId: string }) {
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState<RecoveryRecord | null>(null);
  const [message, setMessage] = useState('');
  const queryKey = ['service-recovery', memberId];
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...queryKey, page],
    queryFn: async ({ signal }) => await request(`?page=${page}`, { signal }) as RecoveryHistory,
  });
  // Also runs when a dialog closes after a failure, because the record may have changed.
  const close = (saved = '') => {
    setCreating(false);
    setCancelling(null);
    setMessage(saved);
    void client.invalidateQueries({ queryKey });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Service recovery</h1>
          <p className="text-sm text-[#525252]">Goodwill gestures made after a service problem</p>
        </div>
        <Button onClick={() => { setMessage(''); setCreating(true); }}>
          <Plus size={16} aria-hidden /> New record
        </Button>
      </div>
      <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <strong>A record does not refund or pay anything.</strong> It is a note for your team. Make real refunds in Payments.
      </p>
      <div role="status" className="text-sm text-emerald-800 empty:hidden">{message}</div>
      <section className="space-y-3" aria-label="Recovery history" aria-busy={isFetching}>
        {error ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-red-700">{error.message}</p>
            <Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
          </div>
        ) : !data ? <Spinner label="Loading records..." />
          : !data.records.length ? <EmptyState title="No service recovery records here" />
          : (
            <Card>
              <ul className="divide-y divide-black/10">
                {data.records.map((record) => (
                  <RecordRow key={record.id} record={record} onCancel={() => { setMessage(''); setCancelling(record); }} />
                ))}
              </ul>
            </Card>
          )}
        {(page > 1 || data?.hasMore) && (
          <div className="flex items-center justify-between gap-3 text-sm">
            <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</Button>
            Page {page}
            <Button variant="outline" disabled={!data?.hasMore} onClick={() => setPage(page + 1)}>Older</Button>
          </div>
        )}
      </section>
      <Modal isOpen={creating} title="New service recovery record"
        description="This does not refund or pay anything." onClose={() => close()}>
        <CreateForm memberId={memberId} onSaved={() => { setPage(1); close('Record saved.'); }} />
      </Modal>
      <Modal isOpen={cancelling !== null} title="Cancel this record?"
        description="It stays in the history, marked as cancelled. This cannot be undone." onClose={() => close()}>
        {cancelling && <CancelForm record={cancelling} onSaved={() => close('Record cancelled.')} />}
      </Modal>
    </div>
  );
}
