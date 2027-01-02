'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { FileText } from 'lucide-react';
import { Button, Card, Input, Select } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import {
  POSTER_LAYOUTS, POSTER_LOGO_MAX_BYTES, posterRequestSchema, readableTextOn, type PosterLayout,
} from '@/lib/qr/poster-design';

type TableOption = { id: string; tableNumber: string };
type Form = {
  layout: PosterLayout; displayName: string; heading: string; instructions: string;
  primaryColor: string; accentColor: string;
};
const DEFAULTS: Form = {
  layout: 'A5_POSTER', displayName: '', heading: 'Scan to see our menu',
  instructions: 'Open your phone camera and point it at the code to view the menu, order and pay.',
  primaryColor: '#171717', accentColor: '#c2410c',
};

export function QrPosterDesigner({ tables, restaurantSlug }: { tables: TableOption[]; restaurantSlug: string }) {
  const { toast } = useToast();
  const [form, setForm] = useState<Form>(DEFAULTS);
  const [target, setTarget] = useState('RESTAURANT');
  const [logo, setLogo] = useState<File | null>(null);
  const [logoError, setLogoError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState('');

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  function change(patch: Partial<Form>) {
    setForm((current) => ({ ...current, ...patch }));
    // The old preview no longer shows what would be downloaded.
    setPreview('');
  }

  function chooseLogo(input: HTMLInputElement) {
    const file = input.files?.[0] ?? null;
    setPreview('');
    setLogoError('');
    if (file && file.size > POSTER_LOGO_MAX_BYTES) {
      setLogoError('The logo must be 2 MB or less.');
      input.value = '';
      setLogo(null);
      return;
    }
    setLogo(file);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = posterRequestSchema.safeParse({
      ...form,
      target: target === 'RESTAURANT' || target === 'ALL_TABLES' ? { type: target } : { type: 'TABLE', tableId: target },
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message || 'Check the poster design.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const body = new FormData();
      body.set('design', JSON.stringify(parsed.data));
      if (logo) body.set('logo', logo);
      const res = await fetch('/api/tables/qr-posters', { method: 'POST', body });
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        throw new Error(json?.error || 'Could not create the posters.');
      }
      setPreview(URL.createObjectURL(await res.blob()));
      toast({ title: 'Posters are ready', msg: 'Scan a printed copy before you put them up.', kind: 'success' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the posters.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h2 className="text-base font-semibold text-[#171717]">Branded posters</h2>
        <p className="text-sm text-[#525252]">
          Print-ready PDF with your name, logo and colours. Codes always open your own DineOS pages, whatever the design.
        </p>
      </div>
      <form className="grid gap-4 md:grid-cols-2" onSubmit={submit}>
        <Select label="Code opens" value={target} onChange={(e) => { setTarget(e.target.value); setPreview(''); }}>
          <option value="RESTAURANT">Restaurant menu page</option>
          {tables.length > 0 && <option value="ALL_TABLES">Every active table, one code each</option>}
          {tables.map((t) => <option key={t.id} value={t.id}>Table {t.tableNumber}</option>)}
        </Select>
        <Select label="Layout" value={form.layout} onChange={(e) => change({ layout: e.target.value as PosterLayout })}>
          {Object.entries(POSTER_LAYOUTS).map(([value, { label, description }]) =>
            <option key={value} value={value}>{label}: {description}</option>)}
        </Select>
        <Input label="Name on the poster (optional)" maxLength={60} value={form.displayName}
          hint="Leave empty to use your restaurant name." onChange={(e) => change({ displayName: e.target.value })} />
        <Input label="Heading (optional)" maxLength={60} value={form.heading} onChange={(e) => change({ heading: e.target.value })} />
        <div className="md:col-span-2">
          <Input label="Instructions (optional)" maxLength={200} value={form.instructions}
            hint="Latin letters only." onChange={(e) => change({ instructions: e.target.value })} />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Input label="Main colour" type="color" className="p-1" value={form.primaryColor}
            onChange={(e) => change({ primaryColor: e.target.value })} />
          <Input label="Accent colour" type="color" className="p-1" value={form.accentColor}
            onChange={(e) => change({ accentColor: e.target.value })} />
        </div>
        <Input label="Logo (optional)" type="file" accept="image/png,image/jpeg,image/webp" className="py-1.5"
          hint="PNG, JPEG or WebP, up to 2 MB, 64 to 4000 pixels per side. It is not stored."
          error={logoError || undefined} onChange={(e) => chooseLogo(e.target)} />
        <div className="flex flex-wrap items-center gap-2 text-xs md:col-span-2" aria-hidden="true">
          <span className="rounded-md px-3 py-1.5 font-semibold"
            style={{ backgroundColor: form.primaryColor, color: readableTextOn(form.primaryColor) }}>Header</span>
          <span className="rounded-md px-3 py-1.5 font-semibold"
            style={{ backgroundColor: form.accentColor, color: readableTextOn(form.accentColor) }}>Table label</span>
        </div>
        {error && <p role="alert" className="text-sm text-[#b91c1c] md:col-span-2">{error}</p>}
        <div className="flex flex-wrap items-center gap-3 md:col-span-2">
          <Button type="submit" loading={busy}>
            <FileText className="h-3.5 w-3.5" strokeWidth={1.75} />
            Create posters
          </Button>
          {preview && <>
            <a href={preview} download={`${restaurantSlug || 'restaurant'}-qr-posters.pdf`}
              className="text-sm font-medium text-[#c2410c] underline">Download PDF</a>
            <a href={preview} target="_blank" rel="noreferrer"
              className="text-sm font-medium text-[#c2410c] underline">Open preview</a>
          </>}
        </div>
      </form>
    </Card>
  );
}
