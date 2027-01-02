import 'server-only';
import sharp from 'sharp';
import { DomainError } from '@/lib/errors';
import { POSTER_LOGO_MAX_BYTES, POSTER_LOGO_MAX_RATIO, POSTER_LOGO_MAX_SIDE, POSTER_LOGO_MIN_SIDE } from './poster-design';

/**
 * Checks an uploaded logo and re-encodes it as PNG for the PDF. The format comes
 * from the file itself, because its name and declared type can say anything.
 */
export async function processPosterLogo(bytes: Buffer): Promise<Buffer> {
  if (bytes.length > POSTER_LOGO_MAX_BYTES) throw new DomainError('The logo must be 2 MB or less.', 413);
  const startsWith = (...signature: number[]) => bytes.subarray(0, signature.length).equals(Buffer.from(signature));
  const supported = startsWith(0xff, 0xd8, 0xff)
    || startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    || (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP');
  if (!supported) throw new DomainError('The logo must be a PNG, JPEG or WebP image.', 400);

  // Read from the header, so a small file that unpacks to a huge image stops here.
  const size = await sharp(bytes, { limitInputPixels: false }).metadata().catch(() => null);
  if (!size) throw new DomainError('The logo file is damaged. Choose another file.', 400);
  const shortSide = Math.min(size.width, size.height);
  const longSide = Math.max(size.width, size.height);
  if (shortSide < POSTER_LOGO_MIN_SIDE) {
    throw new DomainError(`The logo is too small. Use at least ${POSTER_LOGO_MIN_SIDE} pixels on each side.`, 400);
  }
  if (longSide > POSTER_LOGO_MAX_SIDE) {
    throw new DomainError(`The logo is too large. Use at most ${POSTER_LOGO_MAX_SIDE} pixels per side.`, 400);
  }
  if (longSide / shortSide > POSTER_LOGO_MAX_RATIO) {
    throw new DomainError(`The logo is too long and thin. One side can be at most ${POSTER_LOGO_MAX_RATIO} times the other.`, 400);
  }
  try {
    return await sharp(bytes, { limitInputPixels: POSTER_LOGO_MAX_SIDE ** 2, failOn: 'error' })
      .autoOrient()
      .resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .png()
      .toBuffer();
  } catch {
    throw new DomainError('The logo file is damaged. Choose another file.', 400);
  }
}
