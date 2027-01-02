import 'server-only';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import QRCode from 'qrcode';
import { readableTextOn, type PosterLayout, type PosterRequest } from './poster-design';

export interface PosterCode {
  url: string;
  /** For example "Table 4". Null for the restaurant's own page. */
  label: string | null;
}
type Design = Pick<PosterRequest, 'layout' | 'heading' | 'instructions' | 'primaryColor' | 'accentColor'> & { name: string };
type Box = { x: number; y: number; width: number; height: number };
type Assets = { bold: PDFFont; regular: PDFFont; logo: PDFImage | null };

const MM = 72 / 25.4;
const A4 = { width: 210 * MM, height: 297 * MM };
const A5 = { width: 148 * MM, height: 210 * MM };
const DARK = '#171717';
const MAX_MODULE_CHARS = 2000;

const colorOf = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return rgb(r, g, b);
};

/** Breaks text into lines that fit, splitting a word only when it is wider than a line. */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const fits = (line: string) => font.widthOfTextAtSize(line, size) <= width;
  const lines: string[] = [];
  let line = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    if (line && fits(`${line} ${word}`)) {
      line += ` ${word}`;
      continue;
    }
    if (line) lines.push(line);
    while (!fits(word)) {
      let end = word.length - 1;
      while (end > 1 && !fits(word.slice(0, end))) end -= 1;
      lines.push(word.slice(0, end));
      word = word.slice(end);
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

/** Shrinks the text until it fits its box, so nothing is cut off in print. */
function fitText(text: string, font: PDFFont, maxSize: number, box: { width: number; height: number }) {
  let size = maxSize;
  let lines = wrap(text, font, size, box.width);
  while (lines.length * size * 1.25 > box.height && size > 4) {
    size -= 0.5;
    lines = wrap(text, font, size, box.width);
  }
  return { size, lines };
}

/** Draws text centred in the box, both ways. */
function drawText(page: PDFPage, text: string, font: PDFFont, maxSize: number, hex: string, box: Box) {
  const { size, lines } = fitText(text, font, maxSize, box);
  const lineHeight = size * 1.25;
  let y = box.y + (box.height + lines.length * lineHeight) / 2 - size;
  for (const line of lines) {
    page.drawText(line, {
      x: box.x + (box.width - font.widthOfTextAtSize(line, size)) / 2, y, size, font, color: colorOf(hex),
    });
    y -= lineHeight;
  }
}

/**
 * Draws the code as shapes, so it stays sharp at any print size. Always dark on
 * white with the full quiet zone and nothing on top: brand colours and logos
 * stay outside it, because they can make a code unreadable.
 */
function drawQr(page: PDFPage, url: string, box: { x: number; y: number; size: number }) {
  const { modules } = QRCode.create(url, { errorCorrectionLevel: 'Q' });
  const unit = box.size / (modules.size + 8);
  page.drawRectangle({ x: box.x, y: box.y, width: box.size, height: box.size, color: rgb(1, 1, 1) });
  let path = '';
  const flush = () => {
    if (path) page.drawSvgPath(path, { x: box.x, y: box.y + box.size, scale: unit, color: colorOf(DARK) });
    path = '';
  };
  for (let row = 0; row < modules.size; row += 1) {
    for (let col = 0; col < modules.size; col += 1) {
      if (!modules.get(row, col)) continue;
      let end = col;
      while (end < modules.size && modules.get(row, end)) end += 1;
      path += `M${col + 4} ${row + 4}H${end + 4}V${row + 5}H${col + 4}Z`;
      col = end;
      if (path.length > MAX_MODULE_CHARS) flush();
    }
  }
  flush();
}

function drawPoster(page: PDFPage, box: Box, code: PosterCode, design: Design, assets: Assets) {
  const { width: w, height: h } = box;
  const padding = w * 0.07;
  const inner = { x: box.x + padding, width: w - padding * 2 };
  const headerHeight = h * 0.23;
  const footerHeight = h * 0.1;
  const onPrimary = readableTextOn(design.primaryColor);

  page.drawRectangle({ x: box.x, y: box.y, width: w, height: h, color: rgb(1, 1, 1) });
  page.drawRectangle({ x: box.x, y: box.y + h - headerHeight, width: w, height: headerHeight, color: colorOf(design.primaryColor) });
  page.drawRectangle({ x: box.x, y: box.y + h - headerHeight - h * 0.01, width: w, height: h * 0.01, color: colorOf(design.accentColor) });

  const nameBox: Box = { ...inner, y: box.y + h - headerHeight + h * 0.02, height: headerHeight - h * 0.04 };
  if (assets.logo) {
    const logoArea = nameBox.height * 0.58;
    // A white plate keeps any logo visible on any main colour.
    const scale = Math.min((inner.width * 0.7) / assets.logo.width, (logoArea * 0.86) / assets.logo.height);
    const logo = { width: assets.logo.width * scale, height: assets.logo.height * scale };
    const margin = logoArea * 0.07;
    const logoX = box.x + (w - logo.width) / 2;
    const logoY = nameBox.y + nameBox.height - logoArea / 2 - logo.height / 2;
    page.drawRectangle({
      x: logoX - margin, y: logoY - margin, width: logo.width + margin * 2, height: logo.height + margin * 2, color: rgb(1, 1, 1),
    });
    page.drawImage(assets.logo, { x: logoX, y: logoY, ...logo });
    nameBox.height -= logoArea + h * 0.01;
  }
  drawText(page, design.name, assets.bold, h * 0.055, onPrimary, nameBox);

  if (design.heading) {
    drawText(page, design.heading, assets.bold, h * 0.036, DARK, { ...inner, y: box.y + h * 0.665, height: h * 0.085 });
  }
  const qrSize = Math.min(w * 0.66, h * 0.43);
  const qrY = box.y + h * 0.445 - qrSize / 2;
  drawQr(page, code.url, { x: box.x + (w - qrSize) / 2, y: qrY, size: qrSize });
  if (design.instructions) {
    drawText(page, design.instructions, assets.regular, h * 0.024, DARK, {
      ...inner, y: box.y + footerHeight + h * 0.015, height: h * 0.105,
    });
  }

  page.drawRectangle({ x: box.x, y: box.y, width: w, height: footerHeight, color: colorOf(design.accentColor) });
  drawText(page, code.label ?? 'Menu', assets.bold, h * 0.045, readableTextOn(design.accentColor), {
    ...inner, y: box.y + h * 0.01, height: footerHeight - h * 0.02,
  });
}

/** Short lines in the page margin that show where to cut the four cards. */
function drawCutMarks(page: PDFPage, cardWidth: number, cardHeight: number, margin: { x: number; y: number }, gap: number) {
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.4, color: rgb(0.4, 0.4, 0.4) });
  const long = 5 * MM;
  const clear = 1 * MM;
  for (const x of [margin.x, margin.x + cardWidth, margin.x + cardWidth + gap, margin.x + 2 * cardWidth + gap]) {
    line(x, margin.y - clear - long, x, margin.y - clear);
    line(x, A4.height - margin.y + clear, x, A4.height - margin.y + clear + long);
  }
  for (const y of [margin.y, margin.y + cardHeight, margin.y + cardHeight + gap, margin.y + 2 * cardHeight + gap]) {
    line(margin.x - clear - long, y, margin.x - clear, y);
    line(A4.width - margin.x + clear, y, A4.width - margin.x + clear + long, y);
  }
}

const PER_PAGE: Record<PosterLayout, number> = { A4_POSTER: 1, A5_POSTER: 1, A6_CARDS: 4 };

export async function generateQrPostersPdf(codes: PosterCode[], design: Design, logo: Buffer | null): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${design.name} QR codes`);
  const assets: Assets = {
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    logo: logo ? await pdf.embedPng(logo) : null,
  };
  const perPage = PER_PAGE[design.layout];
  for (let i = 0; i < codes.length; i += perPage) {
    if (design.layout !== 'A6_CARDS') {
      const size = design.layout === 'A4_POSTER' ? A4 : A5;
      // Most office printers leave about 5 mm blank, so nothing is drawn there.
      const edge = 6 * MM;
      const page = pdf.addPage([size.width, size.height]);
      drawPoster(page, { x: edge, y: edge, width: size.width - edge * 2, height: size.height - edge * 2 }, codes[i], design, assets);
      continue;
    }
    const page = pdf.addPage([A4.width, A4.height]);
    // Slightly under A6, which leaves room for the cut marks.
    const gap = 4 * MM;
    const card = { width: 92 * MM, height: 134 * MM };
    const margin = { x: (A4.width - card.width * 2 - gap) / 2, y: (A4.height - card.height * 2 - gap) / 2 };
    codes.slice(i, i + perPage).forEach((code, index) => {
      drawPoster(page, {
        x: margin.x + (index % 2) * (card.width + gap),
        y: margin.y + (index < 2 ? card.height + gap : 0),
        ...card,
      }, code, design, assets);
    });
    drawCutMarks(page, card.width, card.height, margin, gap);
  }
  return Buffer.from(await pdf.save());
}
