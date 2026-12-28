import { NextResponse } from 'next/server';
import { requireActiveMembership } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { getLoyaltyProgram, upsertLoyaltyProgram } from '@/services/loyalty';
import { DEFAULT_LOYALTY_PROGRAM_CONFIG } from '@/services/loyalty/logic';

export async function GET() {
  try {
    const membership = await requireActiveMembership();
    const program = await getLoyaltyProgram(membership.restaurantId);
    return NextResponse.json({
      program: program ?? {
        id: '',
        restaurantId: membership.restaurantId,
        ...DEFAULT_LOYALTY_PROGRAM_CONFIG,
        createdAt: '',
        updatedAt: '',
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(request: Request) {
  try {
    const membership = await requireActiveMembership();
    const body = await request.json();
    const program = await upsertLoyaltyProgram(membership.restaurantId, membership, body);
    return NextResponse.json({ program });
  } catch (err) {
    return jsonError(err);
  }
}
