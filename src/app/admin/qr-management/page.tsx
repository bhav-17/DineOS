'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import QRCode from 'qrcode';
import { Archive, Ban, Download, ExternalLink, FileText, RefreshCw } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Modal, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { QrPosterDesigner } from '@/components/admin/QrPosterDesigner';

interface TableRow {
  id: string;
  tableNumber: string;
  section: string | null;
  capacity: number;
  qrToken: string | null;
  qrRotatedAt?: string | null;
  qrRevokedAt?: string | null;
  isActive: boolean;
}

export default function AdminQrManagementPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [tables, setTables] = useState<TableRow[]>([]);
  const [restaurantSlug, setRestaurantSlug] = useState('');
  const [qrPreviews, setQrPreviews] = useState<Record<string, string>>({});
  const [regenId, setRegenId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<TableRow | null>(null);
  const [revoking, setRevoking] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const res = await fetch('/api/tables');
      const json = await res.json();
      if (res.ok) {
        const list: TableRow[] = json.tables || [];
        const slug: string = json.restaurantSlug || '';
        setTables(list);
        setRestaurantSlug(slug);

        const activeQrTables = list.filter((t): t is TableRow & { qrToken: string } =>
          !t.qrRevokedAt && Boolean(t.qrToken)
        );
        const entries = await Promise.all(
          activeQrTables.map(async (t) => {
            const url = `${window.location.origin}/r/${slug}/table/${t.qrToken}`;
            const dataUrl = await QRCode.toDataURL(url, { width: 220, margin: 1 });
            return [t.id, dataUrl] as const;
          })
        );
        setQrPreviews(Object.fromEntries(entries));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRegenerate = async (table: TableRow) => {
    setRegenId(table.id);
    try {
      const res = await fetch(`/api/tables/${table.id}/regenerate-qr`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not regenerate token', kind: 'error' });
        return;
      }
      toast({
        title: `New QR token issued for Table ${table.tableNumber}`,
        msg: 'Previous printed QR codes for this table are now invalid.',
        kind: 'success',
      });
      await loadData();
    } finally {
      setRegenId(null);
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      const res = await fetch(`/api/tables/${revokeTarget.id}/revoke-qr`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: json.error || 'Could not revoke QR token', kind: 'error' });
        return;
      }
      toast({
        title: `QR code revoked for Table ${revokeTarget.tableNumber}`,
        msg: 'Old printed QR codes can no longer start or join sessions. Issue a new QR when returning this table to service.',
        kind: 'success',
      });
      setRevokeTarget(null);
      await loadData();
    } finally {
      setRevoking(false);
    }
  };

  if (loading) return <Spinner label="Generating QR previews..." />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium text-[#171717]">QR code management</h1>
          <p className="text-sm text-[#525252]">
            Permanent cryptographic table URLs, rotation, revocation, bulk downloads, and printable sticker sheets
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <a
            href="/api/tables/qr-bundle?format=zip"
            download={`${restaurantSlug || 'restaurant'}-qr-pack.zip`}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#171717]/15 bg-white px-3.5 text-xs font-medium text-[#171717] hover:bg-[#f4f4f5]"
          >
            <Archive className="h-3.5 w-3.5" strokeWidth={1.75} />
            Download all (ZIP)
          </a>
          <a
            href="/api/tables/qr-bundle?format=pdf"
            download={`${restaurantSlug || 'restaurant'}-table-stickers.pdf`}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#c2410c] px-3.5 text-xs font-medium text-white hover:bg-[#9a3412]"
          >
            <FileText className="h-3.5 w-3.5" strokeWidth={1.75} />
            Printable sticker sheet (PDF)
          </a>
        </div>
      </div>

      <QrPosterDesigner
        restaurantSlug={restaurantSlug}
        tables={tables.filter((t) => t.isActive && !t.qrRevokedAt && t.qrToken)}
      />

      {tables.length === 0 ? (
        <EmptyState
          title="No tables available"
          subtitle="Create dining tables first to generate printable QR codes."
          action={
            <Link href="/admin/tables">
              <Button>Go to tables</Button>
            </Link>
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {tables.map((t) => {
            const isRevoked = Boolean(t.qrRevokedAt || !t.qrToken);
            const path = !isRevoked && t.qrToken ? `/r/${restaurantSlug}/table/${t.qrToken}` : null;
            return (
              <Card key={t.id} className="p-5 flex flex-col justify-between gap-4">
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-[#171717]">Table {t.tableNumber}</p>
                      <p className="text-xs text-[#737373]">
                        {t.section || 'Main'} · {t.capacity} seats
                      </p>
                    </div>
                    <Badge tone={isRevoked ? 'red' : t.isActive ? 'green' : 'red'}>
                      {isRevoked ? 'Revoked' : t.isActive ? 'Active' : 'Disabled'}
                    </Badge>
                  </div>

                  {isRevoked ? (
                    <div className="flex h-40 flex-col items-center justify-center rounded-xl border border-red-200 bg-red-50/60 p-4 text-center">
                      <Ban className="mb-2 h-7 w-7 text-[#dc2626]" strokeWidth={1.75} />
                      <p className="text-xs font-medium text-[#991b1b]">QR code revoked</p>
                      <p className="mt-1 text-[11px] text-[#7f1d1d]">
                        Old printed codes no longer resolve. Issue a new QR code to re-enable scanning.
                      </p>
                    </div>
                  ) : (
                    <>
                      {qrPreviews[t.id] && (
                        <div className="flex justify-center rounded-xl border border-[#171717]/8 bg-[#fafafa] p-3">
                          <Image
                            src={qrPreviews[t.id]}
                            alt={`QR code for Table ${t.tableNumber}`}
                            width={160}
                            height={160}
                            unoptimized
                            className="h-40 w-40 rounded-lg bg-white p-1"
                          />
                        </div>
                      )}

                      {path && (
                        <p className="truncate rounded-md bg-[#f4f4f5] px-2 py-1 text-[11px] font-mono text-[#525252]">
                          {path}
                        </p>
                      )}
                    </>
                  )}
                </div>

                <div className="space-y-2 border-t border-[#171717]/8 pt-3">
                  {!isRevoked && (
                    <div className="grid grid-cols-2 gap-2">
                      <a
                        href={`/api/tables/${t.id}/qr?format=png`}
                        download={`table-${t.tableNumber}-qr.png`}
                        className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-[#171717]/15 text-xs font-medium text-[#171717] hover:bg-[#f4f4f5]"
                      >
                        <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                        PNG
                      </a>
                      <a
                        href={`/api/tables/${t.id}/qr?format=svg`}
                        download={`table-${t.tableNumber}-qr.svg`}
                        className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-[#171717]/15 text-xs font-medium text-[#171717] hover:bg-[#f4f4f5]"
                      >
                        <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                        SVG
                      </a>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={regenId === t.id}
                      onClick={() => handleRegenerate(t)}
                      className="text-xs"
                    >
                      <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                      {isRevoked ? 'Issue new QR' : 'Regenerate'}
                    </Button>
                    {!isRevoked && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setRevokeTarget(t)}
                        className="text-xs text-[#dc2626] hover:bg-red-50 hover:text-[#b91c1c]"
                      >
                        <Ban className="h-3.5 w-3.5" strokeWidth={1.75} />
                        Revoke QR
                      </Button>
                    )}
                    {path && (
                      <Link
                        href={path}
                        target="_blank"
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#c2410c] hover:underline"
                      >
                        Test scan
                        <ExternalLink className="h-3 w-3" strokeWidth={1.75} />
                      </Link>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        isOpen={Boolean(revokeTarget)}
        onClose={() => {
          if (!revoking) setRevokeTarget(null);
        }}
        title={`Revoke QR code for Table ${revokeTarget?.tableNumber || ''}?`}
        description="Printed QR codes for this table will stop working immediately. Existing active sessions, orders, and receipts will not be affected."
      >
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => setRevokeTarget(null)}
            disabled={revoking}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="danger"
            loading={revoking}
            onClick={handleRevoke}
          >
            Revoke QR code
          </Button>
        </div>
      </Modal>
    </div>
  );
}
