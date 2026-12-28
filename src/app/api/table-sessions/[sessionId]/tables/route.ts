import { NextResponse } from 'next/server';
import { getActiveMembership, requireAuth } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { attachTableToSession, listSessionLinkedTables } from '@/services/tables';

export async function GET(
  _request: Request,
  context: { params: Promise<{ sessionId: string }> }
) {
  try {
    const user = await requireAuth();
    const membership = await getActiveMembership(user.id);
    if (!membership) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const { sessionId } = await context.params;
    const tables = await listSessionLinkedTables(membership.restaurantId, sessionId);
    return NextResponse.json({ tables });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ sessionId: string }> }
) {
  try {
    const user = await requireAuth();
    const membership = await getActiveMembership(user.id);
    if (!membership) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const { sessionId } = await context.params;
    const body = await request.json();
    const assignment = await attachTableToSession(membership, sessionId, body);
    return NextResponse.json({ assignment }, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
