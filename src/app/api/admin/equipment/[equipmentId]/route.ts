import { NextResponse } from 'next/server';
import { z } from 'zod';
import { DomainError } from '@/lib/errors';
import { jsonError } from '@/lib/http/responses';
import { updateEquipmentSchema } from '@/lib/validations/schemas';
import { requireEquipmentManagerAccess, updateEquipment } from '@/services/equipment';

const uuidParam = z.string().uuid();

export async function PATCH(
  request: Request,
  context: { params: Promise<{ equipmentId: string }> }
) {
  try {
    const actor = await requireEquipmentManagerAccess(request);
    const { equipmentId } = await context.params;
    if (!uuidParam.safeParse(equipmentId).success) {
      throw new DomainError('Invalid equipment ID.');
    }
    const parsed = updateEquipmentSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new DomainError(parsed.error.issues[0]?.message || 'Invalid equipment update payload.');
    }
    return NextResponse.json(await updateEquipment(actor, equipmentId, parsed.data));
  } catch (error) {
    return jsonError(error);
  }
}
