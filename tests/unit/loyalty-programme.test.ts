import { describe, expect, it } from 'vitest';
import {
  calculateEarnedPoints,
  calculateMaxRedeemablePoints,
  calculateRedemptionValuePaise,
  calculateRefundReversalPoints,
  validateRedemptionRequest,
  type LoyaltyCalculationProgram,
} from '@/services/loyalty/logic';
import { loyaltyProgramConfigSchema } from '@/lib/validations/schemas';

const activeProgram: LoyaltyCalculationProgram = {
  isEnabled: true,
  pointsPerUnit: 2,
  currencyUnitPaise: 10000, // ₹100
  minOrderPaise: 20000, // ₹200
  pointValuePaise: 100, // ₹1 per point
  minRedeemPoints: 50,
};

describe('Loyalty Programme Domain Logic (#115)', () => {
  describe('calculateEarnedPoints', () => {
    it('returns 0 when programme is disabled', () => {
      expect(calculateEarnedPoints(50000, { ...activeProgram, isEnabled: false })).toBe(0);
    });

    it('returns 0 when order is below minimum eligible order value', () => {
      expect(calculateEarnedPoints(19999, activeProgram)).toBe(0);
    });

    it('calculates integer points using floor rounding', () => {
      // ₹250 = 25000 paise -> (25000 * 2) / 10000 = 5 points
      expect(calculateEarnedPoints(25000, activeProgram)).toBe(5);
      // ₹249.99 = 24999 paise -> floor(4.9998) = 4 points
      expect(calculateEarnedPoints(24999, activeProgram)).toBe(4);
    });

    it('returns 0 for invalid or non-positive amounts', () => {
      expect(calculateEarnedPoints(0, activeProgram)).toBe(0);
      expect(calculateEarnedPoints(-1000, activeProgram)).toBe(0);
      expect(calculateEarnedPoints(Number.NaN, activeProgram)).toBe(0);
    });
  });

  describe('calculateRedemptionValuePaise & calculateMaxRedeemablePoints', () => {
    it('calculates redemption value in paise', () => {
      expect(calculateRedemptionValuePaise(75, activeProgram)).toBe(7500);
      expect(calculateRedemptionValuePaise(0, activeProgram)).toBe(0);
    });

    it('caps max redeemable points by both balance and order total', () => {
      // Balance 500, order ₹300 (30000 paise) -> max 300 pts
      expect(calculateMaxRedeemablePoints(500, 30000, activeProgram)).toBe(300);
      // Balance 100, order ₹300 -> max 100 pts
      expect(calculateMaxRedeemablePoints(100, 30000, activeProgram)).toBe(100);
      // Balance 40 (< minRedeemPoints 50) -> 0
      expect(calculateMaxRedeemablePoints(40, 30000, activeProgram)).toBe(0);
    });
  });

  describe('validateRedemptionRequest', () => {
    it('accepts valid redemption request', () => {
      const res = validateRedemptionRequest({
        requestedPoints: 100,
        availableBalance: 200,
        eligibleOrderTotalPaise: 15000,
        program: activeProgram,
      });
      expect(res).toEqual({ ok: true, points: 100, discountPaise: 10000 });
    });

    it('rejects when programme is disabled', () => {
      const res = validateRedemptionRequest({
        requestedPoints: 100,
        availableBalance: 200,
        eligibleOrderTotalPaise: 15000,
        program: { ...activeProgram, isEnabled: false },
      });
      expect(res.ok).toBe(false);
    });

    it('rejects below minimum redemption points', () => {
      const res = validateRedemptionRequest({
        requestedPoints: 25,
        availableBalance: 200,
        eligibleOrderTotalPaise: 15000,
        program: activeProgram,
      });
      expect(res.ok).toBe(false);
    });

    it('rejects insufficient balance', () => {
      const res = validateRedemptionRequest({
        requestedPoints: 250,
        availableBalance: 200,
        eligibleOrderTotalPaise: 50000,
        program: activeProgram,
      });
      expect(res.ok).toBe(false);
    });

    it('rejects redemption exceeding eligible order value', () => {
      const res = validateRedemptionRequest({
        requestedPoints: 200,
        availableBalance: 500,
        eligibleOrderTotalPaise: 15000, // ₹150 < 200 pts * ₹1
        program: activeProgram,
      });
      expect(res.ok).toBe(false);
    });
  });

  describe('calculateRefundReversalPoints', () => {
    it('reverses all remaining earned points on full refund', () => {
      expect(
        calculateRefundReversalPoints({
          earnedPoints: 20,
          alreadyReversedPoints: 0,
          refundedAmountPaise: 50000,
          orderTotalPaise: 50000,
        })
      ).toBe(20);
    });

    it('reverses proportional points with deterministic floor rounding on partial refund', () => {
      // 20 earned on ₹500, ₹125 refunded -> floor(20 * 12500 / 50000) = 5
      expect(
        calculateRefundReversalPoints({
          earnedPoints: 20,
          alreadyReversedPoints: 0,
          refundedAmountPaise: 12500,
          orderTotalPaise: 50000,
        })
      ).toBe(5);
    });

    it('never reverses more than remaining earned points', () => {
      expect(
        calculateRefundReversalPoints({
          earnedPoints: 20,
          alreadyReversedPoints: 18,
          refundedAmountPaise: 50000,
          orderTotalPaise: 50000,
        })
      ).toBe(2);
    });
  });

  describe('loyaltyProgramConfigSchema', () => {
    it('accepts valid configuration', () => {
      const parsed = loyaltyProgramConfigSchema.safeParse({
        isEnabled: true,
        pointsPerUnit: 5,
        currencyUnitPaise: 10000,
        minOrderPaise: 0,
        pointValuePaise: 100,
        minRedeemPoints: 50,
      });
      expect(parsed.success).toBe(true);
    });

    it('rejects negative or zero invalid values', () => {
      expect(
        loyaltyProgramConfigSchema.safeParse({
          isEnabled: true,
          pointsPerUnit: 0,
          currencyUnitPaise: 10000,
          minOrderPaise: -1,
          pointValuePaise: 0,
          minRedeemPoints: 0,
        }).success
      ).toBe(false);
    });
  });
});
