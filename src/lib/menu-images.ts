export const MENU_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const MENU_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const UPLOADED_IMAGE = /(\/menu-images\/[0-9a-f-]{36}\/([0-9a-f-]{36}))(\/detail\.webp|\.(?:jpg|png|webp))$/;

/** The small version of an uploaded image. Older uploads and external links have only one size. */
export function menuCardImageUrl(url: string): string {
  return url.replace(UPLOADED_IMAGE, (whole, base: string, _id: string, file: string) =>
    file === '/detail.webp' ? `${base}/card.webp` : whole
  );
}

/** The id of an image in the menu bucket, or null for an external link. */
export function menuImageId(url: string | null | undefined): string | null {
  return url ? (UPLOADED_IMAGE.exec(url)?.[2] ?? null) : null;
}
