import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { MENU_IMAGE_MAX_BYTES } from '@/lib/menu-images';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import { removeUnusedMenuImages, uploadMenuImage } from '@/services/menu/images';

/** Room for the multipart headers around the file. */
const MAX_REQUEST_BYTES = MENU_IMAGE_MAX_BYTES + 64 * 1024;
const discardSchema = z.object({ imageIds: z.array(z.string().uuid()).min(1).max(50) });

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.MENU_MANAGE);
    if (Number(request.headers.get('content-length')) > MAX_REQUEST_BYTES) {
      throw new DomainError('Image size must be 5 MB or less.', 413);
    }
    const file = (await request.formData().catch(() => null))?.get('file');
    if (!(file instanceof File)) throw new DomainError('Image file is required.', 400);
    if (file.size > MENU_IMAGE_MAX_BYTES) throw new DomainError('Image size must be 5 MB or less.', 413);
    return NextResponse.json(await uploadMenuImage(actor, Buffer.from(await file.arrayBuffer())));
  } catch (err) {
    return jsonError(err);
  }
}

/** Called when the dish form closes. Images that a dish uses are kept. */
export async function DELETE(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER'], PERMISSIONS.MENU_MANAGE);
    const parsed = discardSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new DomainError('Image ids are required.', 400);
    await removeUnusedMenuImages(actor.restaurantId, parsed.data.imageIds);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return jsonError(err);
  }
}
