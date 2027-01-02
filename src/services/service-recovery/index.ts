import 'server-only';
import type { z } from 'zod';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData } from '@/lib/db';
import type {
  cancelServiceRecoverySchema,
  createServiceRecoverySchema,
  serviceRecoveryQuerySchema,
} from '@/lib/validations/schemas';
import type { RecoveryHistory, RecoveryRecord } from './logic';

type WriteResult = Pick<RecoveryRecord, 'id' | 'status'>;

export async function listServiceRecovery(
  restaurantId: string,
  { page, limit }: z.infer<typeof serviceRecoveryQuerySchema>
) {
  return unwrapData<RecoveryHistory>(
    await requireSupabaseDb().rpc('rpc_list_service_recovery', {
      p_restaurant_id: restaurantId,
      p_page: page,
      p_limit: limit,
    }),
    'rpc_list_service_recovery'
  );
}

export async function createServiceRecovery(
  actor: ActiveMembershipContext,
  input: z.infer<typeof createServiceRecoverySchema>,
  ipAddress: string | null
) {
  return unwrapData<WriteResult & { replayed: boolean }>(
    await requireSupabaseDb().rpc('rpc_create_service_recovery', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_order_number: input.orderNumber,
      p_link_feedback: input.linkFeedback,
      p_category: input.category,
      p_reason: input.reason,
      p_details: input.details,
      p_value_paise: input.valuePaise ?? null,
      p_idempotency_key: input.idempotencyKey,
      p_ip_address: ipAddress,
    }),
    'rpc_create_service_recovery'
  );
}

export async function cancelServiceRecovery(
  actor: ActiveMembershipContext,
  recordId: string,
  input: z.infer<typeof cancelServiceRecoverySchema>,
  ipAddress: string | null
) {
  return unwrapData<WriteResult>(
    await requireSupabaseDb().rpc('rpc_cancel_service_recovery', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_record_id: recordId,
      p_reason: input.reason,
      p_ip_address: ipAddress,
    }),
    'rpc_cancel_service_recovery'
  );
}
