import { FloorDashboardClient } from '@/components/staff/FloorDashboardClient';
import { requirePortalPageAccess } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function StaffRequestsPage() {
  const actor = await requirePortalPageAccess(['WAITER', 'MANAGER', 'OWNER'], '/staff/requests');
  return (
    <FloorDashboardClient
      restaurantId={actor.restaurantId}
      authMethod={actor.authMethod}
      currentUserId={actor.userId}
      currentRole={actor.role}
      mode="requests"
    />
  );
}
