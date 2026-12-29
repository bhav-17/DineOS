import { SupportRequestsBoard } from '@/components/staff/SupportRequestsBoard';
import { requirePortalPageAccess } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function StaffSupportPage() {
  await requirePortalPageAccess(['WAITER', 'MANAGER', 'OWNER'], '/staff/support');
  return <SupportRequestsBoard />;
}
