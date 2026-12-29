import { NextResponse } from 'next/server';
import { getAuthenticatedUser, getDiningContextCookie } from '@/lib/auth/session';
import { DomainError } from '@/lib/errors';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { checkRateLimit, RATE_LIMIT_POLICIES, rateLimitResponse } from '@/lib/security/rate-limit';
import { createSupportRequestSchema } from '@/lib/validations/schemas';
import { createSupportRequest, listCustomerSupportRequests, type CustomerIdentity } from '@/services/support';
import { getValidatedDiningContext } from '@/services/tables';

type Context = { params: Promise<{ orderId: string }> };

async function getIdentity(): Promise<CustomerIdentity> {
  const [user, dining, rawCookie] = await Promise.all([
    getAuthenticatedUser(),
    getValidatedDiningContext().catch(() => null),
    getDiningContextCookie(),
  ]);
  const identity = {
    tableSessionId: dining?.session.id ?? null,
    customerId: user?.id ?? null,
    guestSessionId: dining?.guestSessionId ?? rawCookie?.guestSessionId ?? null,
  };
  if (!identity.tableSessionId && !identity.customerId && !identity.guestSessionId) {
    throw new DomainError('Sign in or join your table to get help with this order.', 401);
  }
  return identity;
}

export async function GET(_request: Request, context: Context) {
  try {
    const { orderId } = await context.params;
    return NextResponse.json(await listCustomerSupportRequests(orderId, await getIdentity()));
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const { orderId } = await context.params;
    const identity = await getIdentity();
    const rl = await checkRateLimit(
      `support:${identity.customerId ?? identity.guestSessionId ?? identity.tableSessionId}`,
      RATE_LIMIT_POLICIES.supportRequest
    );
    if (!rl.allowed) {
      return rateLimitResponse(rl, 'Too many reports. Please wait a few minutes or call a waiter.');
    }

    const parsed = createSupportRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new DomainError(parsed.error.issues[0]?.message || 'Invalid report', 400);
    }
    const result = await createSupportRequest(orderId, identity, parsed.data, getClientIp(request));
    return NextResponse.json(result, { status: result.replayed ? 200 : 201 });
  } catch (err) {
    return jsonError(err);
  }
}
