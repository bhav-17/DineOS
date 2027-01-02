import { NextResponse } from 'next/server';
import { getAuthenticatedUser, requireAuth } from '@/lib/auth/session';
import { jsonError } from '@/lib/http/responses';
import {
  dietaryPreferencesInputSchema,
  getCustomerDietaryPreferences,
  saveCustomerDietaryPreferences,
} from '@/services/preferences';
import { DEFAULT_CUSTOMER_PREFERENCES } from '@/services/preferences/logic';

export async function GET() {
  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json(
        { authenticated: false, ...DEFAULT_CUSTOMER_PREFERENCES },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
    const prefs = await getCustomerDietaryPreferences(user.id);
    return NextResponse.json(
      { authenticated: true, ...prefs },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    return jsonError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const user = await requireAuth();
    const parsed = dietaryPreferencesInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid dietary preferences.' }, { status: 400 });
    }
    const saved = await saveCustomerDietaryPreferences(user.id, parsed.data);
    return NextResponse.json(
      { authenticated: true, ...saved },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    return jsonError(error);
  }
}
