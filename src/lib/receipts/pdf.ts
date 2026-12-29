import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { ReceiptSnapshotData } from '@/types/database';

function formatPdfMoney(paise: number, currency = 'INR'): string {
  const prefix = currency === 'INR' ? 'Rs. ' : `${currency} `;
  return `${prefix}${(paise / 100).toFixed(2)}`;
}

function toWinAnsiSafe(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function generateReceiptPdfBuffer(params: {
  receiptNumber: string;
  documentType: 'ORDER_CONFIRMATION' | 'PAYMENT_RECEIPT' | 'GST_TAX_INVOICE';
  generatedAtIso: string;
  snapshot: ReceiptSnapshotData;
}): Promise<Buffer> {
  const { receiptNumber, documentType, generatedAtIso, snapshot } = params;
  const pdf = await PDFDocument.create();
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdf.embedFont(StandardFonts.Helvetica);

  const pageWidth = 420;
  const baseHeight = 520 + snapshot.items.length * 26;
  const pageHeight = Math.max(600, Math.min(1200, baseHeight));
  const page = pdf.addPage([pageWidth, pageHeight]);

  let y = pageHeight - 36;
  const left = 28;
  const right = pageWidth - 28;
  const dark = rgb(0.09, 0.09, 0.09);
  const muted = rgb(0.4, 0.4, 0.4);
  const accent = rgb(0.76, 0.25, 0.05);

  const docHeading =
    documentType === 'GST_TAX_INVOICE'
      ? 'GST TAX INVOICE'
      : documentType === 'PAYMENT_RECEIPT'
      ? 'PAYMENT RECEIPT'
      : 'ORDER CONFIRMATION';

  page.drawRectangle({ x: 0, y: pageHeight - 8, width: pageWidth, height: 8, color: accent });

  page.drawText(docHeading, { x: left, y, size: 12, font: fontBold, color: accent });
  page.drawText(toWinAnsiSafe(receiptNumber), {
    x: right - 125,
    y,
    size: 9.5,
    font: fontBold,
    color: dark,
  });
  y -= 20;

  page.drawText(toWinAnsiSafe(snapshot.restaurant.name), {
    x: left,
    y,
    size: 14,
    font: fontBold,
    color: dark,
  });
  y -= 14;

  if (documentType === 'GST_TAX_INVOICE' && snapshot.restaurant.legalName) {
    page.drawText(toWinAnsiSafe(`Legal Name: ${snapshot.restaurant.legalName}`), {
      x: left,
      y,
      size: 8.5,
      font: fontRegular,
      color: muted,
    });
    y -= 12;
  }

  if (documentType === 'GST_TAX_INVOICE' && snapshot.restaurant.gstin) {
    page.drawText(toWinAnsiSafe(`GSTIN: ${snapshot.restaurant.gstin}`), {
      x: left,
      y,
      size: 8.5,
      font: fontBold,
      color: dark,
    });
    y -= 12;
  }

  page.drawText(toWinAnsiSafe(snapshot.restaurant.address).slice(0, 68), {
    x: left,
    y,
    size: 8.5,
    font: fontRegular,
    color: muted,
  });
  y -= 12;

  page.drawText(toWinAnsiSafe(`Tel: ${snapshot.restaurant.phone}`), {
    x: left,
    y,
    size: 8.5,
    font: fontRegular,
    color: muted,
  });
  y -= 16;

  if (snapshot.financials.paymentStatus !== 'SUCCESS') {
    page.drawRectangle({
      x: left,
      y: y - 16,
      width: right - left,
      height: 20,
      color: rgb(0.99, 0.94, 0.85),
      borderColor: accent,
      borderWidth: 0.75,
    });
    page.drawText(`PAYMENT ${toWinAnsiSafe(snapshot.financials.paymentStatus)}`, {
      x: left + 10,
      y: y - 10,
      size: 9,
      font: fontBold,
      color: accent,
    });
    y -= 30;
  }

  // Order metadata row
  page.drawText(
    toWinAnsiSafe(
      `Order #${snapshot.order.orderNumber}   |   Table: ${snapshot.order.tableNumber || 'N/A'}`
    ),
    { x: left, y, size: 9.5, font: fontBold, color: dark }
  );
  y -= 13;
  page.drawText(
    toWinAnsiSafe(`Generated: ${new Date(generatedAtIso).toISOString().slice(0, 16).replace('T', ' ')} UTC`),
    { x: left, y, size: 8.5, font: fontRegular, color: muted }
  );
  y -= 14;

  page.drawLine({
    start: { x: left, y },
    end: { x: right, y },
    thickness: 0.75,
    color: rgb(0.85, 0.85, 0.85),
  });
  y -= 14;

  // Table header
  page.drawText('ITEM', { x: left, y, size: 8, font: fontBold, color: muted });
  page.drawText('QTY', { x: right - 120, y, size: 8, font: fontBold, color: muted });
  page.drawText('AMOUNT', { x: right - 65, y, size: 8, font: fontBold, color: muted });
  y -= 14;

  for (const item of snapshot.items) {
    page.drawText(toWinAnsiSafe(item.name).slice(0, 32), {
      x: left,
      y,
      size: 9.5,
      font: fontRegular,
      color: dark,
    });
    page.drawText(String(item.quantity), {
      x: right - 115,
      y,
      size: 9.5,
      font: fontRegular,
      color: dark,
    });
    page.drawText(formatPdfMoney(item.totalPricePaise, snapshot.restaurant.currency), {
      x: right - 70,
      y,
      size: 9.5,
      font: fontRegular,
      color: dark,
    });
    y -= 13;

    if (item.customizations) {
      page.drawText(toWinAnsiSafe(item.customizations).slice(0, 48), {
        x: left + 8,
        y,
        size: 7.5,
        font: fontRegular,
        color: muted,
      });
      y -= 11;
    }

    if (typeof item.taxRatePercent === 'number' && typeof item.taxPaise === 'number') {
      const catLabel = item.taxCategory && item.taxCategory !== 'STANDARD' ? ` [${item.taxCategory}]` : '';
      page.drawText(
        toWinAnsiSafe(`Tax ${item.taxRatePercent}%${catLabel}: ${formatPdfMoney(item.taxPaise, snapshot.restaurant.currency)}`),
        {
          x: left + 8,
          y,
          size: 7.2,
          font: fontRegular,
          color: muted,
        }
      );
      y -= 10;
    }
  }

  y -= 4;
  page.drawLine({
    start: { x: left, y },
    end: { x: right, y },
    thickness: 0.75,
    color: rgb(0.85, 0.85, 0.85),
  });
  y -= 15;

  const drawSummaryRow = (label: string, amountPaise: number, bold = false) => {
    page.drawText(toWinAnsiSafe(label), {
      x: left,
      y,
      size: bold ? 10.5 : 9,
      font: bold ? fontBold : fontRegular,
      color: dark,
    });
    page.drawText(formatPdfMoney(amountPaise, snapshot.restaurant.currency), {
      x: right - 75,
      y,
      size: bold ? 10.5 : 9,
      font: bold ? fontBold : fontRegular,
      color: dark,
    });
    y -= bold ? 16 : 13;
  };

  drawSummaryRow('Subtotal', snapshot.financials.subtotalPaise);
  const taxModeLabel = snapshot.financials.pricesIncludeTax ? 'Incl.' : 'Excl.';
  drawSummaryRow(`Tax (${snapshot.financials.taxRatePercent}% ${taxModeLabel})`, snapshot.financials.taxPaise);
  if (
    typeof snapshot.financials.cgstPaise === 'number' &&
    typeof snapshot.financials.sgstPaise === 'number' &&
    (snapshot.financials.cgstPaise > 0 || snapshot.financials.sgstPaise > 0)
  ) {
    const halfRate = snapshot.financials.taxRatePercent / 2;
    drawSummaryRow(
      `  CGST (${snapshot.financials.cgstPercent ?? halfRate}%)`,
      snapshot.financials.cgstPaise
    );
    drawSummaryRow(
      `  SGST (${snapshot.financials.sgstPercent ?? halfRate}%)`,
      snapshot.financials.sgstPaise
    );
  }
  if (snapshot.financials.serviceChargePaise > 0) {
    drawSummaryRow(
      `Service Charge (${snapshot.financials.serviceChargePercent}%)`,
      snapshot.financials.serviceChargePaise
    );
  }
  if (snapshot.financials.discountPaise > 0) {
    drawSummaryRow('Discount', -snapshot.financials.discountPaise);
  }
  drawSummaryRow('Total Payable', snapshot.financials.totalPaise, true);
  drawSummaryRow('Amount Paid', snapshot.financials.paidPaise);

  y -= 6;
  page.drawText(
    toWinAnsiSafe(
      `Method: ${snapshot.financials.paymentMethod || 'CASH'}   |   Status: ${snapshot.financials.paymentStatus}`
    ),
    { x: left, y, size: 8.5, font: fontRegular, color: muted }
  );
  y -= 16;

  page.drawText('Thank you for dining with us — Powered by DineOS', {
    x: left,
    y: Math.max(24, y),
    size: 8,
    font: fontRegular,
    color: muted,
  });

  const bytes = await pdf.save();
  return Buffer.from(bytes);
}
