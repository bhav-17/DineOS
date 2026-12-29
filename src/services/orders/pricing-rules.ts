import type { ItemTaxClassification, ItemTaxRule, TaxConfig, TaxRoundingMode } from '@/types/database';

export type DiscountRule = {
  id: string;
  label: string;
  enabled: boolean;
  type: 'PERCENTAGE' | 'FIXED';
  value: number;
  priority: number;
  startsAt?: string | null;
  endsAt?: string | null;
  minimumSubtotalPaise?: number;
  menuItemIds?: string[];
  categoryIds?: string[];
  requiresCustomer?: boolean;
};

export type TaxLineBreakdown = {
  menuItemId: string | null;
  categoryId: string | null;
  name: string;
  quantity: number;
  grossLinePaise: number;
  discountSharePaise: number;
  taxableAmountPaise: number;
  taxRatePercent: number;
  cgstPercent: number;
  sgstPercent: number;
  cgstPaise: number;
  sgstPaise: number;
  taxAmountPaise: number;
  taxCategory: ItemTaxClassification;
  ruleId: string | null;
};

export type TaxBreakdownSnapshot = {
  mode: 'INCLUSIVE' | 'EXCLUSIVE';
  roundingMode: TaxRoundingMode;
  taxRatePercent: number;
  cgstPercent: number;
  sgstPercent: number;
  taxableAmountPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  taxAmountPaise: number;
  effectiveAt: string;
  items: TaxLineBreakdown[];
};

export type PricingRuleSnapshot = {
  serviceCharge: {
    ratePercent: number;
    appliesAfterDiscount: boolean;
    amountPaise: number;
  };
  discount: null | {
    id: string;
    label: string;
    type: 'PERCENTAGE' | 'FIXED';
    value: number;
    amountPaise: number;
  };
  tax?: TaxBreakdownSnapshot;
  rounding: 'NEAREST_PAISE' | TaxRoundingMode;
};

export type PricingLine = {
  basePricePaise: number;
  customizations: Array<{ priceDeltaPaise: number }>;
  quantity: number;
  menuItemId?: string;
  categoryId?: string | null;
  itemNameSnapshot?: string;
};

export type ConfigurablePricingInput = {
  lines: PricingLine[];
  taxConfig: Pick<TaxConfig, 'taxRatePercent' | 'pricesIncludeTax'> & {
    serviceChargePercent: number;
    cgstPercent?: number;
    sgstPercent?: number;
    roundingMode?: TaxRoundingMode;
    effectiveFrom?: string | null;
    effectiveTo?: string | null;
    taxRules?: ItemTaxRule[];
    serviceChargeApplyAfterDiscount?: boolean;
    discountRules?: DiscountRule[];
  };
  customerId?: string | null;
  now?: Date;
};

export type ConfigurablePricingResult = {
  subtotalPaise: number;
  discountAmountPaise: number;
  taxAmountPaise: number;
  serviceChargePaise: number;
  totalAmountPaise: number;
  pricingSnapshot: PricingRuleSnapshot;
};

function roundPaise(value: number, mode: TaxRoundingMode = 'HALF_UP'): number {
  if (mode === 'FLOOR') return Math.floor(value);
  if (mode === 'CEIL') return Math.ceil(value);
  if (mode === 'HALF_EVEN') {
    const floor = Math.floor(value);
    const diff = value - floor;
    if (Math.abs(diff - 0.5) < 1e-9) {
      return floor % 2 === 0 ? floor : floor + 1;
    }
    return Math.round(value);
  }
  return Math.round(value);
}

function isWithinEffectiveWindow(
  effectiveFrom: string | null | undefined,
  effectiveTo: string | null | undefined,
  nowMs: number
): boolean {
  if (effectiveFrom && nowMs < new Date(effectiveFrom).getTime()) return false;
  if (effectiveTo && nowMs > new Date(effectiveTo).getTime()) return false;
  return true;
}

function distributeByWeights(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (n === 0 || total === 0) return weights.map(() => 0);
  const weightSum = weights.reduce((s, w) => s + w, 0);
  if (weightSum <= 0) return weights.map(() => 0);
  const rawShares = weights.map((w) => (total * w) / weightSum);
  const floors = rawShares.map((v) => Math.floor(v));
  const rem = total - floors.reduce((s, f) => s + f, 0);
  const order = rawShares
    .map((v, idx) => ({ idx, frac: v - floors[idx] }))
    .sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < rem; i++) {
    floors[order[i % n].idx] += 1;
  }
  return floors;
}

function resolveLineTaxSpec(
  line: PricingLine,
  taxConfig: ConfigurablePricingInput['taxConfig'],
  nowMs: number
): {
  ratePercent: number;
  cgstPercent: number;
  sgstPercent: number;
  taxCategory: ItemTaxClassification;
  ruleId: string | null;
} {
  const rules = taxConfig.taxRules ?? [];
  const activeRules = rules.filter(
    (r) => r.enabled && isWithinEffectiveWindow(r.effectiveFrom, r.effectiveTo, nowMs)
  );
  const matched =
    activeRules.find((r) => line.menuItemId && r.menuItemIds?.includes(line.menuItemId)) ??
    activeRules.find((r) => line.categoryId && r.categoryIds?.includes(line.categoryId)) ??
    activeRules.find((r) => !r.menuItemIds?.length && !r.categoryIds?.length) ??
    null;

  if (matched) {
    const rate = matched.taxCategory === 'ZERO_RATED' || matched.taxCategory === 'EXEMPT'
      ? 0
      : Math.max(0, matched.ratePercent || 0);
    const cgst = matched.cgstPercent != null ? Math.max(0, matched.cgstPercent) : rate / 2;
    const sgst = matched.sgstPercent != null ? Math.max(0, matched.sgstPercent) : rate - cgst;
    return {
      ratePercent: rate,
      cgstPercent: cgst,
      sgstPercent: sgst,
      taxCategory: matched.taxCategory,
      ruleId: matched.id,
    };
  }

  const baseActive = isWithinEffectiveWindow(taxConfig.effectiveFrom, taxConfig.effectiveTo, nowMs);
  const rate = baseActive ? Math.max(0, taxConfig.taxRatePercent || 0) : 0;
  const cgst = baseActive && taxConfig.cgstPercent != null ? Math.max(0, taxConfig.cgstPercent) : rate / 2;
  const sgst = baseActive && taxConfig.sgstPercent != null ? Math.max(0, taxConfig.sgstPercent) : rate - cgst;
  return {
    ratePercent: rate,
    cgstPercent: cgst,
    sgstPercent: sgst,
    taxCategory: rate === 0 ? 'ZERO_RATED' : 'STANDARD',
    ruleId: null,
  };
}

function isRuleEligible(rule: DiscountRule, input: ConfigurablePricingInput, subtotal: number): boolean {
  if (!rule.enabled || !rule.id.trim() || !rule.label.trim()) return false;
  if (!Number.isFinite(rule.value) || rule.value <= 0) return false;
  if (rule.type === 'PERCENTAGE' && rule.value > 100) return false;
  if (rule.type === 'FIXED' && !Number.isInteger(rule.value)) return false;
  if (rule.minimumSubtotalPaise != null && subtotal < rule.minimumSubtotalPaise) return false;
  const now = (input.now ?? new Date()).getTime();
  if (rule.startsAt && now < new Date(rule.startsAt).getTime()) return false;
  if (rule.endsAt && now > new Date(rule.endsAt).getTime()) return false;
  if (rule.requiresCustomer && !input.customerId) return false;
  const itemIds = rule.menuItemIds ?? [];
  const categoryIds = rule.categoryIds ?? [];
  if (itemIds.length || categoryIds.length) {
    const matches = input.lines.some(line =>
      (line.menuItemId && itemIds.includes(line.menuItemId)) ||
      (line.categoryId && categoryIds.includes(line.categoryId))
    );
    if (!matches) return false;
  }
  return true;
}

/**
 * Applies at most one eligible discount (highest priority, stable ID tie-break).
 * All amounts are integer paise and rounded once using Math.round.
 * Tax is calculated on the post-discount base. Service charge can be calculated
 * on either the original subtotal or the discounted base, as configured.
 */
export function calculateConfigurableOrderPricing(input: ConfigurablePricingInput): ConfigurablePricingResult {
  const nowDate = input.now ?? new Date();
  const nowMs = nowDate.getTime();
  const roundingMode: TaxRoundingMode = input.taxConfig.roundingMode ?? 'HALF_UP';

  const lineGrosses = input.lines.map((line) => {
    const customDelta = line.customizations.reduce((value, option) => value + option.priceDeltaPaise, 0);
    return Math.max(0, line.basePricePaise + customDelta) * line.quantity;
  });
  const subtotalPaise = lineGrosses.reduce((sum, g) => sum + g, 0);

  const eligible = (input.taxConfig.discountRules ?? [])
    .filter(rule => isRuleEligible(rule, input, subtotalPaise))
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const selected = eligible[0] ?? null;
  const hasScopedTargets =
    Boolean(selected) && ((selected!.menuItemIds?.length ?? 0) > 0 || (selected!.categoryIds?.length ?? 0) > 0);
  const isLineSelected = (line: PricingLine) =>
    !hasScopedTargets ||
    Boolean(
      (line.menuItemId && selected!.menuItemIds?.includes(line.menuItemId)) ||
      (line.categoryId && selected!.categoryIds?.includes(line.categoryId))
    );
  const eligibleSubtotalPaise = input.lines.reduce(
    (sum, line, idx) => (isLineSelected(line) ? sum + lineGrosses[idx] : sum),
    0
  );
  const rawDiscount = selected
    ? selected.type === 'PERCENTAGE'
      ? roundPaise(eligibleSubtotalPaise * selected.value / 100, roundingMode)
      : selected.value
    : 0;
  const discountAmountPaise = Math.min(eligibleSubtotalPaise, Math.max(0, rawDiscount));
  const discountedBase = subtotalPaise - discountAmountPaise;
  const appliesAfterDiscount = input.taxConfig.serviceChargeApplyAfterDiscount ?? true;
  const serviceBase = appliesAfterDiscount ? discountedBase : subtotalPaise;
  const serviceRate = Math.max(0, input.taxConfig.serviceChargePercent || 0);
  const serviceChargePaise = roundPaise(serviceBase * serviceRate / 100, roundingMode);

  // Distribute discount across eligible lines so item-level taxable amounts sum to discountedBase.
  const discountWeights = input.lines.map((line, idx) => (isLineSelected(line) ? lineGrosses[idx] : 0));
  const lineDiscountShares = distributeByWeights(discountAmountPaise, discountWeights);

  const pricesIncludeTax = Boolean(input.taxConfig.pricesIncludeTax);
  const taxItems: TaxLineBreakdown[] = input.lines.map((line, idx) => {
    const grossLinePaise = lineGrosses[idx];
    const discountSharePaise = lineDiscountShares[idx] ?? 0;
    const postDiscountLinePaise = Math.max(0, grossLinePaise - discountSharePaise);
    const spec = resolveLineTaxSpec(line, input.taxConfig, nowMs);

    const lineTaxPaise = pricesIncludeTax
      ? (spec.ratePercent > 0
          ? roundPaise(postDiscountLinePaise * spec.ratePercent / (100 + spec.ratePercent), roundingMode)
          : 0)
      : roundPaise(postDiscountLinePaise * spec.ratePercent / 100, roundingMode);
    const taxableAmountPaise = pricesIncludeTax
      ? postDiscountLinePaise - lineTaxPaise
      : postDiscountLinePaise;
    const cgstPaise =
      spec.ratePercent > 0 && lineTaxPaise > 0
        ? roundPaise(lineTaxPaise * spec.cgstPercent / spec.ratePercent, roundingMode)
        : 0;
    const sgstPaise = Math.max(0, lineTaxPaise - cgstPaise);

    return {
      menuItemId: line.menuItemId ?? null,
      categoryId: line.categoryId ?? null,
      name: line.itemNameSnapshot ?? 'Item',
      quantity: line.quantity,
      grossLinePaise,
      discountSharePaise,
      taxableAmountPaise,
      taxRatePercent: spec.ratePercent,
      cgstPercent: spec.cgstPercent,
      sgstPercent: spec.sgstPercent,
      cgstPaise,
      sgstPaise,
      taxAmountPaise: lineTaxPaise,
      taxCategory: spec.taxCategory,
      ruleId: spec.ruleId,
    };
  });

  // Preserve exact aggregate calculation when all lines share the restaurant-level rate;
  // sum item-level taxes when mixed item tax rules apply.
  const hasMixedRates =
    taxItems.some((item) => item.ruleId !== null) &&
    new Set(taxItems.map((item) => item.taxRatePercent)).size > 1;
  const fallbackTaxRate = isWithinEffectiveWindow(
    input.taxConfig.effectiveFrom,
    input.taxConfig.effectiveTo,
    nowMs
  )
    ? Math.max(0, input.taxConfig.taxRatePercent || 0)
    : 0;
  const effectiveOrderRate =
    taxItems.length > 0 && new Set(taxItems.map((i) => i.taxRatePercent)).size === 1
      ? taxItems[0].taxRatePercent
      : fallbackTaxRate;
  const taxAmountPaise = hasMixedRates
    ? taxItems.reduce((sum, item) => sum + item.taxAmountPaise, 0)
    : pricesIncludeTax
      ? (effectiveOrderRate > 0
          ? roundPaise(discountedBase * effectiveOrderRate / (100 + effectiveOrderRate), roundingMode)
          : 0)
      : roundPaise(discountedBase * effectiveOrderRate / 100, roundingMode);

  const totalTaxablePaise = pricesIncludeTax
    ? discountedBase - taxAmountPaise
    : discountedBase;
  const orderCgstPercent =
    input.taxConfig.cgstPercent != null ? Math.max(0, input.taxConfig.cgstPercent) : effectiveOrderRate / 2;
  const orderSgstPercent =
    input.taxConfig.sgstPercent != null ? Math.max(0, input.taxConfig.sgstPercent) : effectiveOrderRate - orderCgstPercent;
  const totalCgstPaise = hasMixedRates
    ? taxItems.reduce((sum, item) => sum + item.cgstPaise, 0)
    : effectiveOrderRate > 0 && taxAmountPaise > 0
      ? roundPaise(taxAmountPaise * orderCgstPercent / effectiveOrderRate, roundingMode)
      : 0;
  const totalSgstPaise = Math.max(0, taxAmountPaise - totalCgstPaise);

  // Reconcile item-level tax, CGST, and SGST with order-level totals so both levels always match.
  const itemTaxSum = taxItems.reduce((sum, item) => sum + item.taxAmountPaise, 0);
  const taxDiff = taxAmountPaise - itemTaxSum;
  if (taxDiff !== 0 && taxItems.length > 0) {
    const adjustableIndices = taxItems
      .map((item, idx) => ({ idx, weight: item.taxRatePercent > 0 ? item.grossLinePaise : 0 }))
      .filter((entry) => entry.weight > 0)
      .sort((a, b) => b.weight - a.weight);
    const targets = adjustableIndices.length > 0
      ? adjustableIndices
      : taxItems.map((_, idx) => ({ idx, weight: 1 }));
    const step = taxDiff > 0 ? 1 : -1;
    let remaining = Math.abs(taxDiff);
    let cursor = 0;
    while (remaining > 0) {
      const targetIdx = targets[cursor % targets.length].idx;
      const item = taxItems[targetIdx];
      if (step > 0 || item.taxAmountPaise > 0) {
        item.taxAmountPaise += step;
        if (pricesIncludeTax) {
          item.taxableAmountPaise = Math.max(0, item.grossLinePaise - item.discountSharePaise - item.taxAmountPaise);
        }
        remaining -= 1;
      }
      cursor += 1;
      if (cursor > targets.length * (Math.abs(taxDiff) + 2)) break;
    }
  }

  // Reconcile item CGST/SGST so sums equal totalCgstPaise and totalSgstPaise.
  for (const item of taxItems) {
    item.cgstPaise =
      item.taxRatePercent > 0 && item.taxAmountPaise > 0
        ? roundPaise(item.taxAmountPaise * item.cgstPercent / item.taxRatePercent, roundingMode)
        : 0;
    item.sgstPaise = Math.max(0, item.taxAmountPaise - item.cgstPaise);
  }
  const cgstDiff = totalCgstPaise - taxItems.reduce((sum, item) => sum + item.cgstPaise, 0);
  if (cgstDiff !== 0 && taxItems.length > 0) {
    const step = cgstDiff > 0 ? 1 : -1;
    let remaining = Math.abs(cgstDiff);
    for (let i = 0; i < taxItems.length && remaining > 0; i++) {
      const item = taxItems[i];
      if ((step > 0 && item.sgstPaise > 0) || (step < 0 && item.cgstPaise > 0)) {
        item.cgstPaise += step;
        item.sgstPaise -= step;
        remaining -= 1;
      }
    }
  }

  const totalAmountPaise = pricesIncludeTax
    ? discountedBase + serviceChargePaise
    : discountedBase + taxAmountPaise + serviceChargePaise;

  return {
    subtotalPaise,
    discountAmountPaise,
    taxAmountPaise,
    serviceChargePaise,
    totalAmountPaise,
    pricingSnapshot: {
      serviceCharge: { ratePercent: serviceRate, appliesAfterDiscount, amountPaise: serviceChargePaise },
      discount: selected ? {
        id: selected.id,
        label: selected.label,
        type: selected.type,
        value: selected.value,
        amountPaise: discountAmountPaise,
      } : null,
      tax: {
        mode: pricesIncludeTax ? 'INCLUSIVE' : 'EXCLUSIVE',
        roundingMode,
        taxRatePercent: effectiveOrderRate,
        cgstPercent: orderCgstPercent,
        sgstPercent: orderSgstPercent,
        taxableAmountPaise: totalTaxablePaise,
        cgstPaise: totalCgstPaise,
        sgstPaise: totalSgstPaise,
        taxAmountPaise,
        effectiveAt: nowDate.toISOString(),
        items: taxItems,
      },
      rounding: roundingMode === 'HALF_UP' ? 'NEAREST_PAISE' : roundingMode,
    },
  };
}