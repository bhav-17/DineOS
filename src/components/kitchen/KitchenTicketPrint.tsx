'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { Printer } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@/components/ui/primitives';
import { requestJson } from '@/lib/http/request-json';
import type { PrintableTicket } from '@/services/orders/kitchen-print';
import type { KitchenProjectedTicket } from '@/services/orders/logic';

type Props = { ticket: KitchenProjectedTicket; current: boolean };

export function KitchenTicketPrint({ ticket, current }: Props) {
  const [open, setOpen] = useState(false);
  const label = `Order #${ticket.orderNumber}${ticket.stationName ? ' · ' + ticket.stationName : ''}`;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        disabled={!current}
        aria-label={`Print ticket for ${label}`}
        className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-white/20 text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-50"
      >
        <Printer aria-hidden size={16} /> Print ticket
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65" />
        <Dialog.Content className="kitchen-print-dialog fixed left-1/2 top-1/2 z-50 max-h-[88dvh] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-xl bg-white p-5 text-neutral-950">
          <Dialog.Title className="text-lg font-bold">Kitchen ticket</Dialog.Title>
          <Dialog.Description className="text-sm text-neutral-700">
            Review the items before printing. A request is logged when you choose to print.
          </Dialog.Description>
          <PrintPreview
            orderId={ticket.orderId ?? ticket.id}
            stationTicketId={ticket.stationTicketId ?? null}
            current={current}
          />
          <Dialog.Close asChild><Button variant="outline" className="mt-3 w-full">Close</Button></Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PrintPreview({ orderId, stationTicketId, current }: {
  orderId: string;
  stationTicketId: string | null;
  current: boolean;
}) {
  const endpoint = `/api/kitchen/orders/${encodeURIComponent(orderId)}/print`;
  const [ticket, setTicket] = useState<PrintableTicket | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [dialogOpened, setDialogOpened] = useState(false);
  const [reload, setReload] = useState(0);
  const [requestId, setRequestId] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const reprint = ticket?.printed && !attempted;

  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    const query = stationTicketId ? `?stationTicketId=${encodeURIComponent(stationTicketId)}` : '';
    async function load() {
      try {
        const response = await requestJson(endpoint + query, { signal: abort.signal, cache: 'no-store' }, 15_000);
        if (abort.signal.aborted) return;
        const body = response.body as { ticket?: PrintableTicket; error?: string } | undefined;
        if (!response.ok || !body?.ticket) {
          setError(body?.error ?? 'Could not load the ticket. Try again.');
          return;
        }
        setTicket(body.ticket);
      } catch {
        if (!abort.signal.aborted) setError('Could not load the ticket. Check your connection and retry.');
      }
    }
    void load();
    return () => abort.abort();
  }, [endpoint, stationTicketId, reload]);

  async function print() {
    if (busy || !current || !ticket || (reprint && !reason)) return;
    if (typeof window.print !== 'function') {
      setError('Printing is unavailable. Enable printing or use a supported browser, then retry.');
      return;
    }
    setBusy(true);
    setError('');
    const signal = controller.current?.signal;
    try {
      const id = requestId ?? crypto.randomUUID();
      setRequestId(id);
      const response = await requestJson(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stationTicketId, requestId: id, reprintReason: reason || null }),
        signal,
      }, 15_000);
      if (signal?.aborted) return;
      const body = response.body as { ticket?: PrintableTicket; error?: string } | undefined;
      if (!response.ok || !body?.ticket) {
        setError(body?.error ?? 'Could not prepare the ticket. Retry printing.');
        return;
      }
      // Commit the fresh, authorized projection before the browser captures the page.
      flushSync(() => {
        setTicket(body.ticket!);
        setAttempted(true);
      });
      // beforeprint means the browser started printing. It cannot confirm delivery.
      const onBeforePrint = () => setDialogOpened(true);
      window.addEventListener('beforeprint', onBeforePrint, { once: true });
      try {
        window.print();
      } catch {
        setError('The browser blocked printing. Allow printing and retry.');
      } finally {
        window.removeEventListener('beforeprint', onBeforePrint);
      }
    } catch {
      if (!signal?.aborted) setError('Unable to confirm the print request. Check your connection and retry.');
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  return (
    <>
      {error && <p role="alert" className="mt-3 text-sm text-red-800">{error}</p>}
      {!ticket ? (
        error ? (
          <Button className="mt-3 w-full" onClick={() => { setError(''); setReload(reload + 1); }}>
            Retry preview
          </Button>
        ) : <p role="status" className="mt-3">Loading ticket…</p>
      ) : (
        <>
          <section className="kitchen-print-sheet my-4 space-y-3 font-mono text-sm">
            <h2 className="text-xl font-bold">{reason || reprint ? 'REPRINT · ' : ''}Order #{ticket.orderNumber}</h2>
            <p>{ticket.tableNumber ? `Table ${ticket.tableNumber}` : 'Kitchen order'}{ticket.stationName && ` · ${ticket.stationName}`}</p>
            <ul className="divide-y divide-neutral-300 border-y border-neutral-300">
              {ticket.items.map((item, index) => (
                <li key={index} className="py-2">
                  <strong>{item.quantity} × {item.name}</strong>
                  {item.modifiers.map((modifier, i) => <p key={i}>{modifier.group}: {modifier.name}</p>)}
                  {item.note && <p>Note: {item.note}</p>}
                </li>
              ))}
            </ul>
            {ticket.note && <p><strong>Order note:</strong> {ticket.note}</p>}
          </section>
          {reprint && (
            <label className="mb-3 block text-sm font-semibold">
              Reprint reason
              <select
                className="mt-1 block min-h-11 w-full rounded-lg border border-neutral-500 bg-white p-2"
                value={reason}
                disabled={busy || Boolean(requestId)}
                onChange={(event) => setReason(event.target.value)}
              >
                <option value="">Choose a reason</option>
                <option value="LOST">Lost ticket</option>
                <option value="UNREADABLE">Unreadable ticket</option>
                <option value="DAMAGED">Damaged ticket</option>
              </select>
            </label>
          )}
          {dialogOpened && (
            <p role="status" className="mb-3 text-sm">
              Print requested. For another copy, close and reopen this ticket to reprint.
            </p>
          )}
          {attempted && !dialogOpened && !error && (
            <p role="status" className="mb-3 text-sm">
              If no print dialog appeared, allow printing and retry. For another copy, close and reopen this ticket.
            </p>
          )}
          {!current && <p className="mb-3 text-sm">Reconnect to the kitchen board to print.</p>}
          {!dialogOpened && <Button
            className="w-full"
            loading={busy}
            disabled={!current || (reprint && !reason)}
            onClick={() => void print()}
          >
            {attempted || error ? 'Retry print' : reprint ? 'Reprint ticket' : 'Print ticket'}
          </Button>}
        </>
      )}
    </>
  );
}
