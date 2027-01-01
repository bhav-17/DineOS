import { NextResponse } from 'next/server';
import { z } from 'zod';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { updateMaintenanceRecordSchema } from '@/lib/validations/schemas';
import { requireEquipmentManagerAccess, updateMaintenanceRecord } from '@/services/equipment';

const uuidParam = z.string().uuid();

export async function PATCH(
  request: Request,
  context: { params: Promise<{ recordId: string }> }
) {
  try {
    const actor = await requireEquipmentManagerAccess(request);
    const { recordId } = await context.params;
    if (!uuidParam.safeParse(recordId).success) {
      throw new DomainError('Invalid maintenance record ID.');
    }
    const parsed = updateMaintenanceRecordSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new DomainError(
        parsed.error.issues[0]?.message || 'Invalid maintenance update payload.'
      );
    }
    return NextResponse.json(await updateMaintenanceRecord(actor, recordId, parsed.data));
  } catch (error) {
    return jsonError(error);
  }
}
