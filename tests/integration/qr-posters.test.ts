import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import QRCode from 'qrcode';
import sharp from 'sharp';

const mocks = vi.hoisted(() => ({ access: vi.fn(), db: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth/session', () => ({
  AuthError: class AuthError extends Error { statusCode = 403; },
  requireRestaurantAccess: mocks.access,
}));
vi.mock('@/lib/db', async (original) => ({ ...(await original<typeof import('@/lib/db')>()), requireSupabaseDb: mocks.db }));
import { POST } from '@/app/api/tables/qr-posters/route';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { POSTER_LAYOUTS } from '@/lib/qr/poster-design';
import { buildTableQrUrl } from '@/services/tables';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const REVOKED = '33333333-3333-4333-8333-333333333333';
const FOREIGN = '44444444-4444-4444-8444-444444444444';
type Row = { id: string; restaurant_id: string; table_number: string; qr_token: string | null; qr_revoked_at: string | null; is_active: boolean };
const row = (id: string, table_number: string, extra: Partial<Row> = {}): Row =>
  ({ id, restaurant_id: 'r1', table_number, qr_token: 'token-' + table_number, qr_revoked_at: null, is_active: true, ...extra });
let data: Row[];

/** Applies the filters the route asks for, so a missing tenant filter would show. */
function fakeDb() {
  let found = data;
  const query = {
    select: () => query, order: () => query, not: () => query,
    eq: (key: keyof Row, value: unknown) => { found = found.filter((r) => r[key] === value); return query; },
    is: (key: keyof Row, value: unknown) => { found = found.filter((r) => r[key] === value); return query; },
    returns: async () => ({ data: found, error: null }),
    maybeSingle: async () => ({ data: found[0] ?? null, error: null }),
  };
  return { from: () => query };
}

const design = {
  layout: 'A5_POSTER', displayName: '', heading: 'Scan to order', instructions: 'Use your camera.',
  primaryColor: '#123456', accentColor: '#ffcc00', target: { type: 'ALL_TABLES' },
};
function send(change: object = {}, logo?: Buffer | string) {
  const body = new FormData();
  body.set('design', JSON.stringify({ ...design, ...change }));
  if (typeof logo === 'string') body.set('logo', logo);
  else if (logo) body.set('logo', new Blob([new Uint8Array(logo)], { type: 'image/png' }), 'logo.png');
  return POST(new Request('https://dine.test/api/tables/qr-posters', { method: 'POST', body }));
}
const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 0.5 } } });

let encoded: string[];
beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://dine.test');
  data = [row(T1, '1'), row(T2, '2'), row(REVOKED, '3', { qr_revoked_at: '2026-01-01T00:00:00Z' }), row(FOREIGN, '9', { restaurant_id: 'r2' })];
  mocks.access.mockReset().mockResolvedValue({ restaurantId: 'r1', restaurantSlug: 'spice-house', restaurantName: 'Spice House' });
  mocks.db.mockReset().mockImplementation(fakeDb);
  encoded = [];
  const create = QRCode.create;
  vi.spyOn(QRCode, 'create').mockImplementation((text, options) => {
    encoded.push(text as string);
    return create(text, options);
  });
});

describe('QR poster destinations', () => {
  it('encodes each active table of this restaurant and nothing else', async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(mocks.access).toHaveBeenCalledWith(['OWNER', 'MANAGER'], PERMISSIONS.QR_MANAGE);
    expect(encoded).toEqual(['https://dine.test/r/spice-house/table/token-1', 'https://dine.test/r/spice-house/table/token-2']);
    expect(encoded[0]).toBe(buildTableQrUrl('https://dine.test', 'spice-house', 'token-1'));
    expect((await PDFDocument.load(await res.arrayBuffer())).getPageCount()).toBe(2);
  });

  it('can point to the restaurant page or to one table', async () => {
    await send({ target: { type: 'RESTAURANT' } });
    await send({ target: { type: 'TABLE', tableId: T2 } });
    expect(encoded).toEqual(['https://dine.test/r/spice-house', 'https://dine.test/r/spice-house/table/token-2']);
  });

  it('keeps every destination the same when the branding changes', async () => {
    await send();
    const before = encoded;
    for (const change of [
      { layout: 'A4_POSTER' }, { layout: 'A6_CARDS' }, { primaryColor: '#FFFFFF', accentColor: '#000000' },
      { displayName: 'https://evil.test', heading: 'https://evil.test', instructions: 'Visit https://evil.test' },
    ]) {
      encoded = [];
      expect((await send(change, await image(300, 200).png().toBuffer())).status).toBe(200);
      expect(encoded).toEqual(before);
    }
  });

  it('refuses designs that try to bring their own link', async () => {
    for (const change of [
      { url: 'https://evil.test' }, { target: { type: 'RESTAURANT', url: 'https://evil.test' } },
      { target: { type: 'URL', url: 'https://evil.test' } }, { target: { type: 'TABLE', tableId: 'https://evil.test' } },
    ]) {
      expect((await send(change)).status).toBe(400);
    }
    expect(encoded).toEqual([]);
  });

  it('refuses tables that are revoked or belong to another restaurant', async () => {
    expect((await send({ target: { type: 'TABLE', tableId: REVOKED } })).status).toBe(409);
    expect((await send({ target: { type: 'TABLE', tableId: FOREIGN } })).status).toBe(404);
    data = [];
    expect((await send()).status).toBe(409);
    expect(encoded).toEqual([]);
  });

  it('does nothing without the QR permission', async () => {
    mocks.access.mockRejectedValue(new (await import('@/lib/auth/session')).AuthError('Denied'));
    expect((await send()).status).toBe(403);
    expect(mocks.db).not.toHaveBeenCalled();
  });
});

describe('QR poster customisation', () => {
  const error = async (res: Response) => [res.status, (await res.json()).error];

  it.each(Object.keys(POSTER_LAYOUTS))('prints %s at its paper size', async (layout) => {
    data = Array.from({ length: 5 }, (_, i) => row(T1, String(i + 1)));
    const pdf = await PDFDocument.load(await (await send({ layout })).arrayBuffer());
    expect(pdf.getPageCount()).toBe(layout === 'A6_CARDS' ? 2 : 5);
    const { width } = pdf.getPage(0).getSize();
    expect(Math.round(width * 25.4 / 72)).toBe(layout === 'A5_POSTER' ? 148 : 210);
  });

  it('accepts PNG, JPEG and WebP logos', async () => {
    for (const logo of [image(64, 64).png(), image(600, 100).jpeg(), image(300, 900).webp()]) {
      expect((await send({}, await logo.toBuffer())).status).toBe(200);
    }
  });

  it('refuses logos of other formats, sizes and shapes', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>');
    expect(await error(await send({}, svg))).toEqual([400, 'The logo must be a PNG, JPEG or WebP image.']);
    expect(await error(await send({}, await image(100, 100).gif().toBuffer()))).toEqual([400, 'The logo must be a PNG, JPEG or WebP image.']);
    expect((await error(await send({}, await image(63, 200).png().toBuffer())))[1]).toContain('too small');
    expect((await error(await send({}, await image(4001, 800).png().toBuffer())))[1]).toContain('too large');
    expect((await error(await send({}, await image(700, 100).png().toBuffer())))[1]).toContain('too long');
    const cut = (await image(400, 400).png().toBuffer()).subarray(0, 60);
    expect((await error(await send({}, cut)))[1]).toContain('damaged');
    expect((await send({}, Buffer.alloc(2 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await send({}, 'https://evil.test/logo.png')).status).toBe(400);
  });

  it('refuses bad colours, layouts and long text', async () => {
    for (const change of [
      { primaryColor: 'red' }, { accentColor: '#fff' }, { layout: 'A0' }, { heading: 'x'.repeat(61) }, { instructions: 'x'.repeat(201) },
    ]) {
      expect((await send(change)).status).toBe(400);
    }
    const empty = new Request('https://dine.test', { method: 'POST', body: new FormData() });
    expect((await POST(empty)).status).toBe(400);
  });

  it('explains text that cannot be printed and offers another name', async () => {
    expect((await error(await send({ heading: 'मेनू' })))[1]).toContain('Heading has characters that cannot be printed');
    mocks.access.mockResolvedValue({ restaurantId: 'r1', restaurantSlug: 's', restaurantName: 'मसाला' });
    expect((await error(await send()))[1]).toContain('another spelling');
    expect((await send({ displayName: 'Masala Café' })).status).toBe(200);
  });
});
