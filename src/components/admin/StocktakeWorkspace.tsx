'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ClipboardList } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input, Modal, Select, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { formatDateTime, formatINR } from '@/lib/utils';
import type { StocktakeAction } from '@/lib/validations/schemas';
import {
  STOCKTAKE_STATUS_LABELS,
  summariseStocktake,
  type StocktakeDetail,
  type StocktakeLine,
  type StocktakeStatus,
  type StocktakeSummary,
} from '@/services/inventory/stocktake-logic';

const API = '/api/admin/inventory/stocktakes';
const STATUS_TONE: Record<StocktakeStatus, 'amber' | 'blue' | 'green' | 'neutral'> = {
  DRAFT: 'amber',
  SUBMITTED: 'blue',
  POSTED: 'green',
  CANCELLED: 'neutral',
};
const isOpen = (status: StocktakeStatus) => status === 'DRAFT' || status === 'SUBMITTED';

class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(url: string, init?: { method: string; body: unknown }): Promise<T> {
  const res = await fetch(
    url,
    init
      ? { method: init.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) }
      : { cache: 'no-store' }
  ).catch(() => {
    throw new RequestError('No connection. Check the network and try again.', 0);
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw new RequestError(json?.error || 'Something went wrong. Try again.', res.status);
  return json;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Try again.');
const quantity = (value: number, unit: string) => `${Number(value.toFixed(3))} ${unit}`;
const signed = (value: number, unit: string) => `${value > 0 ? '+' : ''}${quantity(value, unit)}`;
const signedINR = (paise: number) => `${paise > 0 ? '+' : paise < 0 ? '−' : ''}${formatINR(Math.abs(paise))}`;

function StartForm({ onStarted }: { onStarted: (id: string) => void }) {
  const { toast } = useToast();
  const [scope, setScope] = useState<'ALL' | 'SELECTED'>('ALL');
  const [ingredients, setIngredients] = useState<Array<{ id: string; name: string; unit: string }> | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  // Kept across retries of the same form, so a lost answer cannot start a second stocktake.
  const requestId = useRef<string | null>(null);

  const chooseSelected = async () => {
    requestId.current = null;
    setScope('SELECTED');
    if (ingredients) return;
    try {
      const data = await request<{
        ingredients: Array<{ id: string; name: string; unit: string; isActive: boolean }>;
      }>('/api/admin/inventory');
      setIngredients(data.ingredients.filter((i) => i.isActive).sort((a, b) => a.name.localeCompare(b.name)));
    } catch (error) {
      setScope('ALL');
      toast({ title: messageOf(error), kind: 'error' });
    }
  };

  const toggle = (id: string) => {
    requestId.current = null;
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    requestId.current ??= crypto.randomUUID();
    try {
      const { id } = await request<{ id: string }>(API, {
        method: 'POST',
        body: {
          requestId: requestId.current,
          ...(scope === 'SELECTED' ? { ingredientIds: [...selected] } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        },
      });
      onStarted(id);
    } catch (error) {
      toast({ title: messageOf(error), kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-4">
      <form onSubmit={(e) => void start(e)} className="space-y-4">
        <h2 className="text-base font-semibold text-[#171717]">Start a stocktake</h2>
        <fieldset className="space-y-2 text-sm text-[#171717]">
          <legend className="mb-1 text-[13px] font-medium text-[#525252]">What are you counting?</legend>
          <label className="flex min-h-9 items-center gap-2">
            <input
              type="radio"
              name="scope"
              checked={scope === 'ALL'}
              onChange={() => {
                requestId.current = null;
                setScope('ALL');
              }}
            />
            All active ingredients
          </label>
          <label className="flex min-h-9 items-center gap-2">
            <input type="radio" name="scope" checked={scope === 'SELECTED'} onChange={() => void chooseSelected()} />
            Only the ingredients I choose
          </label>
        </fieldset>
        {scope === 'SELECTED' &&
          (ingredients ? (
            <fieldset className="grid max-h-64 gap-x-4 overflow-y-auto rounded-lg border border-[#171717]/10 p-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
              <legend className="px-1 text-[13px] font-medium text-[#525252]">Ingredients ({selected.size} chosen)</legend>
              {ingredients.map((ingredient) => (
                <label key={ingredient.id} className="flex min-h-9 items-center gap-2">
                  <input type="checkbox" checked={selected.has(ingredient.id)} onChange={() => toggle(ingredient.id)} />
                  {ingredient.name} ({ingredient.unit})
                </label>
              ))}
            </fieldset>
          ) : (
            <p role="status" className="text-sm text-[#525252]">Loading ingredients…</p>
          ))}
        <Input
          label="Notes (optional)"
          value={notes}
          maxLength={500}
          placeholder="Month-end count, cold room only"
          onChange={(e) => {
            requestId.current = null;
            setNotes(e.target.value);
          }}
        />
        <Button type="submit" loading={busy} disabled={scope === 'SELECTED' && selected.size === 0}>
          Start counting
        </Button>
      </form>
    </Card>
  );
}

interface Edit {
  count?: string;
  note?: string;
}

/** The count to send, null to clear it, or an error to show. */
function parseCount(text: string): { value: number | null } | { error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { value: null };
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(trimmed)) return { error: 'Enter 0 or more, with up to three decimals.' };
  return { value: Number(trimmed) };
}

function LineRow({
  line,
  edit,
  editable,
  onEdit,
  onSave,
}: {
  line: StocktakeLine;
  edit: Edit | undefined;
  editable: boolean;
  onEdit: (edit: Edit) => void;
  onSave: () => void;
}) {
  const name = `${line.ingredientName} (${line.unit})`;
  const parsed = edit?.count === undefined ? null : parseCount(edit.count);
  const variance = line.varianceQuantity;
  return (
    <li className="space-y-2 p-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)] sm:items-start">
        <div className="min-w-0">
          <h3 className="break-words text-sm font-semibold text-[#171717]">{line.ingredientName}</h3>
          <p className="text-xs text-[#525252]">Expected {quantity(line.expectedQuantity, line.unit)}</p>
          {line.expectedQuantity !== line.snapshotQuantity && (
            <p className="text-xs text-[#525252]">
              Was {quantity(line.snapshotQuantity, line.unit)} at the start; stock moved before the count.
            </p>
          )}
          {line.countedAt && (
            <p className="text-xs text-[#525252]">
              Counted by {line.countedByName ?? 'a team member'} · {formatDateTime(line.countedAt)}
            </p>
          )}
        </div>
        {editable ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-1">
            <Input
              aria-label={`Counted ${name}`}
              placeholder={`Counted ${line.unit}`}
              inputMode="decimal"
              autoComplete="off"
              value={edit?.count ?? line.countedQuantity?.toString() ?? ''}
              error={parsed && 'error' in parsed ? parsed.error : undefined}
              onChange={(e) => onEdit({ ...edit, count: e.target.value })}
              onBlur={onSave}
            />
            <Input
              aria-label={`Note for ${name}`}
              placeholder="Note"
              maxLength={300}
              value={edit?.note ?? line.note ?? ''}
              onChange={(e) => onEdit({ ...edit, note: e.target.value })}
              onBlur={onSave}
            />
          </div>
        ) : (
          <div className="text-sm text-[#171717]">
            {line.countedQuantity === null ? 'Not counted' : `Counted ${quantity(line.countedQuantity, line.unit)}`}
            {line.note && <p className="break-words text-xs text-[#525252]">{line.note}</p>}
          </div>
        )}
        <div className="space-y-1 text-sm">
          {edit ? (
            <p className="text-xs text-[#525252]">Not saved yet</p>
          ) : variance === null ? (
            <p className="text-xs text-[#525252]">{editable ? 'Waiting for a count' : 'Stock left unchanged'}</p>
          ) : variance === 0 ? (
            <p className="font-medium text-emerald-700">Matches</p>
          ) : (
            <>
              <p className={`font-medium ${variance < 0 ? 'text-red-700' : 'text-sky-700'}`}>
                {signed(variance, line.unit)} · {signedINR(line.varianceCostPaise ?? 0)}
              </p>
              {line.isMaterial && <Badge tone="amber">Large difference</Badge>}
            </>
          )}
          {!edit && !!line.movedSinceCount && (
            <p className="text-xs text-[#525252]">
              {signed(line.movedSinceCount, line.unit)} since the count. This is kept when you post.
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

function StocktakeView({ initial, onClosed }: { initial: StocktakeDetail; onClosed: () => void }) {
  const { toast } = useToast();
  const [stocktake, setStocktake] = useState(initial);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<'ALL' | 'UNCOUNTED' | 'DIFFERENT'>('ALL');
  const [dialog, setDialog] = useState<'POST' | 'CANCEL' | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Read by queued work, which must see the newest versions and not those of an old render.
  const latest = useRef(initial);
  const latestEdits = useRef(edits);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const url = `${API}/${stocktake.id}`;
  const summary = useMemo(() => summariseStocktake(stocktake.lines), [stocktake.lines]);

  const updateEdits = (next: Record<string, Edit>) => {
    latestEdits.current = next;
    setEdits(next);
  };
  const withoutEdit = (lineId: string) => {
    const next = { ...latestEdits.current };
    delete next[lineId];
    return next;
  };
  const apply = (next: StocktakeDetail) => {
    latest.current = next;
    setStocktake(next);
  };

  /** After a conflict: show the current state and drop typed values for lines somebody else changed. */
  const reload = async () => {
    const before = new Map(latest.current.lines.map((line) => [line.id, line.version]));
    const { stocktake: fresh } = await request<{ stocktake: StocktakeDetail }>(url);
    const changed = new Set(fresh.lines.filter((line) => before.get(line.id) !== line.version).map((line) => line.id));
    updateEdits(
      fresh.status === 'DRAFT'
        ? Object.fromEntries(Object.entries(latestEdits.current).filter(([id]) => !changed.has(id)))
        : {}
    );
    apply(fresh);
  };

  /** Runs one change after the other, each with the version left by the one before. */
  const send = (build: () => StocktakeAction | null): Promise<boolean> => {
    const run = async () => {
      const action = build();
      if (!action) return false;
      try {
        apply((await request<{ stocktake: StocktakeDetail }>(url, { method: 'PATCH', body: action })).stocktake);
        return true;
      } catch (error) {
        toast({ title: messageOf(error), kind: 'error' });
        if (error instanceof RequestError && error.status === 409) await reload().catch(() => undefined);
        return false;
      }
    };
    const result = queue.current.then(run);
    queue.current = result;
    return result;
  };

  const saveLine = async (lineId: string) => {
    let sent: Edit | undefined;
    const saved = await send(() => {
      sent = latestEdits.current[lineId];
      const line = latest.current.lines.find((l) => l.id === lineId);
      if (!sent || !line) return null;
      const count = sent.count === undefined ? null : parseCount(sent.count);
      if (count && 'error' in count) return null;
      return {
        action: 'SAVE_COUNTS',
        counts: [
          {
            lineId,
            expectedVersion: line.version,
            ...(count ? { countedQuantity: count.value } : {}),
            ...(sent.note === undefined ? {} : { note: sent.note }),
          },
        ],
      };
    });
    // Keep anything typed while the save was on its way.
    if (saved && latestEdits.current[lineId] === sent) updateEdits(withoutEdit(lineId));
  };

  const submit = async () => {
    setBusy(true);
    try {
      // Leaving a field saves it, so let those saves finish and retry any that failed.
      await queue.current;
      for (const lineId of Object.keys(latestEdits.current)) await saveLine(lineId);
      if (Object.keys(latestEdits.current).length > 0) {
        toast({ title: 'Some counts are not saved. Check the marked ingredients.', kind: 'error' });
        return;
      }
      await send(() => ({ action: 'SUBMIT', expectedVersion: latest.current.version }));
    } finally {
      setBusy(false);
    }
  };

  const transition = async (action: 'REOPEN' | 'POST' | 'CANCEL', done?: string) => {
    setBusy(true);
    try {
      // The version on screen is the one the manager reviewed.
      const expectedVersion = stocktake.version;
      await queue.current;
      const ok = await send(() =>
        action === 'POST'
          ? { action, expectedVersion, confirmMaterialVariances: confirmed }
          : { action, expectedVersion: action === 'CANCEL' ? latest.current.version : expectedVersion }
      );
      setDialog(null);
      setConfirmed(false);
      if (ok && done) toast({ title: done, kind: 'success' });
      if (ok && action !== 'REOPEN') onClosed();
    } finally {
      setBusy(false);
    }
  };

  const term = search.trim().toLowerCase();
  const visible = stocktake.lines.filter(
    (line) =>
      line.ingredientName.toLowerCase().includes(term) &&
      // A line being edited stays put, or it would vanish while the next field gets focus.
      (show === 'ALL' ||
        !!edits[line.id] ||
        (show === 'UNCOUNTED' ? line.countedQuantity === null : !!line.varianceQuantity))
  );
  const draft = stocktake.status === 'DRAFT';

  return (
    <div className="space-y-4">
      <Card className="space-y-4 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[#171717]">
              Stocktake from {formatDateTime(stocktake.createdAt)}
            </h2>
            <p className="text-xs text-[#525252]">
              Started by {stocktake.startedByName ?? 'a team member'}
              {stocktake.submittedAt &&
                ` · Submitted by ${stocktake.submittedByName ?? 'a team member'}, ${formatDateTime(stocktake.submittedAt)}`}
              {stocktake.postedAt &&
                ` · Posted by ${stocktake.postedByName ?? 'a team member'}, ${formatDateTime(stocktake.postedAt)}`}
              {stocktake.cancelledAt &&
                ` · Cancelled by ${stocktake.cancelledByName ?? 'a team member'}, ${formatDateTime(stocktake.cancelledAt)}`}
            </p>
            {stocktake.notes && <p className="mt-1 break-words text-sm text-[#171717]">{stocktake.notes}</p>}
          </div>
          <Badge tone={STATUS_TONE[stocktake.status]}>{STOCKTAKE_STATUS_LABELS[stocktake.status]}</Badge>
        </div>
        <dl className="grid grid-cols-2 gap-3 text-sm lg:grid-cols-4">
          {[
            ['Counted', `${summary.counted} of ${stocktake.lines.length}`],
            ['Differences', `${summary.different} (${summary.material} large)`],
            ['Estimated shortage', formatINR(-summary.shortagePaise)],
            ['Estimated surplus', formatINR(summary.surplusPaise)],
          ].map(([term, value]) => (
            <div key={term} className="rounded-lg bg-[#f4f4f5] p-3">
              <dt className="text-xs text-[#525252]">{term}</dt>
              <dd className="mt-1 font-semibold text-[#171717]">{value}</dd>
            </div>
          ))}
        </dl>
        {draft && (
          <p className="text-xs text-[#525252]">
            Enter each count as you make it. It is saved when you leave the field and compared with the stock at that
            moment, so sales before and after the count are not treated as missing stock.
          </p>
        )}
        {isOpen(stocktake.status) && (
          <div className="flex flex-wrap gap-2">
            {draft ? (
              <Button loading={busy} onClick={() => void submit()}>
                Submit for review
              </Button>
            ) : (
              <>
                <Button disabled={busy} onClick={() => setDialog('POST')}>
                  Post to stock
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => void transition('REOPEN')}>
                  Back to counting
                </Button>
              </>
            )}
            <Button variant="ghost" disabled={busy} onClick={() => setDialog('CANCEL')}>
              Cancel stocktake
            </Button>
          </div>
        )}
      </Card>

      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
        <Input label="Find an ingredient" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select label="Show" value={show} onChange={(e) => setShow(e.target.value as typeof show)}>
          <option value="ALL">All ingredients</option>
          <option value="UNCOUNTED">Not counted</option>
          <option value="DIFFERENT">Differences</option>
        </Select>
      </div>
      <Card>
        {visible.length === 0 ? (
          <p className="p-4 text-sm text-[#525252]">No ingredients match.</p>
        ) : (
          <ul className="divide-y divide-[#171717]/10">
            {visible.map((line) => (
              <LineRow
                key={line.id}
                line={line}
                edit={edits[line.id]}
                editable={draft}
                onEdit={(edit) => updateEdits({ ...latestEdits.current, [line.id]: edit })}
                onSave={() => {
                  if (latestEdits.current[line.id]) void saveLine(line.id);
                }}
              />
            ))}
          </ul>
        )}
      </Card>

      <Modal
        isOpen={dialog === 'POST'}
        onClose={() => {
          setDialog(null);
          setConfirmed(false);
        }}
        title="Post this stocktake?"
        description="Stock changes by the differences below. This cannot be undone, only corrected with another adjustment."
      >
        <div className="space-y-4 text-sm text-[#171717]">
          <ul className="list-disc space-y-1 pl-5">
            <li>
              {summary.different} {summary.different === 1 ? 'ingredient changes' : 'ingredients change'}: shortage{' '}
              {formatINR(-summary.shortagePaise)}, surplus {formatINR(summary.surplusPaise)}
            </li>
            {summary.uncounted > 0 && <li>{summary.uncounted} not counted, left unchanged</li>}
          </ul>
          {summary.material > 0 && (
            <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
              <input
                type="checkbox"
                className="mt-1"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              I checked the {summary.material} large {summary.material === 1 ? 'difference' : 'differences'} (10% or
              more, or ₹500 or more)
            </label>
          )}
          <Button
            loading={busy}
            disabled={summary.material > 0 && !confirmed}
            onClick={() => void transition('POST', 'Stocktake posted')}
          >
            Post to stock
          </Button>
        </div>
      </Modal>
      <Modal
        isOpen={dialog === 'CANCEL'}
        onClose={() => setDialog(null)}
        title="Cancel this stocktake?"
        description="Stock stays as it is. The counts are kept for reference but can no longer be posted."
      >
        <Button variant="danger" loading={busy} onClick={() => void transition('CANCEL', 'Stocktake cancelled')}>
          Cancel stocktake
        </Button>
      </Modal>
    </div>
  );
}

export function StocktakeWorkspace() {
  const [stocktakes, setStocktakes] = useState<StocktakeSummary[] | null>(null);
  const [detail, setDetail] = useState<StocktakeDetail | null>(null);
  const [error, setError] = useState<{ message: string; retry: () => void } | null>(null);

  const loadList = useCallback(async function load() {
    try {
      setStocktakes((await request<{ stocktakes: StocktakeSummary[] }>(API)).stocktakes);
      setError(null);
    } catch (err) {
      setError({ message: messageOf(err), retry: () => void load() });
    }
  }, []);

  const open = useCallback(async function load(id: string) {
    try {
      setDetail((await request<{ stocktake: StocktakeDetail }>(`${API}/${id}`)).stocktake);
      setError(null);
    } catch (err) {
      setError({ message: messageOf(err), retry: () => void load(id) });
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void loadList(), 0);
    return () => clearTimeout(timer);
  }, [loadList]);

  const current = stocktakes?.find((s) => isOpen(s.status));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Stocktakes</h1>
          <p className="text-sm text-[#525252]">Count what is on the shelf, review the differences, then post them.</p>
        </div>
        {detail ? (
          <Button
            variant="outline"
            onClick={() => {
              setDetail(null);
              void loadList();
            }}
          >
            All stocktakes
          </Button>
        ) : (
          <Link
            href="/admin/inventory"
            className="inline-flex min-h-10 items-center rounded-lg border border-[#171717]/15 bg-white px-4 text-sm font-medium text-[#171717] hover:bg-[#f4f4f5]"
          >
            Back to inventory
          </Link>
        )}
      </div>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-700">
          {error.message}
          <Button variant="outline" size="sm" onClick={error.retry}>
            Try again
          </Button>
        </div>
      )}
      {detail ? (
        <StocktakeView key={detail.id} initial={detail} onClosed={() => void loadList()} />
      ) : !stocktakes ? (
        !error && <Spinner label="Loading stocktakes..." />
      ) : (
        <>
          {current ? (
            <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
              <p className="text-sm text-[#171717]">
                A stocktake is open. Post or cancel it before you start another one.
              </p>
              <Button onClick={() => void open(current.id)}>Continue stocktake</Button>
            </Card>
          ) : (
            <StartForm onStarted={(id) => void open(id)} />
          )}
          {stocktakes.length === 0 ? (
            <EmptyState icon={<ClipboardList className="h-6 w-6" />} title="No stocktakes yet" />
          ) : (
            <Card>
              <h2 className="border-b border-[#171717]/10 p-4 text-base font-semibold text-[#171717]">
                Recent stocktakes
              </h2>
              <ul className="divide-y divide-[#171717]/10">
                {stocktakes.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="min-w-0 text-sm text-[#171717]">
                      {formatDateTime(s.createdAt)} · {s.startedByName ?? 'Team member'}
                      {s.notes && <p className="break-words text-xs text-[#525252]">{s.notes}</p>}
                    </div>
                    <div className="flex items-center gap-3">
                      <Badge tone={STATUS_TONE[s.status]}>{STOCKTAKE_STATUS_LABELS[s.status]}</Badge>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`View stocktake from ${formatDateTime(s.createdAt)}`}
                        onClick={() => void open(s.id)}
                      >
                        View
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
