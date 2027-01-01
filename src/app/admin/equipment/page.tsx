import { EquipmentWorkspace } from '@/components/admin/EquipmentWorkspace';
import { requirePortalPageAccess } from '@/lib/auth/session';

export default async function AdminEquipmentPage() {
  const actor = await requirePortalPageAccess(['OWNER', 'MANAGER'], '/admin/equipment');
  return <EquipmentWorkspace key={actor.memberId} memberId={actor.memberId} />;
}
