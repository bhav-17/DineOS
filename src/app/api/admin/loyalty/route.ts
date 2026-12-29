import { NextResponse } from 'next/server';
import { getActiveMembership, requireAuth } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { getLoyaltyProgram, upsertLoyaltyProgram } from '@/services/loyalty';
import { DEFAULT_LOYALTY_PROGRAM_CONFIG } from '@/services/loyalty/logic';

export async function GET() {
  try {
    const user = await requireAuth();
    const membership = await getActiveMembership(user.id);
    if (!membership) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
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
    const user = await requireAuth();
    const membership = await getActiveMembership(user.id);
    if (!membership) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const body = await request.json();
    const program = await upsertLoyaltyProgram(membership.restaurantId, membership, body);
    return NextResponse.json({ program });
  } catch (err) {
    return jsonError(err);
  }
}
