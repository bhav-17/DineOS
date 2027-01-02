import { ServiceRecoveryBoard } from '@/components/admin/ServiceRecoveryBoard';
import { requirePortalPageAccess } from '@/lib/auth/session';

export default async function ServiceRecoveryPage() {
  const actor = await requirePortalPageAccess(['OWNER', 'MANAGER'], '/admin/service-recovery');
  return <ServiceRecoveryBoard key={actor.memberId} memberId={actor.memberId} />;
}
