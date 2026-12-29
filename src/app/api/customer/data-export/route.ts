import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import { exportCustomerData } from '@/services/customer-export';

export async function GET(request: Request) {
  try {
    const user = await requireAuth();
    const url = new URL(request.url);
    const requestedCustomerId = url.searchParams.get('customerId') ?? url.searchParams.get('userId');
    if (requestedCustomerId && requestedCustomerId !== user.id) {
      return NextResponse.json(
        { error: 'You may only export your own account data.' },
        { status: 403 }
      );
    }

    const payload = await exportCustomerData(user);
    const datePart = payload.generatedAt.slice(0, 10);

    return new NextResponse(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="dineos-data-export-${datePart}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return jsonError(err);
  }
}
