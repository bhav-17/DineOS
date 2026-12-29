import { FloorDashboardClient } from '@/components/staff/FloorDashboardClient';
import { requirePortalPageAccess } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function StaffOrdersPage() {
  const actor = await requirePortalPageAccess(['WAITER', 'MANAGER', 'OWNER'], '/staff/orders');
  return (
    <FloorDashboardClient
      restaurantId={actor.restaurantId}
      authMethod={actor.authMethod}
      currentUserId={actor.userId}
      currentRole={actor.role}
      mode="orders"
    />
  );
}
