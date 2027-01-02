'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Button, Card, Input, Select, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';

interface Branch {
  id: string;
  slug: string;
  name: string;
  address: string;
  phone: string;
  email: string | null;
  timezone: string;
  openingHours: Record<string, string>;
  isActive: boolean;
  viewerRole: string | null;
  canSwitch: boolean;
  isCurrent: boolean;
}

interface OrganisationPayload {
  organisation: { id: string; name: string; slug: string; isOwner: boolean };
  branches: Branch[];
}

interface AnalyticsPayload {
  consolidated: {
    branchCount: number;
    verifiedRevenuePaise: number;
    totalOrders: number;
    averageOrderValuePaise: number;
    pendingOrdersCount: number;
    lowStockCount: number;
    averageRating: number | null;
  };
  branches: Array<{
    branchId: string;
    branchName: string;
    isActive: boolean;
    analytics: {
      verifiedRevenuePaise: number;
      totalOrders: number;
      averageOrderValuePaise: number;
      averageRating: number | null;
    };
  }>;
}

const rupees = (paise: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);

export default function AdminBranchesPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [data, setData] = useState<OrganisationPayload | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null);
  const [range, setRange] = useState('7d');
  const [form, setForm] = useState({
    name: '',
    slug: '',
    address: '',
    phone: '',
    email: '',
    timezone: 'Asia/Kolkata',
    restaurantType: 'DINE_IN',
    openingHours: '09:00-23:00',
  });
  const [newOwnerEmail, setNewOwnerEmail] = useState('');

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/branches');
    const json = await res.json();
    if (!res.ok) {
      toast({ title: json.error || 'Could not load branches', kind: 'error' });
      return;
    }
    setData(json);
  }, [toast]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await load();
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  useEffect(() => {
    fetch(`/api/admin/branches/analytics?range=${range}`)
      .then((r) => r.json())
      .then((json) => {
        if (json.consolidated) setAnalytics(json);
      })
      .catch(() => undefined);
  }, [range]);

  if (loading) return <Spinner label="Loading branches..." />;
  if (!data) return <Card className="p-6 text-sm text-[#525252]">Could not load branches.</Card>;

  const isOwner = data.organisation.isOwner;

  const switchBranch = async (branch: Branch) => {
    setBusy(branch.id);
    try {
      const res = await fetch('/api/auth/select-restaurant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ restaurantId: branch.id }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Failed to switch branch', kind: 'error' });
        return;
      }
      toast({ title: `Now managing ${branch.name}`, kind: 'success' });
      router.push(json.redirectTo || '/admin');
      router.refresh();
    } catch {
      toast({ title: 'Network error switching branch', kind: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const createBranch = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('create');
    try {
      const hours = Object.fromEntries(
        ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, form.openingHours])
      );
      const res = await fetch('/api/admin/branches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, openingHours: hours }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Failed to create branch', kind: 'error' });
        return;
      }
      toast({ title: 'Branch created with its own menu, tables and staff', kind: 'success' });
      setForm({ ...form, name: '', slug: '', address: '', phone: '', email: '' });
      await load();
    } catch {
      toast({ title: 'Network error creating branch', kind: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const setActive = async (branch: Branch) => {
    setBusy(branch.id);
    try {
      const res = await fetch('/api/admin/branches', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'setActive', branchId: branch.id, isActive: !branch.isActive }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Failed to update branch', kind: 'error' });
        return;
      }
      toast({
        title: branch.isActive ? 'Branch deactivated' : 'Branch activated',
        kind: 'success',
      });
      await load();
    } catch {
      toast({ title: 'Network error updating branch', kind: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const transferOwnership = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('transfer');
    try {
      const res = await fetch('/api/admin/branches', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'transferOwnership', newOwnerEmail }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Failed to transfer ownership', kind: 'error' });
        return;
      }
      toast({ title: 'Organisation ownership transferred', kind: 'success' });
      setNewOwnerEmail('');
      await load();
    } catch {
      toast({ title: 'Network error transferring ownership', kind: 'error' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-2xl font-medium text-[#171717]">Branches</h1>
        <p className="text-sm text-[#525252]">
          {data.organisation.name} locations. Each branch keeps its own menu, tables, staff,
          hours, orders and inventory. Switching changes which branch you are managing.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {data.branches.map((branch) => (
          <Card key={branch.id} className="p-5 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-medium text-[#171717] truncate">{branch.name}</h2>
                <p className="text-xs font-mono text-[#737373]">/{branch.slug}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                {branch.isCurrent && <Badge tone="green">Current</Badge>}
                <Badge tone={branch.isActive ? 'neutral' : 'amber'}>
                  {branch.isActive ? 'Active' : 'Inactive'}
                </Badge>
              </div>
            </div>
            <p className="text-sm text-[#525252]">{branch.address}</p>
            <p className="text-xs text-[#737373]">
              {branch.phone} · {branch.timezone} · Hours {branch.openingHours.mon ?? 'Not set'}
              {branch.viewerRole ? ` · Your role ${branch.viewerRole}` : ''}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={!branch.canSwitch || branch.isCurrent}
                loading={busy === branch.id}
                onClick={() => switchBranch(branch)}
              >
                {branch.isCurrent ? 'Managing this branch' : 'Switch to branch'}
              </Button>
              {isOwner && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={busy === branch.id}
                  onClick={() => setActive(branch)}
                >
                  {branch.isActive ? 'Deactivate' : 'Activate'}
                </Button>
              )}
            </div>
          </Card>
        ))}
      </div>

      <Card className="p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-medium text-[#171717]">Consolidated analytics</h2>
          <Select label="Range" value={range} onChange={(e) => setRange(e.target.value)}>
            <option value="today">Today</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
            <option value="90d">Last 90 days</option>
          </Select>
        </div>
        {analytics ? (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <p className="text-xs text-[#737373]">Verified revenue</p>
                <p className="text-xl font-medium text-[#171717]">
                  {rupees(analytics.consolidated.verifiedRevenuePaise)}
                </p>
              </div>
              <div>
                <p className="text-xs text-[#737373]">Orders across {analytics.consolidated.branchCount} branches</p>
                <p className="text-xl font-medium text-[#171717]">{analytics.consolidated.totalOrders}</p>
              </div>
              <div>
                <p className="text-xs text-[#737373]">Average order value</p>
                <p className="text-xl font-medium text-[#171717]">
                  {rupees(analytics.consolidated.averageOrderValuePaise)}
                </p>
              </div>
            </div>
            <div className="space-y-2">
              {analytics.branches.map((entry) => (
                <div
                  key={entry.branchId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#171717]/10 px-3.5 py-2.5 text-sm"
                >
                  <span className="font-medium text-[#171717]">
                    {entry.branchName}
                    {!entry.isActive && <span className="text-[#737373]"> (inactive)</span>}
                  </span>
                  <span className="text-[#525252]">
                    {rupees(entry.analytics.verifiedRevenuePaise)} · {entry.analytics.totalOrders}{' '}
                    orders · {rupees(entry.analytics.averageOrderValuePaise)} average
                    {entry.analytics.averageRating
                      ? ` · ${entry.analytics.averageRating} rating`
                      : ''}
                  </span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="text-sm text-[#525252]">Analytics are not available for this range.</p>
        )}
      </Card>

      {isOwner ? (
        <>
          <form onSubmit={createBranch}>
            <Card className="p-6 space-y-4">
              <h2 className="text-base font-medium text-[#171717]">Add a branch</h2>
              <p className="text-xs text-[#525252]">
                The new branch starts empty and independent. Add its menu, tables and staff after
                switching to it.
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="Branch name"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
                <Input
                  label="Branch slug"
                  required
                  value={form.slug}
                  onChange={(e) => setForm({ ...form, slug: e.target.value })}
                  hint="Lowercase letters, numbers and hyphens"
                />
                <Input
                  label="Address"
                  required
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                />
                <Input
                  label="Phone"
                  required
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
                <Input
                  label="Email"
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                />
                <Input
                  label="Opening hours, every day"
                  value={form.openingHours}
                  onChange={(e) => setForm({ ...form, openingHours: e.target.value })}
                  hint="For example 09:00-23:00. Refine per day in Settings after switching."
                />
                <Select
                  label="Branch type"
                  value={form.restaurantType}
                  onChange={(e) => setForm({ ...form, restaurantType: e.target.value })}
                >
                  <option value="DINE_IN">Dine in</option>
                  <option value="CAFE">Cafe</option>
                  <option value="QSR">QSR</option>
                  <option value="BAR">Bar</option>
                  <option value="FINE_DINING">Fine dining</option>
                  <option value="CLOUD_KITCHEN">Cloud kitchen</option>
                </Select>
                <Input
                  label="Timezone"
                  value={form.timezone}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                />
              </div>
              <div className="flex justify-end">
                <Button type="submit" loading={busy === 'create'}>
                  Create branch
                </Button>
              </div>
            </Card>
          </form>

          <form onSubmit={transferOwnership}>
            <Card className="p-6 space-y-4">
              <h2 className="text-base font-medium text-[#171717]">Transfer ownership</h2>
              <p className="text-xs text-[#525252]">
                The new owner must already have a DineOS account. They become owner of every
                branch and you become a manager on each branch.
              </p>
              <Input
                label="New owner account email"
                type="email"
                required
                value={newOwnerEmail}
                onChange={(e) => setNewOwnerEmail(e.target.value)}
              />
              <div className="flex justify-end">
                <Button type="submit" variant="outline" loading={busy === 'transfer'}>
                  Transfer ownership
                </Button>
              </div>
            </Card>
          </form>
        </>
      ) : (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          Only the organisation owner can add branches, change branch status, or transfer
          ownership. You can switch between branches you are assigned to.
        </div>
      )}
    </div>
  );
}
