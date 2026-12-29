'use client';

import React, { useEffect, useState } from 'react';
import { Award } from 'lucide-react';
import { Button, Card, Input, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';

interface LoyaltyProgramState {
  isEnabled: boolean;
  pointsPerUnit: number;
  currencyUnitPaise: number;
  minOrderPaise: number;
  pointValuePaise: number;
  minRedeemPoints: number;
}

export function LoyaltySettingsCard() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<LoyaltyProgramState>({
    isEnabled: false,
    pointsPerUnit: 1,
    currencyUnitPaise: 10000,
    minOrderPaise: 0,
    pointValuePaise: 100,
    minRedeemPoints: 100,
  });

  useEffect(() => {
    fetch('/api/admin/loyalty', { cache: 'no-store' })
      .then(async (res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json?.program) {
          setForm({
            isEnabled: Boolean(json.program.isEnabled),
            pointsPerUnit: Number(json.program.pointsPerUnit ?? 1),
            currencyUnitPaise: Number(json.program.currencyUnitPaise ?? 10000),
            minOrderPaise: Number(json.program.minOrderPaise ?? 0),
            pointValuePaise: Number(json.program.pointValuePaise ?? 100),
            minRedeemPoints: Number(json.program.minRedeemPoints ?? 100),
          });
        }
      })
      .finally(() => setLoading(false));
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch('/api/admin/loyalty', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json?.error || 'Failed to save loyalty settings', kind: 'error' });
        return;
      }
      toast({ title: 'Loyalty programme settings saved', kind: 'success' });
    } catch {
      toast({ title: 'Network error saving loyalty settings', kind: 'error' });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Card className="flex items-center justify-center p-6">
        <Spinner />
      </Card>
    );
  }

  return (
    <Card className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Award className="h-5 w-5 text-amber-500" />
          <div>
            <h2 className="text-base font-semibold text-neutral-900">Customer Loyalty Programme</h2>
            <p className="text-xs text-neutral-500">
              Reward returning customers with points they can redeem at checkout.
            </p>
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium text-neutral-800">
          <input
            type="checkbox"
            checked={form.isEnabled}
            onChange={(e) => setForm((f) => ({ ...f, isEnabled: e.target.checked }))}
            className="h-4 w-4 rounded border-neutral-300"
          />
          Enabled
        </label>
      </div>

      <form onSubmit={handleSave} className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-xs font-medium text-neutral-700">
            Points Earned Per Unit
          </label>
          <Input
            type="number"
            min={1}
            max={1000}
            value={form.pointsPerUnit}
            onChange={(e) => setForm((f) => ({ ...f, pointsPerUnit: Number(e.target.value) }))}
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-neutral-700">
            Currency Unit (Paise, e.g. 10000 = ₹100)
          </label>
          <Input
            type="number"
            min={100}
            step={100}
            value={form.currencyUnitPaise}
            onChange={(e) => setForm((f) => ({ ...f, currencyUnitPaise: Number(e.target.value) }))}
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-neutral-700">
            Minimum Eligible Order (Paise)
          </label>
          <Input
            type="number"
            min={0}
            step={100}
            value={form.minOrderPaise}
            onChange={(e) => setForm((f) => ({ ...f, minOrderPaise: Number(e.target.value) }))}
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-neutral-700">
            Redemption Value Per Point (Paise, e.g. 100 = ₹1)
          </label>
          <Input
            type="number"
            min={1}
            value={form.pointValuePaise}
            onChange={(e) => setForm((f) => ({ ...f, pointValuePaise: Number(e.target.value) }))}
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-neutral-700">
            Minimum Points to Redeem
          </label>
          <Input
            type="number"
            min={1}
            value={form.minRedeemPoints}
            onChange={(e) => setForm((f) => ({ ...f, minRedeemPoints: Number(e.target.value) }))}
          />
        </div>
        <div className="flex items-end">
          <Button type="submit" disabled={saving}>
            {saving ? 'Saving...' : 'Save Loyalty Settings'}
          </Button>
        </div>
      </form>
    </Card>
  );
}
