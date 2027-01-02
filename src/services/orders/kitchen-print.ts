import 'server-only';
import { z } from 'zod';
import type { ActiveMembershipContext } from '@/lib/auth/session';
import { requireSupabaseDb, unwrapData } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { kitchenTicketPrintSchema } from '@/lib/validations/schemas';

export interface PrintableTicket {
  orderNumber: number;
  tableNumber: string | null;
  stationName: string | null;
  note: string | null;
  printed: boolean;
  items: Array<{
    name: string;
    quantity: number;
    note: string | null;
    modifiers: Array<{ group: string; name: string }>;
  }>;
}

export async function kitchenTicketPrint(
  actor: ActiveMembershipContext,
  orderId: string,
  input: unknown,
  preview: boolean
): Promise<PrintableTicket> {
  const schema = preview ? kitchenTicketPrintSchema.pick({ stationTicketId: true }) : kitchenTicketPrintSchema;
  const parsed = schema.safeParse(input);
  if (!z.uuid().safeParse(orderId).success || !parsed.success) {
    throw new DomainError('Invalid kitchen print request.', 400);
  }
  const { data } = parsed;
  return unwrapData<PrintableTicket>(
    await requireSupabaseDb().rpc('rpc_kitchen_ticket_print', {
      p_restaurant_id: actor.restaurantId,
      p_actor_user_id: actor.userId,
      p_actor_member_id: actor.memberId,
      p_order_id: orderId,
      p_station_ticket_id: data.stationTicketId,
      p_request_id: 'requestId' in data ? data.requestId : null,
      p_reason: 'reprintReason' in data ? data.reprintReason : null,
    }),
    'kitchenTicketPrint'
  );
}
