import { NextResponse } from 'next/server';
import { requireRestaurantAccess } from '@/lib/auth/session';
import { getClientIp, jsonError } from '@/lib/http/responses';
import { PERMISSIONS } from '@/lib/permissions/rbac';
import {
  createOrganisationBranch,
  getOrganisationBranches,
  setBranchActive,
  transferOrganisationOwnership,
} from '@/services/organisations';

export async function GET() {
  try {
    const actor = await requireRestaurantAccess(['OWNER', 'MANAGER']);
    return NextResponse.json(await getOrganisationBranches(actor));
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER'], PERMISSIONS.SETTINGS_MANAGE);
    const body = await request.json();
    const result = await createOrganisationBranch(actor, body, getClientIp(request));
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const actor = await requireRestaurantAccess(['OWNER'], PERMISSIONS.SETTINGS_MANAGE);
    const body = (await request.json()) as { action?: string };
    if (body.action === 'setActive') {
      return NextResponse.json(await setBranchActive(actor, body, getClientIp(request)));
    }
    if (body.action === 'transferOwnership') {
      return NextResponse.json(
        await transferOrganisationOwnership(actor, body, getClientIp(request))
      );
    }
    return NextResponse.json({ error: 'Unknown branch action.' }, { status: 400 });
  } catch (err) {
    return jsonError(err);
  }
}
