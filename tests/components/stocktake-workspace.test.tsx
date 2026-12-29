// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StocktakeWorkspace } from '@/components/admin/StocktakeWorkspace';
import type { StocktakeDetail, StocktakeLine } from '@/services/inventory/stocktake-logic';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/Toast', () => ({ useToast: () => ({ toast }) }));

const line = (id: string, name: string, extra: Partial<StocktakeLine> = {}): StocktakeLine => ({
  id, ingredientId: id, ingredientName: name, unit: 'kg', snapshotQuantity: 10, expectedQuantity: 10,
  countedQuantity: null, varianceQuantity: null, varianceCostPaise: null, isMaterial: false, movedSinceCount: null,
  note: null, countedByName: null, countedAt: null, version: 1, ...extra,
});

let server: StocktakeDetail;
let sent: Array<Record<string, unknown>>;
/** Answers for the next writes; the small server below answers once these run out. */
let failures: Array<{ status: number; error: string } | Error>;

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });

function write(body: Record<string, unknown>) {
  if (body.action === 'SAVE_COUNTS') {
    const [saved] = body.counts as Array<{ lineId: string; countedQuantity?: number | null; note?: string }>;
    server = {
      ...server,
      version: server.version + 1,
      lines: server.lines.map((l) => {
        if (l.id !== saved.lineId) return l;
        const counted = saved.countedQuantity === undefined ? l.countedQuantity : saved.countedQuantity;
        const variance = counted === null ? null : counted - l.expectedQuantity;
        return {
          ...l, version: l.version + 1, note: saved.note ?? l.note, countedQuantity: counted, varianceQuantity: variance,
          varianceCostPaise: variance === null ? null : variance * 2500, isMaterial: Math.abs(variance ?? 0) >= 1,
        };
      }),
    };
  } else {
    const status = ({ SUBMIT: 'SUBMITTED', REOPEN: 'DRAFT', POST: 'POSTED', CANCEL: 'CANCELLED' } as const)[
      body.action as 'SUBMIT'
    ];
    server = { ...server, status, version: server.version + 1 };
  }
}

beforeEach(() => {
  toast.mockReset();
  sent = [];
  failures = [];
  server = {
    id: 's1', status: 'DRAFT', notes: null, createdAt: '2026-01-01T10:00:00Z', startedByName: 'Asha', version: 1,
    submittedAt: null, submittedByName: null, postedAt: null, postedByName: null, cancelledAt: null, cancelledByName: null,
    lines: [line('l1', 'Rice'), line('l2', 'Oil')],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (!init?.method) return reply(url.endsWith('/s1') ? { stocktake: server } : { stocktakes: [server] });
      const body = JSON.parse(String(init.body));
      sent.push(body);
      const failure = failures.shift();
      if (failure instanceof Error) throw failure;
      if (failure) return reply({ error: failure.error }, failure.status);
      write(body);
      return reply({ stocktake: server });
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const type = (name: string, value: string) => {
  fireEvent.change(field(name), { target: { value } });
  fireEvent.blur(field(name));
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
async function open() {
  render(<StocktakeWorkspace />);
  fireEvent.click(await screen.findByRole('button', { name: 'Continue stocktake' }));
  await screen.findByRole('button', { name: server.status === 'DRAFT' ? 'Submit for review' : 'Post to stock' });
}

describe('counting', () => {
  it('saves a count when the field is left and shows the difference', async () => {
    await open();
    type('Counted Rice (kg)', '8.5');
    expect(await screen.findByText('-1.5 kg · −₹37.50')).toBeTruthy();
    expect(sent).toEqual([{ action: 'SAVE_COUNTS', counts: [{ lineId: 'l1', expectedVersion: 1, countedQuantity: 8.5 }] }]);
  });

  it('sends saves one at a time, so the note uses the version the count left behind', async () => {
    await open();
    type('Counted Rice (kg)', '9');
    await waitFor(() => expect(sent).toHaveLength(1));
    type('Note for Rice (kg)', 'Damp bag');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ counts: [{ expectedVersion: 2, note: 'Damp bag' }] });
    await waitFor(() => expect(screen.queryByText('Not saved yet')).toBeNull());
  });

  it('does not send or submit an invalid count', async () => {
    await open();
    type('Counted Rice (kg)', '1,5');
    expect(screen.getByText('Enter 0 or more, with up to three decimals.')).toBeTruthy();
    click('Submit for review');
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' })));
    expect(sent).toEqual([]);
  });

  it('keeps a count that could not be sent and saves it before submitting', async () => {
    await open();
    failures = [new Error('offline')];
    type('Counted Rice (kg)', '9');
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' })));
    expect(field('Counted Rice (kg)').value).toBe('9');
    click('Submit for review');
    await screen.findByRole('button', { name: 'Post to stock' });
    expect(sent.map((s) => s.action)).toEqual(['SAVE_COUNTS', 'SAVE_COUNTS', 'SUBMIT']);
    expect(sent[2]).toMatchObject({ expectedVersion: 2 });
  });

  it('shows the other count after a conflict instead of overwriting it', async () => {
    await open();
    failures = [{ status: 409, error: 'Rice was counted by someone else in the meantime.' }];
    server = { ...server, version: 2, lines: [line('l1', 'Rice', { countedQuantity: 7, varianceQuantity: -3, version: 2 }), server.lines[1]] };
    type('Counted Rice (kg)', '9');
    await waitFor(() => expect(field('Counted Rice (kg)').value).toBe('7'));
    expect(screen.queryByText('Not saved yet')).toBeNull();
  });
});

describe('posting', () => {
  beforeEach(() => {
    server = {
      ...server, status: 'SUBMITTED', version: 5,
      lines: [
        line('l1', 'Rice', { countedQuantity: 5, varianceQuantity: -5, varianceCostPaise: -12500, isMaterial: true, movedSinceCount: -2 }),
        line('l2', 'Oil'),
      ],
    };
  });

  it('needs a tick for large differences and says what is left alone', async () => {
    await open();
    expect(screen.getByText(/-2 kg since the count/)).toBeTruthy();
    click('Post to stock');
    expect(await screen.findByText('1 not counted, left unchanged')).toBeTruthy();
    const confirm = screen.getByRole('button', { name: 'Post to stock' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(confirm);
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'Stocktake posted', kind: 'success' }));
    expect(sent).toEqual([{ action: 'POST', expectedVersion: 5, confirmMaterialVariances: true }]);
    expect(screen.queryByRole('button', { name: 'Back to counting' })).toBeNull();
  });

  it('stays open with the reason when the server refuses', async () => {
    await open();
    failures = [{ status: 409, error: 'Stock is being updated right now.' }];
    click('Post to stock');
    fireEvent.click(await screen.findByRole('checkbox'));
    click('Post to stock');
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'Stock is being updated right now.', kind: 'error' }));
    expect(await screen.findByRole('button', { name: 'Post to stock' })).toBeTruthy();
  });
});

describe('starting', () => {
  it('reuses the request id after a lost answer', async () => {
    server = { ...server, status: 'POSTED' };
    render(<StocktakeWorkspace />);
    await screen.findByRole('button', { name: 'Start counting' });
    failures = [new Error('offline'), new Error('offline')];
    click('Start counting');
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    click('Start counting');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].requestId).toBe(sent[0].requestId);
  });
});
