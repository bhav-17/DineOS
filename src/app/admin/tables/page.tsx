'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, Lock, Pencil, Plus, Power, PowerOff, Users } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input, Modal, Select, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { formatINR } from '@/lib/utils';

interface TableRow {
  id: string;
  tableNumber: string;
  section: string | null;
  capacity: number;
  qrToken: string;
  isActive: boolean;
  activeSession: {
    id: string;
    openedAt: string;
    isPrimaryTable?: boolean;
    linkedTables?: Array<{
      id: string;
      tableId: string;
      tableNumber: string;
      capacity: number;
      isPrimary: boolean;
    }>;
    participantCount: number;
    orderCount: number;
    openOrdersCount: number;
    unpaidAmountPaise: number;
  } | null;
}

export default function AdminTablesPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [tables, setTables] = useState<TableRow[]>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [tableNumber, setTableNumber] = useState('');
  const [section, setSection] = useState('Main Hall');
  const [capacity, setCapacity] = useState('4');
  const [submitting, setSubmitting] = useState(false);

  const [transferSource, setTransferSource] = useState<TableRow | null>(null);
  const [transferTargetId, setTransferTargetId] = useState('');

  const [editTarget, setEditTarget] = useState<TableRow | null>(null);
  const [editForm, setEditForm] = useState({ tableNumber: '', section: '', capacity: '4' });

  const loadTables = useCallback(async () => {
    try {
      const res = await fetch('/api/tables');
      const json = await res.json();
      if (res.ok) setTables(json.tables || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTables();
  }, [loadTables]);

  const handleCreateTable = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetch('/api/tables', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tableNumber, section, capacity: Number(capacity) }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Failed to add table', kind: 'error' });
        return;
      }
      toast({ title: `Table ${tableNumber} created`, kind: 'success' });
      setTableNumber('');
      setCreateOpen(false);
      await loadTables();
    } finally {
      setSubmitting(false);
    }
  };

  const openEditTable = (table: TableRow) => {
    setEditTarget(table);
    setEditForm({
      tableNumber: table.tableNumber,
      section: table.section || 'Main Hall',
      capacity: String(table.capacity),
    });
  };

  const handleSaveTableEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/tables/${editTarget.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tableNumber: editForm.tableNumber.trim(),
          section: editForm.section.trim() || 'Main Hall',
          capacity: Number(editForm.capacity),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not update table', kind: 'error' });
        return;
      }
      toast({ title: `Table ${editForm.tableNumber} updated`, kind: 'success' });
      setEditTarget(null);
      await loadTables();
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (table: TableRow) => {
    const res = await fetch(`/api/tables/${table.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !table.isActive }),
    });
    const json = await res.json();
    if (!res.ok) {
      toast({ title: json.error || 'Update failed', kind: 'error' });
      return;
    }
    toast({
      title: `Table ${table.tableNumber} ${table.isActive ? 'deactivated' : 'activated'}`,
      kind: 'success',
    });
    await loadTables();
  };

  const handleCloseSession = async (sessionId: string) => {
    const res = await fetch(`/api/table-sessions/${sessionId}/close`, { method: 'POST' });
    const json = await res.json();
    if (!res.ok) {
      toast({ title: json.error || 'Cannot close session', kind: 'error' });
      return;
    }
    toast({ title: 'Table session closed', kind: 'success' });
    await loadTables();
  };

  const handleAttachTable = async (sessionId: string, targetTableId: string) => {
    if (!targetTableId) return;
    const res = await fetch(`/api/table-sessions/${sessionId}/tables`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tableId: targetTableId }),
    });
    const json = await res.json();
    if (!res.ok) {
      toast({ title: json.error || 'Cannot combine table', kind: 'error' });
      return;
    }
    toast({ title: 'Table combined into session', kind: 'success' });
    await loadTables();
  };

  const handleDetachTable = async (sessionId: string, targetTableId: string) => {
    const res = await fetch(`/api/table-sessions/${sessionId}/tables/${targetTableId}`, {
      method: 'DELETE',
    });
    const json = await res.json();
    if (!res.ok) {
      toast({ title: json.error || 'Cannot detach table', kind: 'error' });
      return;
    }
    toast({ title: 'Table detached from session', kind: 'success' });
    await loadTables();
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferSource?.activeSession || !transferTargetId) return;
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/table-sessions/${transferSource.activeSession.id}/transfer`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ toTableId: transferTargetId }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Transfer failed', kind: 'error' });
        return;
      }
      toast({ title: 'Session transferred', kind: 'success' });
      setTransferSource(null);
      await loadTables();
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <Spinner label="Loading floor tables..." />;

  const freeActiveTables = tables.filter((t) => t.isActive && !t.activeSession);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">Tables and dining sessions</h1>
          <p className="text-sm text-[#525252]">
            Configure physical seating, monitor live sessions, and close reconciled tables
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4" strokeWidth={1.75} />
          Add table
        </Button>
      </div>

      {tables.length === 0 ? (
        <EmptyState
          title="No tables configured"
          subtitle="Add your restaurant tables to generate permanent QR codes."
          action={<Button onClick={() => setCreateOpen(true)}>Add first table</Button>}
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tables.map((t) => {
            const active = t.activeSession;
            return (
              <Card key={t.id} className="p-5 flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-start justify-between">
                    <div>
                      <h2 className="text-base font-semibold text-[#171717]">
                        Table {t.tableNumber}
                      </h2>
                      <p className="text-xs text-[#737373]">
                        {t.section || 'Main'} · {t.capacity} seats
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!t.isActive ? (
                        <Badge tone="red">Inactive</Badge>
                      ) : active ? (
                        <Badge tone="accent">Active session</Badge>
                      ) : (
                        <Badge tone="green">Available</Badge>
                      )}
                    </div>
                  </div>

                  {active && (
                    <div className="rounded-lg border border-[#171717]/8 bg-[#fafafa] p-3 text-xs space-y-1.5">
                      <div className="flex items-center justify-between text-[#525252]">
                        <span className="inline-flex items-center gap-1">
                          <Users className="h-3.5 w-3.5" strokeWidth={1.75} />
                          Participants
                        </span>
                        <span className="font-mono font-medium tabular-nums text-[#171717]">
                          {active.participantCount}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[#525252]">
                        <span>Orders (open / total)</span>
                        <span className="font-mono font-medium tabular-nums text-[#171717]">
                          {active.openOrdersCount} / {active.orderCount}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[#525252]">
                        <span>Unpaid balance</span>
                        <span className="font-mono font-medium tabular-nums text-[#c2410c]">
                          {formatINR(active.unpaidAmountPaise)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-2 border-t border-[#171717]/8 pt-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => openEditTable(t)}
                  >
                    <Pencil className="h-3.5 w-3.5" strokeWidth={1.75} />
                    Edit
                  </Button>
                  {active && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleCloseSession(active.id)}
                      >
                        <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />
                        Close session
                      </Button>
                      {active.linkedTables && active.linkedTables.length > 1 && (
                        <Badge variant="info">
                          Combined: {active.linkedTables.map((lt) => lt.tableNumber).join(' + ')}
                        </Badge>
                      )}
                      {active.isPrimaryTable === false && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleDetachTable(active.id, t.id)}
                        >
                          Detach
                        </Button>
                      )}
                      {freeActiveTables.length > 0 && (
                        <select
                          aria-label={`Combine table with ${t.tableNumber}`}
                          defaultValue=""
                          onChange={(e) => {
                            if (e.target.value) {
                              void handleAttachTable(active.id, e.target.value);
                              e.target.value = '';
                            }
                          }}
                          className="h-8 rounded-lg border border-[#171717]/15 bg-white px-2 text-xs text-[#171717]"
                        >
                          <option value="">+ Combine table...</option>
                          {freeActiveTables.map((ft) => (
                            <option key={ft.id} value={ft.id}>
                              {ft.tableNumber} ({ft.capacity} seats)
                            </option>
                          ))}
                        </select>
                      )}
                      {freeActiveTables.length > 0 && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setTransferSource(t);
                            setTransferTargetId(freeActiveTables[0].id);
                          }}
                        >
                          <ArrowRightLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
                          Transfer
                        </Button>
                      )}
                    </>
                  )}

                  <Button
                    variant="ghost"
                    size="sm"
                    className="ml-auto"
                    onClick={() => handleToggleActive(t)}
                  >
                    {t.isActive ? (
                      <>
                        <PowerOff className="h-3.5 w-3.5" strokeWidth={1.75} />
                        Deactivate
                      </>
                    ) : (
                      <>
                        <Power className="h-3.5 w-3.5" strokeWidth={1.75} />
                        Activate
                      </>
                    )}
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Add dining table"
        description="A permanent unguessable QR token is generated automatically."
      >
        <form onSubmit={handleCreateTable} className="space-y-4">
          <Input
            label="Table number"
            required
            value={tableNumber}
            onChange={(e) => setTableNumber(e.target.value)}
            placeholder="A-1"
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Section"
              value={section}
              onChange={(e) => setSection(e.target.value)}
              placeholder="Main Hall"
            />
            <Input
              label="Capacity"
              type="number"
              min="1"
              max="40"
              required
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              Create table
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(transferSource)}
        onClose={() => setTransferSource(null)}
        title={`Transfer session from Table ${transferSource?.tableNumber || ''}`}
      >
        <form onSubmit={handleTransfer} className="space-y-4">
          <Select
            label="Destination table"
            value={transferTargetId}
            onChange={(e) => setTransferTargetId(e.target.value)}
          >
            {freeActiveTables.map((ft) => (
              <option key={ft.id} value={ft.id}>
                Table {ft.tableNumber} ({ft.section || 'Main'}, {ft.capacity} seats)
              </option>
            ))}
          </Select>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setTransferSource(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              Confirm transfer
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={`Edit Table ${editTarget?.tableNumber || ''}`}
        description="Permanent QR code token remains unchanged."
      >
        <form onSubmit={handleSaveTableEdit} className="space-y-4">
          <Input
            label="Table number"
            required
            value={editForm.tableNumber}
            onChange={(e) => setEditForm({ ...editForm, tableNumber: e.target.value })}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Section"
              value={editForm.section}
              onChange={(e) => setEditForm({ ...editForm, section: e.target.value })}
            />
            <Input
              label="Capacity"
              type="number"
              min="1"
              max="40"
              required
              value={editForm.capacity}
              onChange={(e) => setEditForm({ ...editForm, capacity: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              Save table
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
