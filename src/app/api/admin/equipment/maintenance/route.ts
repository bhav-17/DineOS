import { NextResponse } from 'next/server';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { createMaintenanceRecordSchema } from '@/lib/validations/schemas';
import { createMaintenanceRecord, requireEquipmentManagerAccess } from '@/services/equipment';

export async function POST(request: Request) {
  try {
    const actor = await requireEquipmentManagerAccess(request);
    const parsed = createMaintenanceRecordSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new DomainError(parsed.error.issues[0]?.message || 'Invalid maintenance record payload.');
    }
    return NextResponse.json(await createMaintenanceRecord(actor, parsed.data), { status: 201 });
  } catch (error) {
    return jsonError(error);
  }
}
