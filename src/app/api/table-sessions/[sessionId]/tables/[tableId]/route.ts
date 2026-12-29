import { NextResponse } from 'next/server';
import { getActiveMembership, requireAuth } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { detachTableFromSession } from '@/services/tables';

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ sessionId: string; tableId: string }> }
) {
  try {
    const user = await requireAuth();
    const membership = await getActiveMembership(user.id);
    if (!membership) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const { sessionId, tableId } = await context.params;
    const detached = await detachTableFromSession(membership, sessionId, tableId);
    return NextResponse.json({ detached });
  } catch (err) {
    return jsonError(err);
  }
}
