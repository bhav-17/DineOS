'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download, LogOut, User } from 'lucide-react';
import { CustomerLoyaltyCard } from '@/components/customer/CustomerLoyaltyCard';
import { Button, Card, Input, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { useLocale } from '@/contexts/LocaleContext';

interface ProfileState {
  id: string;
  email: string | null;
  fullName: string | null;
  phone: string | null;
}

export default function CustomerProfilePage() {
  const router = useRouter();
  const { toast } = useToast();
  const { t } = useLocale();
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<ProfileState | null>(null);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  useEffect(() => {
    fetch('/api/customer/profile', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json();
      })
      .then((json) => {
        if (json?.profile) {
          setProfile(json.profile);
          setFullName(json.profile.fullName || '');
          setPhone(json.profile.phone || '');
        }
      })
      .finally(() => setLoading(false));
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch('/api/customer/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName, phone }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: t('profile.saveFailed'), kind: 'error' });
        return;
      }
      setProfile(json.profile);
      toast({ title: t('profile.saved'), kind: 'success' });
    } finally {
      setSaving(false);
    }
  };

  const handleSignOut = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  };

  const handleExportData = async () => {
    setExportError('');
    setExporting(true);
    try {
      const res = await fetch('/api/customer/data-export', { cache: 'no-store' });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || 'Could not export your data. Please try again.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `dineos-data-export-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({ title: 'Your data export download started.', kind: 'success' });
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Could not export your data. Please try again.'
      );
    } finally {
      setExporting(false);
    }
  };

  if (loading) return <Spinner label={t('profile.loading')} />;

  return (
    <div className="max-w-lg space-y-6">
      <div>
        <h1 className="text-2xl font-medium tracking-tight text-[#1f1b16]">{t('profile.title')}</h1>
        <p className="text-xs text-[#5e554a]">
          {t('profile.subtitle')}
        </p>
      </div>

      {!profile ? (
        <Card className="p-6 space-y-3">
          <div className="flex items-center gap-2 text-sm font-medium text-[#171717]">
            <User className="h-4 w-4 text-[#c2410c]" strokeWidth={1.75} />
            <span>{t('profile.guest')}</span>
          </div>
          <p className="text-xs text-[#525252]">
            {t('profile.guestDescription')}
          </p>
          <Link
            href="/login?next=/customer/profile"
            className="inline-flex min-h-10 items-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white"
          >
            {t('profile.signIn')}
          </Link>
        </Card>
      ) : (
        <Card className="p-6 space-y-5">
          <form onSubmit={handleSave} className="space-y-4">
            <Input label={t('profile.email')} value={profile.email || ''} disabled />
            <Input
              label={t('profile.fullName')}
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
            <Input
              label={t('profile.phone')}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
            />
            <div className="flex items-center justify-between pt-2">
              <Button type="button" variant="outline" onClick={handleSignOut}>
                <LogOut className="h-4 w-4" strokeWidth={1.75} />
                {t('profile.signOut')}
              </Button>
              <Button type="submit" loading={saving}>
                {t('profile.save')}
              </Button>
            </div>
          </form>
        </Card>
      )}
      {profile && <CustomerLoyaltyCard />}
      {profile && (
        <Card className="p-6 space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-[#171717]">Download your data</h2>
            <p className="mt-1 text-xs text-[#525252]">
              Export a portable JSON copy of your profile, orders, receipts metadata, payment
              summaries, and feedback across restaurants.
            </p>
          </div>
          {exportError && (
            <p role="alert" className="text-xs text-red-700">
              {exportError}
            </p>
          )}
          <div>
            <Button
              type="button"
              variant="outline"
              loading={exporting}
              onClick={() => void handleExportData()}
            >
              <Download className="h-4 w-4" strokeWidth={1.75} />
              {exportError ? 'Retry export' : 'Export my data (JSON)'}
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
