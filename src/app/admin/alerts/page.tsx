'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Check, UserCheck } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Select, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import type { MemberRole } from '@/lib/permissions/rbac';
import { elapsedLabel, formatDateTime } from '@/lib/utils';
import {
  formatAssigneeDisplayName,
  isRoleRecipientForAlertType,
} from '@/services/alerts/logic';
import type { FloorAlertType } from '@/services/orders/logic';

interface AlertRow {
  id: string;
  type: FloorAlertType;
  priority: string;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  title: string;
  description: string;
  assignedTo: string | null;
  assignedToName: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
}

interface AssignableStaffOption {
  userId: string;
  fullName: string | null;
  role: MemberRole;
}

export default function AdminAlertsPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [assignableStaff, setAssignableStaff] = useState<AssignableStaffOption[]>([]);
  const [canAssignOthers, setCanAssignOthers] = useState(false);
  const [includeResolved, setIncludeResolved] = useState(false);
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAlerts = useCallback(async () => {
    try {
      const res = await fetch(`/api/staff/alerts?includeResolved=${includeResolved}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok) {
        setAlerts(json.alerts || []);
        setAssignableStaff(json.assignableStaff || []);
        setCanAssignOthers(Boolean(json.currentActor?.canAssignOthers));
      }
    } finally {
      setLoading(false);
    }
  }, [includeResolved]);

  useEffect(() => {
    const t = setTimeout(() => void loadAlerts(), 0);
    return () => clearTimeout(t);
  }, [loadAlerts]);

  const handleAction = async (id: string, action: 'ACKNOWLEDGE' | 'RESOLVE') => {
    setBusyId(id);
    try {
      const res = await fetch(`/api/staff/alerts/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not update alert', kind: 'error' });
        return;
      }
      toast({
        title: action === 'ACKNOWLEDGE' ? 'Alert acknowledged' : 'Alert resolved',
        kind: 'success',
      });
      await loadAlerts();
    } finally {
      setBusyId(null);
    }
  };

  const handleAssign = async (alert: AlertRow, assigneeUserId: string) => {
    if (!assigneeUserId || assigneeUserId === alert.assignedTo) return;
    setBusyId(alert.id);
    try {
      const res = await fetch(`/api/staff/alerts/${alert.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ASSIGN',
          assigneeUserId,
          expectedAssigneeId: alert.assignedTo ?? null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not assign alert', kind: 'error' });
        if (res.status === 409) {
          await loadAlerts();
        }
        return;
      }
      toast({
        title: json.alert?.assignedToName
          ? `Assigned to ${json.alert.assignedToName}`
          : 'Alert assigned',
        kind: 'success',
      });
      await loadAlerts();
    } finally {
      setBusyId(null);
    }
  };

  if (loading) return <Spinner label="Loading alerts console..." />;

  const filtered = alerts.filter((a) => typeFilter === 'ALL' || a.type === typeFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Alerts &amp; incidents</h1>
          <p className="text-sm text-[#525252]">
            Persistent PostgreSQL alert log across kitchen, floor, stock, and payments
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-[#525252]">
            <input
              type="checkbox"
              checked={includeResolved}
              onChange={(e) => setIncludeResolved(e.target.checked)}
              className="h-4 w-4 accent-[#c2410c]"
            />
            Show resolved history
          </label>
          <Select
            aria-label="Filter by alert type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
          >
            <option value="ALL">All alert types</option>
            <option value="NEW_ORDER">New order</option>
            <option value="ORDER_READY">Order ready</option>
            <option value="CALL_WAITER">Call waiter</option>
            <option value="BILL_REQUEST">Bill request</option>
            <option value="LOW_STOCK">Low stock</option>
            <option value="PAYMENT_FAILED">Payment failed</option>
            <option value="CUSTOMER_FEEDBACK">Customer feedback</option>
          </Select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-8 w-8" strokeWidth={1.5} />}
          title="No alerts in this view"
          subtitle="Open operational, low-stock, and payment alerts appear here."
        />
      ) : (
        <div className="grid gap-3">
          {filtered.map((a) => (
            <Card key={a.id} className="p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    tone={
                      a.priority === 'URGENT'
                        ? 'red'
                        : a.priority === 'HIGH'
                        ? 'amber'
                        : 'neutral'
                    }
                  >
                    {a.type.replace(/_/g, ' ')} · {a.priority}
                  </Badge>
                  <Badge
                    tone={
                      a.status === 'RESOLVED'
                        ? 'green'
                        : a.status === 'ACKNOWLEDGED'
                        ? 'blue'
                        : 'accent'
                    }
                  >
                    {a.status}
                  </Badge>
                  <span className="text-xs text-[#737373]">
                    {elapsedLabel(a.createdAt)} · {formatDateTime(a.createdAt)}
                  </span>
                </div>
                <p className="text-sm font-semibold text-[#171717]">{a.title}</p>
                <p className="text-xs text-[#525252]">{a.description}</p>
                <p className="inline-flex items-center gap-1.5 text-xs text-[#525252]">
                  <UserCheck className="h-3.5 w-3.5 text-[#737373]" strokeWidth={1.75} />
                  <span>Assignee:</span>
                  <span className={a.assignedTo ? 'font-medium text-[#171717]' : 'text-[#737373]'}>
                    {formatAssigneeDisplayName(a.assignedTo ?? null, a.assignedToName)}
                  </span>
                </p>
              </div>

              {a.status !== 'RESOLVED' && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {canAssignOthers && (() => {
                    const eligibleOptions = assignableStaff.filter((member) =>
                      isRoleRecipientForAlertType(a.type, member.role)
                    );
                    const currentMissingFromEligible =
                      Boolean(a.assignedTo) &&
                      !eligibleOptions.some((member) => member.userId === a.assignedTo);
                    return (
                      <Select
                        aria-label={`Assign alert: ${a.title}`}
                        value={a.assignedTo ?? ''}
                        disabled={busyId === a.id}
                        onChange={(e) => void handleAssign(a, e.target.value)}
                      >
                        <option value="" disabled={Boolean(a.assignedTo)}>
                          Unassigned
                        </option>
                        {currentMissingFromEligible && a.assignedTo && (
                          <option value={a.assignedTo} disabled>
                            {formatAssigneeDisplayName(a.assignedTo, a.assignedToName)}
                          </option>
                        )}
                        {eligibleOptions.map((member) => (
                          <option key={member.userId} value={member.userId}>
                            {member.fullName || 'Staff member'} ({member.role})
                          </option>
                        ))}
                      </Select>
                    );
                  })()}
                  {a.status === 'OPEN' && (
                    <Button
                      size="sm"
                      variant="outline"
                      loading={busyId === a.id}
                      onClick={() => void handleAction(a.id, 'ACKNOWLEDGE')}
                    >
                      Acknowledge
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="dark"
                    loading={busyId === a.id}
                    onClick={() => void handleAction(a.id, 'RESOLVE')}
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
                    Resolve
                  </Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
