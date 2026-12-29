'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LifeBuoy } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Select, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { useRestaurantRealtime } from '@/hooks/useRestaurantRealtime';
import { elapsedLabel, formatDateTime } from '@/lib/utils';
import type { StaffSupportRequest } from '@/services/support';
import { SUPPORT_CATEGORY_LABELS, SUPPORT_STATUS_LABELS, type SupportEventKind } from '@/services/support/logic';

interface Workspace {
  requests: StaffSupportRequest[];
  currentUserId: string;
  canAssignOthers: boolean;
  assignableStaff: Array<{ userId: string; fullName: string | null; role: string }>;
}

type Action =
  | { action: 'ASSIGN'; assigneeUserId: string }
  | { action: 'RESPOND' | 'ADD_NOTE'; message: string }
  | { action: 'RESOLVE'; message?: string }
  | { action: 'REOPEN' };

const EVENT_LABELS: Record<SupportEventKind, string> = {
  CREATED: 'Reported',
  ASSIGNED: 'Assigned',
  RESPONDED: 'Replied to customer',
  NOTE_ADDED: 'Internal note',
  RESOLVED: 'Resolved',
  REOPENED: 'Reopened',
};

function RequestCard({
  request,
  workspace,
  onAction,
}: {
  request: StaffSupportRequest;
  workspace: Workspace;
  onAction: (request: StaffSupportRequest, action: Action) => Promise<boolean>;
}) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const { order } = request;
  const title = `${SUPPORT_CATEGORY_LABELS[request.category]} · Order #${order.orderNumber}`;
  const resolved = request.status === 'RESOLVED';
  const text = message.trim();
  const assigneeListed = workspace.assignableStaff.some((member) => member.userId === request.assignedTo);

  const run = async (action: Action) => {
    setBusy(true);
    try {
      if ((await onAction(request, action)) && 'message' in action) setMessage('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-sm font-semibold text-[#171717]">{title}</h2>
          <p className="text-xs text-[#525252]">
            {order.tableNumber ? `Table ${order.tableNumber} · ` : ''}
            Order {order.status?.toLowerCase() ?? 'unknown'} · Payment {order.paymentStatus?.toLowerCase() ?? 'unknown'}
          </p>
          <p className="text-xs text-[#525252]">
            Reported {elapsedLabel(request.createdAt)} · {formatDateTime(request.createdAt)}
          </p>
        </div>
        <Badge tone={resolved ? 'green' : request.status === 'IN_PROGRESS' ? 'blue' : 'amber'}>
          {SUPPORT_STATUS_LABELS[request.status]}
        </Badge>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm text-[#171717]">{request.description}</p>

      <div className="flex flex-wrap items-center gap-2 text-xs text-[#525252]">
        <span>Assigned to: {request.assignedToName ?? 'Nobody yet'}</span>
        {!resolved && workspace.canAssignOthers && (
          <Select
            aria-label={`Assign ${title}`}
            value={request.assignedTo ?? ''}
            disabled={busy}
            onChange={(e) => void run({ action: 'ASSIGN', assigneeUserId: e.target.value })}
          >
            <option value="" disabled>
              Choose team member
            </option>
            {request.assignedTo && !assigneeListed && (
              <option value={request.assignedTo} disabled>
                {request.assignedToName}
              </option>
            )}
            {workspace.assignableStaff.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.fullName || 'Staff member'} ({member.role})
              </option>
            ))}
          </Select>
        )}
        {!resolved && !workspace.canAssignOthers && !request.assignedTo && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            aria-label={`Take ${title}`}
            onClick={() => void run({ action: 'ASSIGN', assigneeUserId: workspace.currentUserId })}
          >
            Take this
          </Button>
        )}
      </div>

      <ol aria-label={`History of ${title}`} className="space-y-2 border-l-2 border-[#c2410c]/30 pl-3 text-xs">
        {request.events.map((event) => (
          <li key={event.id}>
            <p className="font-medium text-[#171717]">
              {EVENT_LABELS[event.kind]} · {event.actorName}
            </p>
            {event.message && <p className="whitespace-pre-wrap break-words text-[#525252]">{event.message}</p>}
            <p className="text-[#525252]">{formatDateTime(event.createdAt)}</p>
          </li>
        ))}
      </ol>

      <div className="space-y-2">
        <label htmlFor={`message-${request.id}`} className="block text-[13px] font-medium text-[#525252]">
          {resolved ? 'Internal note' : 'Message'}
        </label>
        <textarea
          id={`message-${request.id}`}
          rows={2}
          maxLength={1000}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          className="w-full rounded-lg border border-[#171717]/15 p-3 text-sm"
        />
        <div className="flex flex-wrap gap-2">
          {!resolved && (
            <Button size="sm" disabled={busy || !text} onClick={() => void run({ action: 'RESPOND', message: text })}>
              Reply to customer
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !text}
            onClick={() => void run({ action: 'ADD_NOTE', message: text })}
          >
            Save internal note
          </Button>
          {resolved ? (
            <Button size="sm" variant="dark" disabled={busy} onClick={() => void run({ action: 'REOPEN' })}>
              Reopen
            </Button>
          ) : (
            <Button
              size="sm"
              variant="dark"
              disabled={busy}
              onClick={() => void run({ action: 'RESOLVE', ...(text ? { message: text } : {}) })}
            >
              {text ? 'Resolve and send message' : 'Resolve'}
            </Button>
          )}
        </div>
        <p className="text-xs text-[#525252]">
          Customers see replies and resolution messages, not internal notes or who is assigned. Refunds are made in
          Payments.
        </p>
      </div>
    </Card>
  );
}

export function SupportRequestsBoard() {
  const { toast } = useToast();
  const [view, setView] = useState<'open' | 'resolved'>('open');
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++latest.current;
    try {
      const res = await fetch(`/api/staff/support-requests?view=${view}`, { cache: 'no-store' });
      const json = await res.json();
      if (sequence !== latest.current) return;
      if (!res.ok) throw new Error(json.error);
      setWorkspace(json);
      setError('');
    } catch (err) {
      if (sequence === latest.current) setError((err instanceof Error && err.message) || 'Could not load order issues.');
    }
  }, [view]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  // The support tables are not readable from the browser, so this always polls.
  useRestaurantRealtime({
    channelName: 'staff-support-requests',
    tables: [],
    enableRealtime: false,
    pollIntervalMs: 15_000,
    onChange: load,
  });

  const handleAction = async (request: StaffSupportRequest, action: Action) => {
    try {
      const res = await fetch(`/api/staff/support-requests/${request.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...action, expectedVersion: request.version }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not update this request', kind: 'error' });
        if (res.status === 409) await load();
        return false;
      }
      toast({ title: 'Request updated', kind: 'success' });
      await load();
      return true;
    } catch {
      toast({ title: 'Could not update this request', kind: 'error' });
      return false;
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Order issues</h1>
          <p className="text-sm text-[#525252]">Problems customers reported with their orders</p>
        </div>
        <Select
          label="Show"
          value={view}
          onChange={(e) => {
            setWorkspace(null);
            setView(e.target.value as 'open' | 'resolved');
          }}
        >
          <option value="open">Open, oldest first</option>
          <option value="resolved">Recently resolved</option>
        </Select>
      </div>

      {error && (
        <p role="alert" className="text-sm text-[#b91c1c]">
          {error}
        </p>
      )}
      {!workspace ? (
        !error && <Spinner label="Loading order issues..." />
      ) : workspace.requests.length === 0 ? (
        <EmptyState
          icon={<LifeBuoy aria-hidden="true" className="h-8 w-8" strokeWidth={1.5} />}
          title={view === 'open' ? 'No open order issues' : 'No resolved order issues'}
        />
      ) : (
        <div className="grid gap-4">
          {workspace.requests.map((request) => (
            <RequestCard key={request.id} request={request} workspace={workspace} onAction={handleAction} />
          ))}
        </div>
      )}
    </div>
  );
}
