import { requirePortalPageAccess } from '@/lib/auth/session';
import { StocktakeWorkspace } from '@/components/admin/StocktakeWorkspace';

export const dynamic = 'force-dynamic';

export default async function StocktakesPage() {
  await requirePortalPageAccess(['OWNER', 'MANAGER'], '/admin/inventory/stocktakes');
  return <StocktakeWorkspace />;
}
