import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { getAppOrigin } from '@/lib/http/origin';
import { jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { restaurantQrUrl, tableQrUrl } from '@/lib/qr/destinations';
import { POSTER_LOGO_MAX_BYTES, posterRequestSchema, unprintableReason, type PosterRequest } from '@/lib/qr/poster-design';
import { processPosterLogo } from '@/lib/qr/poster-logo';
import { generateQrPostersPdf, type PosterCode } from '@/lib/qr/posters';

type PosterTable = { id: string; table_number: string; qr_token: string | null; qr_revoked_at: string | null };
const TABLE_COLUMNS = 'id, table_number, qr_token, qr_revoked_at';

async function loadTables(restaurantId: string, target: PosterRequest['target']): Promise<Array<PosterTable & { qr_token: string }>> {
  const db = requireSupabaseDb();
  const usable = (table: PosterTable): table is PosterTable & { qr_token: string } =>
    !table.qr_revoked_at && Boolean(table.qr_token?.trim());
  if (target.type === 'TABLE') {
    const table = unwrapMaybe(
      await db.from('restaurant_tables').select(TABLE_COLUMNS)
        .eq('id', target.tableId).eq('restaurant_id', restaurantId)
        .maybeSingle<PosterTable>(),
      'qrPosterTable'
    );
    if (!table) throw new DomainError('Table not found.', 404);
    if (!usable(table)) throw new DomainError('QR code is revoked for this table. Issue a new QR code first.', 409);
    return [table];
  }
  const tables = unwrapList(
    await db.from('restaurant_tables').select(TABLE_COLUMNS)
      .eq('restaurant_id', restaurantId).eq('is_active', true).is('qr_revoked_at', null).not('qr_token', 'is', null)
      .order('table_number', { ascending: true }).returns<PosterTable[]>(),
    'qrPosterTables'
  ).filter(usable);
  if (tables.length === 0) throw new DomainError('No active tables have a QR code.', 409);
  return tables;
}

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.QR_MANAGE);
    // Checked before reading the body. The extra room is for the form fields.
    if (Number(request.headers.get('content-length') ?? 0) > POSTER_LOGO_MAX_BYTES + 64 * 1024) {
      throw new DomainError('The logo must be 2 MB or less.', 413);
    }
    const form = await request.formData().catch(() => null);
    const rawDesign = form?.get('design');
    if (!form || typeof rawDesign !== 'string') throw new DomainError('Poster design is required.', 400);
    let json: unknown;
    try {
      json = JSON.parse(rawDesign);
    } catch {
      throw new DomainError('Poster design is invalid.', 400);
    }
    const parsed = posterRequestSchema.safeParse(json);
    if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message || 'Poster design is invalid.', 400);
    const { displayName, target, ...design } = parsed.data;

    const name = displayName || actor.restaurantName;
    const nameProblem = unprintableReason('The restaurant name', name);
    if (nameProblem) throw new DomainError(`${nameProblem} You can enter another spelling as the name on the poster.`, 400);

    const logoFile = form.get('logo');
    if (typeof logoFile === 'string') throw new DomainError('The logo must be uploaded as a file.', 400);
    const logo = logoFile && logoFile.size > 0
      ? await processPosterLogo(Buffer.from(await logoFile.arrayBuffer())) : null;

    const origin = getAppOrigin(request);
    const codes: PosterCode[] = target.type === 'RESTAURANT'
      ? [{ url: restaurantQrUrl(origin, actor.restaurantSlug), label: null }]
      : (await loadTables(actor.restaurantId, target)).map((table) => ({
          url: tableQrUrl(origin, actor.restaurantSlug, table.qr_token),
          label: `Table ${table.table_number}`,
        }));
    for (const { label } of codes) {
      const problem = label && unprintableReason(`"${label}"`, label);
      if (problem) throw new DomainError(problem, 400);
    }

    const pdf = await generateQrPostersPdf(codes, { ...design, name }, logo);
    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${actor.restaurantSlug}-qr-posters.pdf"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
