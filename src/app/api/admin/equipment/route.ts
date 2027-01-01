import { NextResponse } from 'next/server';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { createEquipmentSchema } from '@/lib/validations/schemas';
import {
  createEquipment,
  listEquipmentWorkspace,
  requireEquipmentManagerAccess,
} from '@/services/equipment';

export async function GET(request: Request) {
  try {
    const actor = await requireEquipmentManagerAccess(request);
    const includeInactive = new URL(request.url).searchParams.get('includeInactive') !== 'false';
    return NextResponse.json(await listEquipmentWorkspace(actor, includeInactive), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireEquipmentManagerAccess(request);
    const parsed = createEquipmentSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new DomainError(parsed.error.issues[0]?.message || 'Invalid equipment payload.');
    }
    return NextResponse.json(await createEquipment(actor, parsed.data), { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
