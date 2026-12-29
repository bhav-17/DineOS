import 'server-only';
import sharp from 'sharp';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { getSupabaseDb, requireSupabaseDb, unwrapData, unwrapVoid } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { MENU_IMAGE_MAX_BYTES } from '@/lib/menu-images';

const BUCKET = 'menu-images';
const MIN_SIDE = 200;
const MAX_SIDE = 8000;
const MAX_PIXELS = 40_000_000;
/** Files never change after the upload: a new picture gets a new id. */
const CACHE_SECONDS = '31536000';
const VARIANTS = [
  { file: 'detail.webp', width: 1600 },
  { file: 'card.webp', width: 800 },
] as const;

/** Reads the first bytes: the name and the declared type of an upload can say anything. */
function hasSupportedSignature(bytes: Buffer): boolean {
  return (
    bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ||
    (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP')
  );
}

/** Checks an upload and re-encodes it as WebP. This also drops metadata such as the GPS position. */
export async function processMenuImage(bytes: Buffer) {
  if (bytes.length > MENU_IMAGE_MAX_BYTES) throw new DomainError('Image size must be 5 MB or less.', 413);
  if (!hasSupportedSignature(bytes)) throw new DomainError('Only JPEG, PNG, and WebP images are supported.', 400);

  // The size comes from the header, so a small file that unpacks to a huge image stops here.
  const size = await sharp(bytes, { limitInputPixels: false })
    .metadata()
    .catch(() => null);
  if (!size) throw new DomainError('This image is damaged. Choose another file.', 400);
  if (size.width < MIN_SIDE || size.height < MIN_SIDE) {
    throw new DomainError(`The image is too small. Use at least ${MIN_SIDE} × ${MIN_SIDE} pixels.`, 400);
  }
  if (size.width > MAX_SIDE || size.height > MAX_SIDE || size.width * size.height > MAX_PIXELS) {
    throw new DomainError(`The image is too large. Use at most ${MAX_SIDE} pixels per side and 40 megapixels.`, 400);
  }

  try {
    return await Promise.all(
      VARIANTS.map(async ({ file, width }) => ({
        file,
        body: await sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
          .autoOrient()
          .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 80 })
          .toBuffer(),
      }))
    );
  } catch {
    throw new DomainError('This image is damaged. Choose another file.', 400);
  }
}

/**
 * Removes images that no dish shows. Without ids: uploads that were never used.
 * The database decides what is unused, so calling this too often is harmless.
 * Never throws, because the change that led here has already succeeded.
 */
export async function removeUnusedMenuImages(restaurantId: string, imageIds?: string[]): Promise<void> {
  try {
    const db = requireSupabaseDb();
    const claimed = unwrapData<Array<{ id: string; paths: string[] }>>(
      await db.rpc('rpc_claim_unused_menu_images', {
        p_restaurant_id: restaurantId,
        p_image_ids: imageIds ?? null,
      }),
      'rpc_claim_unused_menu_images'
    );
    if (claimed.length === 0) return;
    const { error } = await db.storage.from(BUCKET).remove(claimed.flatMap((image) => image.paths));
    // Not marked as purged, so a later cleanup tries again.
    if (error) throw error;
    unwrapVoid(
      await db
        .from('menu_image_assets')
        .update({ purged_at: new Date().toISOString() })
        .in('id', claimed.map((image) => image.id)),
      'purgeMenuImages'
    );
  } catch (error) {
    console.error('[DineOS] Menu image cleanup failed', error);
  }
}

export async function uploadMenuImage(actor: ActiveMembershipContext, bytes: Buffer) {
  const db = getSupabaseDb();
  if (!db) {
    throw new DomainError(
      'Supabase Storage is not configured on this server. Paste an external HTTPS image URL instead.',
      503
    );
  }
  const variants = await processMenuImage(bytes);
  const id = crypto.randomUUID();
  const pathOf = (file: string) => `${actor.restaurantId}/${id}/${file}`;

  // Recorded before the files exist, so a crash halfway leaves nothing unknown behind.
  unwrapVoid(
    await db.from('menu_image_assets').insert({
      id,
      restaurant_id: actor.restaurantId,
      object_paths: variants.map(({ file }) => pathOf(file)),
      uploaded_by: actor.userId,
    }),
    'recordMenuImage'
  );
  const bucket = db.storage.from(BUCKET);
  const results = await Promise.all(
    variants.map(({ file, body }) =>
      bucket.upload(pathOf(file), body, { contentType: 'image/webp', cacheControl: CACHE_SECONDS, upsert: false })
    )
  );
  const failed = results.find((result) => result.error);
  if (failed) {
    console.error('[DineOS] Menu image upload failed', failed.error);
    await removeUnusedMenuImages(actor.restaurantId, [id]);
    throw new DomainError('The image could not be stored. Try again.', 502);
  }

  await removeUnusedMenuImages(actor.restaurantId);
  const urlOf = (file: string) => bucket.getPublicUrl(pathOf(file)).data.publicUrl;
  return { id, url: urlOf('detail.webp'), cardUrl: urlOf('card.webp') };
}
