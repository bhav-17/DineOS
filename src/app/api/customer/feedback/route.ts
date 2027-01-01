import { NextResponse } from 'next/server';
import {
  getAuthenticatedUser,
  getDiningContextCookie,
} from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import {
  getCustomerFeedbackWorkspace,
  submitOrUpdateFeedback,
} from '@/services/feedback';
import { getValidatedDiningContext } from '@/services/tables';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const cursor = url.searchParams.get('cursor');
    const limitParam = url.searchParams.get('limit');
    const limit = limitParam !== null ? Number(limitParam) : null;

    const [user, dining, rawCookie] = await Promise.all([
      getAuthenticatedUser(),
      getValidatedDiningContext().catch(() => null),
      getDiningContextCookie(),
    ]);
    const workspace = await getCustomerFeedbackWorkspace({
      tableSessionId: dining?.session.id ?? null,
      customerId: user?.id ?? null,
      guestSessionId: dining?.guestSessionId ?? rawCookie?.guestSessionId ?? null,
      cursor,
      limit,
    });
    return NextResponse.json(workspace);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const [user, dining, rawCookie] = await Promise.all([
      getAuthenticatedUser(),
      getValidatedDiningContext().catch(() => null),
      getDiningContextCookie(),
    ]);
    const body = await request.json();
    const saved = await submitOrUpdateFeedback(body, {
      tableSessionId: dining?.session.id ?? null,
      customerId: user?.id ?? null,
      guestSessionId: dining?.guestSessionId ?? rawCookie?.guestSessionId ?? null,
    });
    return NextResponse.json(
      {
        feedback: saved,
        alertStatus: saved.alertStatus ?? 'NONE',
        alertPending: saved.alertStatus === 'PENDING' || saved.alertStatus === 'FAILED',
      },
      { status: 201 }
    );
  } catch (err) {
    return jsonError(err);
  }
}
