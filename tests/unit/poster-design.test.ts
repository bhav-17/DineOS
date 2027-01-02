import { describe, expect, it } from 'vitest';
import { readableTextOn, unprintableReason } from '@/lib/qr/poster-design';

describe('poster design rules', () => {
  it('picks a text colour with at least 4.5:1 contrast for every grey and the primary colours', () => {
    const luminance = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const greys = Array.from({ length: 256 }, (_, i) => '#' + i.toString(16).padStart(2, '0').repeat(3));
    for (const hex of [...greys, '#ff0000', '#00ff00', '#0000ff', '#c2410c']) {
      const [high, low] = [luminance(hex), luminance(readableTextOn(hex))].sort((a, b) => b - a);
      expect((high + 0.05) / (low + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('knows which text the PDF font can print', () => {
    expect(unprintableReason('Heading', 'Café “Ñandú” – €5')).toBeNull();
    expect(unprintableReason('Heading', 'मेनू ₹')).toContain('₹');
    expect(unprintableReason('Heading', 'line\nbreak')).toContain('cannot be printed');
  });
});
