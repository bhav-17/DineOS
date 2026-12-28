import type { LoyaltyProgramModel } from '@/types/database';

export const DEFAULT_LOYALTY_PROGRAM_CONFIG = {
  isEnabled: false,
  pointsPerUnit: 1,
  currencyUnitPaise: 10000, // ₹100
  minOrderPaise: 0,
  pointValuePaise: 100, // ₹1 per point
  minRedeemPoints: 100,
} as const;

export interface LoyaltyCalculationProgram {
  isEnabled: boolean;
  pointsPerUnit: number;
  currencyUnitPaise: number;
  minOrderPaise: number;
  pointValuePaise: number;
  minRedeemPoints: number;
}

/**
 * Calculates integer points earned for an eligible order amount in paise.
 * Uses floor division so fractional points are never awarded.
 */
export function calculateEarnedPoints(
  eligibleAmountPaise: number,
  program: LoyaltyCalculationProgram
): number {
  if (!program.isEnabled) return 0;
  if (!Number.isFinite(eligibleAmountPaise) || eligibleAmountPaise <= 0) return 0;
  if (eligibleAmountPaise < program.minOrderPaise) return 0;
  if (program.pointsPerUnit <= 0 || program.currencyUnitPaise <= 0) return 0;

  return Math.floor((eligibleAmountPaise * program.pointsPerUnit) / program.currencyUnitPaise);
}

/**
 * Calculates the discount value in paise for a given number of redeemed points.
 */
export function calculateRedemptionValuePaise(
  points: number,
  program: Pick<LoyaltyCalculationProgram, 'pointValuePaise'>
): number {
  if (!Number.isFinite(points) || points <= 0) return 0;
  if (!Number.isFinite(program.pointValuePaise) || program.pointValuePaise <= 0) return 0;
  return Math.floor(points) * program.pointValuePaise;
}

/**
 * Calculates the maximum points that can be redeemed for an order,
 * capped by both the customer's available balance and the eligible order total.
 */
export function calculateMaxRedeemablePoints(
  availableBalance: number,
  eligibleOrderTotalPaise: number,
  program: LoyaltyCalculationProgram
): number {
  if (!program.isEnabled) return 0;
  if (availableBalance < program.minRedeemPoints) return 0;
  if (eligibleOrderTotalPaise <= 0 || program.pointValuePaise <= 0) return 0;

  const maxByOrderValue = Math.floor(eligibleOrderTotalPaise / program.pointValuePaise);
  const maxPoints = Math.min(Math.floor(availableBalance), maxByOrderValue);
  if (maxPoints < program.minRedeemPoints) return 0;
  return maxPoints;
}

/**
 * Validates a customer's requested redemption points against programme rules,
 * available balance, and eligible order total.
 */
export function validateRedemptionRequest(params: {
  requestedPoints: number;
  availableBalance: number;
  eligibleOrderTotalPaise: number;
  program: LoyaltyCalculationProgram;
}): { ok: true; points: number; discountPaise: number } | { ok: false; message: string } {
  const { requestedPoints, availableBalance, eligibleOrderTotalPaise, program } = params;

  if (!program.isEnabled) {
    return { ok: false, message: 'Loyalty programme is not enabled at this restaurant.' };
  }
  if (!Number.isInteger(requestedPoints) || requestedPoints <= 0) {
    return { ok: false, message: 'Redemption points must be a positive whole number.' };
  }
  if (requestedPoints < program.minRedeemPoints) {
    return {
      ok: false,
      message: `Minimum ${program.minRedeemPoints} points required for redemption.`,
    };
  }
  if (requestedPoints > availableBalance) {
    return {
      ok: false,
      message: `Insufficient loyalty points. Available balance: ${availableBalance}.`,
    };
  }

  const discountPaise = calculateRedemptionValuePaise(requestedPoints, program);
  if (discountPaise > eligibleOrderTotalPaise) {
    return {
      ok: false,
      message: 'Redemption value cannot exceed the eligible order total.',
    };
  }

  return { ok: true, points: requestedPoints, discountPaise };
}

/**
 * Calculates deterministic integer points to reverse on a full or partial refund.
 * Proportional to refundedAmountPaise / orderTotalPaise, using floor rounding,
 * capped at the originally earned points minus any already reversed points.
 */
export function calculateRefundReversalPoints(params: {
  earnedPoints: number;
  alreadyReversedPoints: number;
  refundedAmountPaise: number;
  orderTotalPaise: number;
}): number {
  const { earnedPoints, alreadyReversedPoints, refundedAmountPaise, orderTotalPaise } = params;
  if (earnedPoints <= 0 || orderTotalPaise <= 0 || refundedAmountPaise <= 0) return 0;

  const remainingEarned = Math.max(0, earnedPoints - Math.max(0, alreadyReversedPoints));
  if (remainingEarned === 0) return 0;

  if (refundedAmountPaise >= orderTotalPaise) {
    return remainingEarned;
  }

  const proportional = Math.floor((earnedPoints * refundedAmountPaise) / orderTotalPaise);
  return Math.min(remainingEarned, Math.max(0, proportional));
}

export function toLoyaltyCalculationProgram(
  program: LoyaltyProgramModel | null
): LoyaltyCalculationProgram {
  if (!program) {
    return { ...DEFAULT_LOYALTY_PROGRAM_CONFIG };
  }
  return {
    isEnabled: program.isEnabled,
    pointsPerUnit: program.pointsPerUnit,
    currencyUnitPaise: program.currencyUnitPaise,
    minOrderPaise: program.minOrderPaise,
    pointValuePaise: program.pointValuePaise,
    minRedeemPoints: program.minRedeemPoints,
  };
}
