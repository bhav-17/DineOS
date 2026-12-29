import { describe, expect, it } from 'vitest';
import { calculateConfigurableOrderPricing } from '@/services/orders/pricing-rules';
import {
  allocateProportionalTaxForRefund,
  calculateCustomSplit,
  calculateEqualSplit,
  calculateItemBasedSplit,
} from '@/services/payments/logic';
import { taxConfigUpdateSchema } from '@/lib/validations/schemas';

describe('restaurant tax configuration and immutable breakdowns', () => {
  it('computes tax-exclusive and tax-inclusive breakdowns with CGST/SGST split', () => {
    const exclusive = calculateConfigurableOrderPricing({
      lines: [
        { menuItemId: 'm1', itemNameSnapshot: 'Paneer Tikka', basePricePaise: 20000, customizations: [], quantity: 1 },
      ],
      taxConfig: {
        taxRatePercent: 5,
        cgstPercent: 2.5,
        sgstPercent: 2.5,
        pricesIncludeTax: false,
        serviceChargePercent: 10,
      },
      now: new Date('2026-12-29T12:00:00Z'),
    });

    expect(exclusive.taxAmountPaise).toBe(1000);
    expect(exclusive.serviceChargePaise).toBe(2000);
    expect(exclusive.totalAmountPaise).toBe(23000);
    expect(exclusive.pricingSnapshot.tax).toMatchObject({
      mode: 'EXCLUSIVE',
      taxRatePercent: 5,
      taxableAmountPaise: 20000,
      cgstPaise: 500,
      sgstPaise: 500,
      taxAmountPaise: 1000,
    });

    const inclusive = calculateConfigurableOrderPricing({
      lines: [
        { menuItemId: 'm1', itemNameSnapshot: 'Paneer Tikka', basePricePaise: 21000, customizations: [], quantity: 1 },
      ],
      taxConfig: {
        taxRatePercent: 5,
        cgstPercent: 2.5,
        sgstPercent: 2.5,
        pricesIncludeTax: true,
        serviceChargePercent: 0,
      },
      now: new Date('2026-12-29T12:00:00Z'),
    });

    expect(inclusive.taxAmountPaise).toBe(1000);
    expect(inclusive.totalAmountPaise).toBe(21000);
    expect(inclusive.pricingSnapshot.tax?.taxableAmountPaise).toBe(20000);
  });

  it('applies item-level tax classifications, effective dates, and rounding modes', () => {
    const pricing = calculateConfigurableOrderPricing({
      lines: [
        {
          menuItemId: 'water',
          categoryId: 'cat-bev',
          itemNameSnapshot: 'Bottled Water',
          basePricePaise: 5000,
          customizations: [],
          quantity: 1,
        },
        {
          menuItemId: 'coffee',
          categoryId: 'cat-cafe',
          itemNameSnapshot: 'Cold Brew',
          basePricePaise: 10001,
          customizations: [],
          quantity: 1,
        },
      ],
      taxConfig: {
        taxRatePercent: 5,
        pricesIncludeTax: false,
        roundingMode: 'FLOOR',
        serviceChargePercent: 0,
        taxRules: [
          {
            id: 'exempt-water',
            label: 'Exempt Water',
            enabled: true,
            taxCategory: 'EXEMPT',
            ratePercent: 0,
            menuItemIds: ['water'],
          },
          {
            id: 'cafe-18',
            label: 'Beverage 18%',
            enabled: true,
            taxCategory: 'STANDARD',
            ratePercent: 18,
            categoryIds: ['cat-cafe'],
            effectiveFrom: '2026-01-01T00:00:00Z',
            effectiveTo: '2027-01-01T00:00:00Z',
          },
        ],
      },
      now: new Date('2026-12-29T12:00:00Z'),
    });

    expect(pricing.pricingSnapshot.tax?.items[0]).toMatchObject({
      name: 'Bottled Water',
      taxCategory: 'EXEMPT',
      taxRatePercent: 0,
      taxAmountPaise: 0,
    });
    expect(pricing.pricingSnapshot.tax?.items[1]).toMatchObject({
      name: 'Cold Brew',
      taxRatePercent: 18,
      taxAmountPaise: 1800,
    });
    expect(pricing.taxAmountPaise).toBe(1800);
  });

  it('allocates tax and CGST/SGST proportionally across splits and partial refunds', () => {
    const equal = calculateEqualSplit(
      {
        subtotalPaise: 20000,
        taxAmountPaise: 1001,
        serviceChargePaise: 1000,
        discountAmountPaise: 0,
        totalAmountPaise: 22001,
        cgstPaise: 501,
        sgstPaise: 500,
      },
      ['Alice', 'Bob']
    );
    expect(equal[0].taxOnlyPaise + equal[1].taxOnlyPaise).toBe(1001);
    expect(equal[0].cgstPaise + equal[1].cgstPaise).toBe(501);
    expect(equal[0].sgstPaise + equal[1].sgstPaise).toBe(500);

    const itemSplit = calculateItemBasedSplit(
      {
        subtotalPaise: 15000,
        taxAmountPaise: 1800,
        serviceChargePaise: 0,
        discountAmountPaise: 0,
        totalAmountPaise: 16800,
        itemTaxByOrderItemId: {
          oi1: { taxAmountPaise: 0, cgstPaise: 0, sgstPaise: 0 },
          oi2: { taxAmountPaise: 1800, cgstPaise: 900, sgstPaise: 900 },
        },
      },
      [
        { id: 'oi1', quantity: 1, totalPricePaise: 5000 },
        { id: 'oi2', quantity: 1, totalPricePaise: 10000 },
      ],
      [
        { participantName: 'Alice', items: [{ orderItemId: 'oi1', quantityAllocated: 1 }] },
        { participantName: 'Bob', items: [{ orderItemId: 'oi2', quantityAllocated: 1 }] },
      ]
    );
    expect(itemSplit[0].taxOnlyPaise).toBe(0);
    expect(itemSplit[1].taxOnlyPaise).toBe(1800);

    const custom = calculateCustomSplit(
      {
        subtotalPaise: 10000,
        taxAmountPaise: 500,
        serviceChargePaise: 500,
        discountAmountPaise: 0,
        totalAmountPaise: 11000,
      },
      [
        { participantName: 'Alice', amountDuePaise: 5500 },
        { participantName: 'Bob', amountDuePaise: 5500 },
      ]
    );
    expect(custom[0].taxOnlyPaise + custom[1].taxOnlyPaise).toBe(500);

    const firstRefund = allocateProportionalTaxForRefund({
      orderTotalPaise: 10500,
      orderTaxPaise: 500,
      orderCgstPaise: 250,
      orderSgstPaise: 250,
      refundAmountPaise: 5250,
    });
    expect(firstRefund.taxPaise).toBe(250);

    const finalRefund = allocateProportionalTaxForRefund({
      orderTotalPaise: 10500,
      orderTaxPaise: 500,
      orderCgstPaise: 250,
      orderSgstPaise: 250,
      refundAmountPaise: 5250,
      alreadyRefundedPaise: 5250,
      alreadyRefundedTaxPaise: firstRefund.taxPaise,
    });
    expect(firstRefund.taxPaise + finalRefund.taxPaise).toBe(500);
  });

  it('validates taxConfigUpdateSchema rules and rejects mismatched CGST/SGST or invalid GSTIN', () => {
    expect(
      taxConfigUpdateSchema.safeParse({
        taxRatePercent: 5,
        cgstPercent: 2.5,
        sgstPercent: 2.5,
        pricesIncludeTax: false,
        roundingMode: 'HALF_UP',
        gstin: '27AABCU9603R1ZM',
        taxRules: [],
      }).success
    ).toBe(true);

    expect(
      taxConfigUpdateSchema.safeParse({
        taxRatePercent: 5,
        cgstPercent: 3,
        sgstPercent: 3,
      }).success
    ).toBe(false);

    expect(
      taxConfigUpdateSchema.safeParse({
        taxRatePercent: 5,
        gstin: 'INVALID',
      }).success
    ).toBe(false);
  });

  it('reconciles item-level tax, CGST, and SGST sums with order-level totals for small and odd amounts', () => {
    const pricing = calculateConfigurableOrderPricing({
      lines: [
        { menuItemId: 'a', itemNameSnapshot: 'Chai', basePricePaise: 101, customizations: [], quantity: 1 },
        { menuItemId: 'b', itemNameSnapshot: 'Bun', basePricePaise: 103, customizations: [], quantity: 1 },
        { menuItemId: 'c', itemNameSnapshot: 'Puff', basePricePaise: 105, customizations: [], quantity: 1 },
      ],
      taxConfig: {
        taxRatePercent: 5,
        cgstPercent: 2.5,
        sgstPercent: 2.5,
        pricesIncludeTax: false,
        serviceChargePercent: 0,
      },
    });

    const tax = pricing.pricingSnapshot.tax!;
    const itemTaxSum = tax.items.reduce((s, it) => s + it.taxAmountPaise, 0);
    const itemCgstSum = tax.items.reduce((s, it) => s + it.cgstPaise, 0);
    const itemSgstSum = tax.items.reduce((s, it) => s + it.sgstPaise, 0);

    expect(itemTaxSum).toBe(tax.taxAmountPaise);
    expect(itemCgstSum).toBe(tax.cgstPaise);
    expect(itemSgstSum).toBe(tax.sgstPaise);
    expect(tax.cgstPaise + tax.sgstPaise).toBe(tax.taxAmountPaise);
  });
});
