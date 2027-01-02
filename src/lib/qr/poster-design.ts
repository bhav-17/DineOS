import { z } from 'zod';

// Shared by the form and the server, so both apply the same rules.
export const POSTER_LAYOUTS = {
  A4_POSTER: { label: 'A4 poster', description: 'One poster per page, for walls and windows' },
  A5_POSTER: { label: 'A5 poster', description: 'One poster per page, for counters and stands' },
  A6_CARDS: { label: 'A6 table cards', description: 'Four cards on an A4 page with cut marks' },
} as const;
export type PosterLayout = keyof typeof POSTER_LAYOUTS;

export const POSTER_LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const POSTER_LOGO_MIN_SIDE = 64;
export const POSTER_LOGO_MAX_SIDE = 4000;
export const POSTER_LOGO_MAX_RATIO = 6;

// The PDF uses Helvetica, which only has the characters of Windows-1252.
const EXTRA_CHARACTERS = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
function unsupportedCharacters(text: string): string[] {
  return [...new Set([...text].filter((char) => {
    const code = char.codePointAt(0)!;
    return !((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || EXTRA_CHARACTERS.includes(char));
  }))];
}
/** Why a text cannot be printed, or null when it can. */
export function unprintableReason(label: string, text: string): string | null {
  const found = unsupportedCharacters(text);
  if (found.length === 0) return null;
  const shown = found.filter((char) => char.trim() && !/\p{C}/u.test(char)).slice(0, 5).join(' ');
  return `${label} has characters that cannot be printed${shown ? `: ${shown}` : ''}. Use Latin letters.`;
}

const posterText = (label: string, max: number) =>
  z.string().trim().max(max, `${label} must be ${max} characters or less.`).default('')
    .superRefine((value, ctx) => {
      const message = unprintableReason(label, value);
      if (message) ctx.addIssue({ code: 'custom', message });
    });
const color = (label: string) =>
  z.string().regex(/^#[0-9a-f]{6}$/i, `${label} must be a hex colour such as #c2410c.`).transform((v) => v.toLowerCase());

// Strict: the design holds no link or address, and a request that sends one is refused.
export const posterRequestSchema = z.strictObject({
  layout: z.enum(Object.keys(POSTER_LAYOUTS) as [PosterLayout, ...PosterLayout[]]),
  displayName: posterText('Name on the poster', 60),
  heading: posterText('Heading', 60),
  instructions: posterText('Instructions', 200),
  primaryColor: color('Main colour'),
  accentColor: color('Accent colour'),
  target: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('RESTAURANT') }),
    z.strictObject({ type: z.literal('ALL_TABLES') }),
    z.strictObject({ type: z.literal('TABLE'), tableId: z.string().uuid() }),
  ]),
});
export type PosterRequest = z.infer<typeof posterRequestSchema>;

/** Black or white, whichever is easier to read on the colour (always at least 4.5:1). */
export function readableTextOn(hex: string): '#ffffff' | '#000000' {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff';
}
