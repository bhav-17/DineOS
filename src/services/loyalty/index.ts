import 'server-only';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData, unwrapList, unwrapMaybe } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { PERMISSIONS, hasPermission } from '@/lib/permissions/rbac';
import { mapLoyaltyLedgerEntry, mapLoyaltyProgram } from '@/lib/supabase/mappers';
import { loyaltyProgramConfigSchema } from '@/lib/validations/schemas';
import {
  calculateEarnedPoints,
  calculateRefundReversalPoints,
  DEFAULT_LOYALTY_PROGRAM_CONFIG,
  toLoyaltyCalculationProgram,
} from '@/services/loyalty/logic';
import type {
  DbLoyaltyLedgerRow,
  DbLoyaltyProgramRow,
  LoyaltyLedgerEntryModel,
  LoyaltyProgramModel,
} from '@/types/database';

export async function getLoyaltyProgram(restaurantId: string): Promise<LoyaltyProgramModel | null> {
  const db = requireSupabaseDb();
  const row = unwrapMaybe(
    await db
      .from('loyalty_programs')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .maybeSingle<DbLoyaltyProgramRow>(),
    'getLoyaltyProgram'
  );
  return row ? mapLoyaltyProgram(row) : null;
}

export async function upsertLoyaltyProgram(
  restaurantId: string,
  membership: ActiveMembershipContext,
  rawInput: unknown
): Promise<LoyaltyProgramModel> {
  if (membership.restaurantId !== restaurantId) {
    throw new DomainError('You cannot modify another restaurant loyalty programme.', 403);
  }
  if (!hasPermission(membership.role, membership.permissions, PERMISSIONS.SETTINGS_MANAGE) && membership.role !== 'MANAGER') {
    throw new DomainError('Only restaurant owners or managers can configure the loyalty programme.', 403);
  }

  const parsed = loyaltyProgramConfigSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new DomainError(parsed.error.issues[0]?.message || 'Invalid loyalty programme settings', 400);
  }

  const db = requireSupabaseDb();
  const row = unwrapData(
    await db
      .from('loyalty_programs')
      .upsert(
        {
          restaurant_id: restaurantId,
          is_enabled: parsed.data.isEnabled,
          points_per_unit: parsed.data.pointsPerUnit,
          currency_unit_paise: parsed.data.currencyUnitPaise,
          min_order_paise: parsed.data.minOrderPaise,
          point_value_paise: parsed.data.pointValuePaise,
          min_redeem_points: parsed.data.minRedeemPoints,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'restaurant_id' }
      )
      .select('*')
      .single<DbLoyaltyProgramRow>(),
    'upsertLoyaltyProgram'
  );

  return mapLoyaltyProgram(row);
}

export async function getCustomerLoyaltyBalance(
  restaurantId: string,
  customerId: string
): Promise<number> {
  const db = requireSupabaseDb();
  const { data, error } = await db.rpc('rpc_get_customer_loyalty_balance', {
    p_restaurant_id: restaurantId,
    p_customer_id: customerId,
  });

  if (error) {
    throw new DomainError('Unable to fetch loyalty balance.', 500);
  }
  return Number(data ?? 0);
}

export async function listCustomerLoyaltyLedger(params: {
  restaurantId: string;
  customerId: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  entries: LoyaltyLedgerEntryModel[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.min(50, Math.max(1, Math.floor(params.pageSize ?? 20)));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const db = requireSupabaseDb();
  const { data, error, count } = await db
    .from('loyalty_ledger')
    .select('*', { count: 'exact' })
    .eq('restaurant_id', params.restaurantId)
    .eq('customer_id', params.customerId)
    .order('created_at', { ascending: false })
    .range(from, to)
    .returns<DbLoyaltyLedgerRow[]>();

  if (error) {
    throw new DomainError('Unable to load loyalty transaction history.', 500);
  }

  return {
    entries: (data ?? []).map(mapLoyaltyLedgerEntry),
    total: count ?? 0,
    page,
    pageSize,
  };
}

export async function getCustomerLoyaltySummary(params: {
  restaurantId: string;
  customerId: string;
  page?: number;
  pageSize?: number;
}) {
  const [program, balance, ledger] = await Promise.all([
    getLoyaltyProgram(params.restaurantId),
    getCustomerLoyaltyBalance(params.restaurantId, params.customerId),
    listCustomerLoyaltyLedger(params),
  ]);

  return {
    program: program ?? {
      id: '',
      restaurantId: params.restaurantId,
      ...DEFAULT_LOYALTY_PROGRAM_CONFIG,
      createdAt: '',
      updatedAt: '',
    },
    balance,
    ledger,
  };
}

export async function redeemLoyaltyPointsForOrder(params: {
  restaurantId: string;
  customerId: string;
  orderId: string;
  points: number;
  idempotencyKey: string;
  description?: string;
}): Promise<{ entryId: string; pointsDelta: number; balance: number; idempotentReplay: boolean }> {
  const db = requireSupabaseDb();
  const { data, error } = await db.rpc('rpc_redeem_loyalty_points', {
    p_restaurant_id: params.restaurantId,
    p_customer_id: params.customerId,
    p_order_id: params.orderId,
    p_points: params.points,
    p_idempotency_key: params.idempotencyKey,
    p_description: params.description ?? 'Points redeemed at checkout',
  });

  if (error) {
    const msg = error.message || 'Unable to redeem loyalty points';
    if (msg.toLowerCase().includes('insufficient')) {
      throw new DomainError(msg, 409);
    }
    throw new DomainError(msg, 400);
  }

  const res = data as {
    entry_id: string;
    points_delta: number;
    balance: number;
    idempotent_replay: boolean;
  };
  return {
    entryId: res.entry_id,
    pointsDelta: Number(res.points_delta),
    balance: Number(res.balance),
    idempotentReplay: Boolean(res.idempotent_replay),
  };
}

export async function earnLoyaltyPointsForOrder(params: {
  restaurantId: string;
  customerId: string | null;
  orderId: string;
  paymentId: string | null;
  eligibleAmountPaise: number;
  orderNumber?: number;
}): Promise<{ earnedPoints: number; idempotentReplay: boolean }> {
  if (!params.customerId) {
    return { earnedPoints: 0, idempotentReplay: false };
  }

  const program = await getLoyaltyProgram(params.restaurantId);
  const calcProgram = toLoyaltyCalculationProgram(program);
  const points = calculateEarnedPoints(params.eligibleAmountPaise, calcProgram);
  if (points <= 0) {
    return { earnedPoints: 0, idempotentReplay: false };
  }

  const db = requireSupabaseDb();
  const idempotencyKey = `earn:order:${params.orderId}`;
  const description = params.orderNumber
    ? `Earned from order #${params.orderNumber}`
    : 'Earned from order';

  const { data, error } = await db.rpc('rpc_earn_loyalty_points', {
    p_restaurant_id: params.restaurantId,
    p_customer_id: params.customerId,
    p_order_id: params.orderId,
    p_payment_id: params.paymentId,
    p_points: points,
    p_idempotency_key: idempotencyKey,
    p_description: description,
  });

  if (error) {
    throw new DomainError('Unable to credit loyalty points.', 500);
  }

  const res = data as { points_delta: number; idempotent_replay: boolean };
  return {
    earnedPoints: Number(res.points_delta ?? 0),
    idempotentReplay: Boolean(res.idempotent_replay),
  };
}

export async function reverseLoyaltyPointsForRefund(params: {
  restaurantId: string;
  customerId: string | null;
  orderId: string;
  paymentRefundId: string | null;
  refundedAmountPaise: number;
  orderTotalPaise: number;
  orderNumber?: number;
}): Promise<{ reversedPoints: number; idempotentReplay: boolean }> {
  if (!params.customerId) {
    return { reversedPoints: 0, idempotentReplay: false };
  }

  const db = requireSupabaseDb();
  const ledgerRows = unwrapList(
    await db
      .from('loyalty_ledger')
      .select('transaction_type, points_delta')
      .eq('restaurant_id', params.restaurantId)
      .eq('order_id', params.orderId)
      .eq('customer_id', params.customerId)
      .returns<Pick<DbLoyaltyLedgerRow, 'transaction_type' | 'points_delta'>[]>(),
    'reverseLoyaltyPointsLookup'
  );

  let earnedPoints = 0;
  let alreadyReversedPoints = 0;
  for (const row of ledgerRows) {
    if (row.transaction_type === 'earn') {
      earnedPoints += Number(row.points_delta);
    } else if (row.transaction_type === 'refund_reversal') {
      alreadyReversedPoints += Math.abs(Number(row.points_delta));
    }
  }

  const pointsToReverse = calculateRefundReversalPoints({
    earnedPoints,
    alreadyReversedPoints,
    refundedAmountPaise: params.refundedAmountPaise,
    orderTotalPaise: params.orderTotalPaise,
  });

  if (pointsToReverse <= 0) {
    return { reversedPoints: 0, idempotentReplay: false };
  }

  const idempotencyKey = params.paymentRefundId
    ? `refund_reversal:${params.paymentRefundId}`
    : `refund_reversal:order:${params.orderId}:${params.refundedAmountPaise}`;
  const description = params.orderNumber
    ? `Points reversed for refund on order #${params.orderNumber}`
    : 'Points reversed for order refund';

  const { data, error } = await db.rpc('rpc_reverse_loyalty_points', {
    p_restaurant_id: params.restaurantId,
    p_customer_id: params.customerId,
    p_order_id: params.orderId,
    p_payment_refund_id: params.paymentRefundId,
    p_points: pointsToReverse,
    p_idempotency_key: idempotencyKey,
    p_description: description,
  });

  if (error) {
    throw new DomainError('Unable to reverse loyalty points for refund.', 500);
  }

  const res = data as { points_delta: number; idempotent_replay: boolean };
  return {
    reversedPoints: Math.abs(Number(res.points_delta ?? 0)),
    idempotentReplay: Boolean(res.idempotent_replay),
  };
}
