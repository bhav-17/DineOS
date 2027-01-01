'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CheckCircle2, Edit3, Plus, Power, Wrench } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input, Modal, Select, Spinner } from '@/components/ui/primitives';
import { requestJson } from '@/lib/http/request-json';
import {
  EQUIPMENT_CATEGORIES,
  EQUIPMENT_OPERATIONAL_STATUSES,
  formatEquipmentEnumLabel,
  partitionMaintenanceRecords,
  type EquipmentCategory,
  type EquipmentMaintenanceRecord,
  type EquipmentOperationalStatus,
  type EquipmentWorkspaceData,
  type RestaurantEquipment,
} from '@/services/equipment/logic';

type Props = { memberId: string };

async function callEquipmentApi<T>(memberId: string, path: string, options: RequestInit = {}): Promise<T> {
  const { ok, body } = await requestJson(
    path,
    {
      ...options,
      cache: 'no-store',
      headers: {
        'X-Equipment-Member': memberId,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    },
    15000
  ).catch(() => {
    throw new Error('Connection interrupted. Refresh the page and try again.');
  });
  if (!ok || !body) {
    throw new Error((body as { error?: string })?.error || 'Request failed.');
  }
  return body as T;
}

export function EquipmentWorkspace({ memberId }: Props) {
  const queryClient = useQueryClient();
  const [equipmentModalOpen, setEquipmentModalOpen] = useState(false);
  const [editingEquipment, setEditingEquipment] = useState<RestaurantEquipment | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<EquipmentCategory>('REFRIGERATION');
  const [identifier, setIdentifier] = useState('');
  const [purchaseDate, setPurchaseDate] = useState('');
  const [operationalStatus, setOperationalStatus] =
    useState<EquipmentOperationalStatus>('OPERATIONAL');
  const [notes, setNotes] = useState('');
  const [equipmentError, setEquipmentError] = useState<string | null>(null);

  const [maintEquipmentId, setMaintEquipmentId] = useState('');
  const [maintMode, setMaintMode] = useState<'SCHEDULED' | 'COMPLETED'>('SCHEDULED');
  const [maintDate, setMaintDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [maintStaffId, setMaintStaffId] = useState('');
  const [maintDesc, setMaintDesc] = useState('');
  const [maintError, setMaintError] = useState<string | null>(null);

  const workspaceQuery = useQuery({
    queryKey: ['admin-equipment-workspace', memberId],
    queryFn: () => callEquipmentApi<EquipmentWorkspaceData>(memberId, '/api/admin/equipment'),
  });

  const saveEquipmentMutation = useMutation({
    mutationFn: () => {
      if (!name.trim()) throw new Error('Equipment name is required.');
      if (!identifier.trim()) throw new Error('Equipment identifier is required.');
      const payload = {
        name: name.trim(),
        category,
        identifier: identifier.trim(),
        purchaseDate: purchaseDate || null,
        operationalStatus,
        notes: notes.trim(),
      };
      if (editingEquipment) {
        return callEquipmentApi(memberId, `/api/admin/equipment/${editingEquipment.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return callEquipmentApi(memberId, '/api/admin/equipment', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      setEquipmentModalOpen(false);
      setEquipmentError(null);
      queryClient.invalidateQueries({ queryKey: ['admin-equipment-workspace', memberId] });
    },
    onError: (err: Error) => setEquipmentError(err.message),
  });

  const toggleActiveMutation = useMutation({
    mutationFn: (item: RestaurantEquipment) =>
      callEquipmentApi(memberId, `/api/admin/equipment/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !item.isActive }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-equipment-workspace', memberId] });
    },
  });

  const createMaintMutation = useMutation({
    mutationFn: () => {
      if (!maintEquipmentId) throw new Error('Select an active equipment item.');
      if (!maintDesc.trim()) throw new Error('Maintenance description is required.');
      if (!maintDate) throw new Error('Date is required.');
      return callEquipmentApi(memberId, '/api/admin/equipment/maintenance', {
        method: 'POST',
        body: JSON.stringify({
          equipmentId: maintEquipmentId,
          status: maintMode,
          scheduledDate: maintMode === 'SCHEDULED' ? maintDate : null,
          serviceDate: maintMode === 'COMPLETED' ? maintDate : null,
          description: maintDesc.trim(),
          responsibleMemberId: maintStaffId || null,
        }),
      });
    },
    onSuccess: () => {
      setMaintDesc('');
      setMaintError(null);
      queryClient.invalidateQueries({ queryKey: ['admin-equipment-workspace', memberId] });
    },
    onError: (err: Error) => setMaintError(err.message),
  });

  const completeMaintMutation = useMutation({
    mutationFn: (record: EquipmentMaintenanceRecord) =>
      callEquipmentApi(memberId, `/api/admin/equipment/maintenance/${record.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'COMPLETE',
          serviceDate: workspaceQuery.data?.today || new Date().toISOString().slice(0, 10),
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-equipment-workspace', memberId] });
    },
  });

  const openCreateModal = () => {
    setEditingEquipment(null);
    setName('');
    setCategory('REFRIGERATION');
    setIdentifier('');
    setPurchaseDate('');
    setOperationalStatus('OPERATIONAL');
    setNotes('');
    setEquipmentError(null);
    setEquipmentModalOpen(true);
  };

  const openEditModal = (item: RestaurantEquipment) => {
    setEditingEquipment(item);
    setName(item.name);
    setCategory(item.category);
    setIdentifier(item.identifier);
    setPurchaseDate(item.purchaseDate ?? '');
    setOperationalStatus(item.operationalStatus);
    setNotes(item.notes);
    setEquipmentError(null);
    setEquipmentModalOpen(true);
  };

  const equipment = workspaceQuery.data?.equipment ?? [];
  const activeEquipment = equipment.filter((e) => e.isActive);
  const staff = workspaceQuery.data?.staff ?? [];
  const records = workspaceQuery.data?.records ?? [];
  const { overdue, upcoming, history } = partitionMaintenanceRecords(records);

  const statusTone = (status: EquipmentOperationalStatus) => {
    if (status === 'OPERATIONAL') return 'green';
    if (status === 'NEEDS_SERVICE') return 'amber';
    return 'red';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-neutral-900">Equipment & Maintenance</h1>
          <p className="text-sm text-neutral-600">
            Track kitchen and facility equipment, scheduled maintenance, and service history.
          </p>
        </div>
        <Button onClick={openCreateModal}>
          <Plus className="mr-1.5 h-4 w-4" />
          Register equipment
        </Button>
      </div>

      <Card className="p-4 sm:p-5 space-y-4">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 text-[#c2410c]" />
          <h2 className="text-sm font-semibold text-neutral-900">
            Schedule Maintenance or Log Service
          </h2>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end">
          <Select
            label="Equipment"
            value={maintEquipmentId}
            onChange={(e) => setMaintEquipmentId(e.target.value)}
          >
            <option value="">Select equipment…</option>
            {activeEquipment.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.identifier})
              </option>
            ))}
          </Select>

          <Select
            label="Record type"
            value={maintMode}
            onChange={(e) => setMaintMode(e.target.value as 'SCHEDULED' | 'COMPLETED')}
          >
            <option value="SCHEDULED">Schedule upcoming</option>
            <option value="COMPLETED">Log completed service</option>
          </Select>

          <Input
            label={maintMode === 'SCHEDULED' ? 'Scheduled date' : 'Service date'}
            type="date"
            value={maintDate}
            onChange={(e) => setMaintDate(e.target.value)}
          />

          <Select
            label="Responsible staff (optional)"
            value={maintStaffId}
            onChange={(e) => setMaintStaffId(e.target.value)}
          >
            <option value="">Unassigned</option>
            {staff.map((s) => (
              <option key={s.memberId} value={s.memberId}>
                {s.name} ({s.role})
              </option>
            ))}
          </Select>

          <Button
            onClick={() => createMaintMutation.mutate()}
            loading={createMaintMutation.isPending}
            disabled={activeEquipment.length === 0}
          >
            {maintMode === 'SCHEDULED' ? 'Schedule' : 'Log service'}
          </Button>
        </div>
        <Input
          label="Service description"
          value={maintDesc}
          onChange={(e) => setMaintDesc(e.target.value)}
          placeholder="e.g., Clean condenser coils and verify thermostat calibration"
        />
        {maintError && (
          <p role="alert" className="text-xs text-red-700">
            {maintError}
          </p>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-neutral-900">Equipment Register</h2>
            <span className="text-xs text-neutral-500">{equipment.length} total</span>
          </div>

          {workspaceQuery.isLoading ? (
            <div className="flex justify-center py-8">
              <Spinner />
            </div>
          ) : equipment.length === 0 ? (
            <EmptyState
              icon={<Wrench className="h-6 w-6" />}
              title="No equipment registered"
              subtitle="Register refrigerators, ovens, and appliances to track maintenance."
            />
          ) : (
            <ul className="divide-y divide-black/10">
              {equipment.map((item) => (
                <li key={item.id} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-sm text-neutral-900">{item.name}</span>
                        <Badge tone="neutral">{item.identifier}</Badge>
                        <Badge tone={statusTone(item.operationalStatus)}>
                          {formatEquipmentEnumLabel(item.operationalStatus)}
                        </Badge>
                        {!item.isActive && <Badge tone="red">Deactivated</Badge>}
                      </div>
                      <p className="mt-1 text-xs text-neutral-600">
                        {formatEquipmentEnumLabel(item.category)}
                        {item.purchaseDate ? ` · Purchased ${item.purchaseDate}` : ''}
                      </p>
                      {item.notes && <p className="mt-0.5 text-xs text-neutral-500">{item.notes}</p>}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button variant="outline" size="sm" onClick={() => openEditModal(item)}>
                        <Edit3 className="h-3.5 w-3.5 mr-1" />
                        Edit
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => toggleActiveMutation.mutate(item)}
                        disabled={toggleActiveMutation.isPending}
                      >
                        <Power className="h-3.5 w-3.5 mr-1" />
                        {item.isActive ? 'Deactivate' : 'Reactivate'}
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-6">
          <Card className="p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-900">
                Overdue & Upcoming Maintenance
              </h2>
              <div className="flex gap-2 text-xs">
                {overdue.length > 0 && <Badge tone="red">{overdue.length} overdue</Badge>}
                <Badge tone="blue">{upcoming.length} upcoming</Badge>
              </div>
            </div>

            {overdue.length === 0 && upcoming.length === 0 ? (
              <EmptyState
                icon={<CheckCircle2 className="h-6 w-6" />}
                title="No pending maintenance"
                subtitle="Scheduled maintenance tasks will appear here."
              />
            ) : (
              <ul className="divide-y divide-black/10">
                {[...overdue, ...upcoming].map((rec) => (
                  <li key={rec.id} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-sm text-neutral-900">
                            {rec.equipmentName} ({rec.equipmentIdentifier})
                          </span>
                          {rec.isOverdue ? (
                            <Badge tone="red">
                              <AlertTriangle className="mr-1 h-3 w-3" />
                              Overdue
                            </Badge>
                          ) : (
                            <Badge tone="blue">Upcoming</Badge>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-neutral-700">{rec.description}</p>
                        <p className="mt-0.5 text-xs text-neutral-500">
                          Due {rec.scheduledDate}
                          {rec.responsibleName ? ` · ${rec.responsibleName}` : ''}
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => completeMaintMutation.mutate(rec)}
                        disabled={completeMaintMutation.isPending}
                      >
                        Mark completed
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-900">Service History</h2>
              <span className="text-xs text-neutral-500">{history.length} records</span>
            </div>
            {history.length === 0 ? (
              <p className="text-xs text-neutral-500">No historical service records yet.</p>
            ) : (
              <ul className="divide-y divide-black/10">
                {history.map((rec) => (
                  <li key={rec.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium text-neutral-900">
                        {rec.equipmentName} ({rec.equipmentIdentifier})
                      </span>
                      <Badge tone={rec.status === 'COMPLETED' ? 'green' : 'neutral'}>
                        {formatEquipmentEnumLabel(rec.status)}
                      </Badge>
                    </div>
                    <p className="text-xs text-neutral-700">{rec.description}</p>
                    <p className="text-xs text-neutral-500">
                      {rec.serviceDate ? `Serviced ${rec.serviceDate}` : `Scheduled ${rec.scheduledDate}`}
                      {rec.responsibleName ? ` · ${rec.responsibleName}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <Modal
        isOpen={equipmentModalOpen}
        onClose={() => setEquipmentModalOpen(false)}
        title={editingEquipment ? 'Edit Equipment' : 'Register Equipment'}
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            saveEquipmentMutation.mutate();
          }}
        >
          <Input
            label="Equipment name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Walk-in Chiller"
            required
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value as EquipmentCategory)}
            >
              {EQUIPMENT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {formatEquipmentEnumLabel(c)}
                </option>
              ))}
            </Select>
            <Input
              label="Identifier / Serial"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="e.g., FRIDGE-01"
              required
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Purchase date (optional)"
              type="date"
              value={purchaseDate}
              onChange={(e) => setPurchaseDate(e.target.value)}
            />
            <Select
              label="Operational status"
              value={operationalStatus}
              onChange={(e) => setOperationalStatus(e.target.value as EquipmentOperationalStatus)}
            >
              {EQUIPMENT_OPERATIONAL_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {formatEquipmentEnumLabel(s)}
                </option>
              ))}
            </Select>
          </div>
          <Input
            label="Notes (optional)"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Model, warranty, or location notes"
          />

          {equipmentError && (
            <p role="alert" className="text-xs text-red-700">
              {equipmentError}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setEquipmentModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={saveEquipmentMutation.isPending}>
              {editingEquipment ? 'Save changes' : 'Register'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
