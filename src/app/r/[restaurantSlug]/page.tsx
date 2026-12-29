import Link from 'next/link';
import { MapPin, Phone, QrCode } from 'lucide-react';
import { getSupabaseDb, unwrapList, unwrapMaybe } from '@/lib/db';
import { AllergenDisclaimerBanner, AllergenSummary, DietaryTagBadges } from '@/components/shared/AllergenSummary';
import { mapCategory, mapMenuItem, mapRestaurant } from '@/lib/supabase/mappers';
import { formatINR } from '@/lib/utils';
import type { DbMenuCategoryRow, DbMenuItemRow, DbRestaurantRow } from '@/types/database';

export const dynamic = 'force-dynamic';

export default async function PublicRestaurantPage({
  params,
}: {
  params: Promise<{ restaurantSlug: string }>;
}) {
  const { restaurantSlug } = await params;
  const db = getSupabaseDb();

  if (!db) {
    return (
      <div className="min-h-screen bg-[#f7f4ee] flex items-center justify-center px-4">
        <div className="max-w-md rounded-xl border border-[#171717]/10 bg-white p-6 text-center space-y-2">
          <h1 className="text-base font-medium text-[#171717]">Database not configured</h1>
          <p className="text-xs text-[#525252]">
            Configure NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local to view live restaurant menus.
          </p>
        </div>
      </div>
    );
  }

  const restaurantRow = unwrapMaybe(
    await db
      .from('restaurants')
      .select('*')
      .eq('slug', restaurantSlug)
      .eq('is_active', true)
      .maybeSingle<DbRestaurantRow>(),
    'publicRestaurantBySlug'
  );

  if (!restaurantRow) {
    return (
      <div className="min-h-screen bg-[#f7f4ee] flex items-center justify-center px-4">
        <div className="max-w-md rounded-xl border border-[#171717]/10 bg-white p-6 text-center space-y-2">
          <h1 className="text-base font-medium text-[#171717]">Restaurant not found</h1>
          <Link href="/" className="text-xs font-medium text-[#c2410c] hover:underline">
            Return home
          </Link>
        </div>
      </div>
    );
  }

  const restaurant = mapRestaurant(restaurantRow);

  const [categoryRows, itemRows] = await Promise.all([
    unwrapList(
      await db
        .from('menu_categories')
        .select('*')
        .eq('restaurant_id', restaurant.id)
        .eq('is_active', true)
        .is('archived_at', null)
        .order('display_order', { ascending: true })
        .returns<DbMenuCategoryRow[]>(),
      'publicRestaurantCategories'
    ),
    unwrapList(
      await db
        .from('menu_items')
        .select('*')
        .eq('restaurant_id', restaurant.id)
        .eq('is_available', true)
        .eq('is_archived', false)
        .returns<DbMenuItemRow[]>(),
      'publicRestaurantMenuItems'
    ),
  ]);

  const categories = categoryRows.map(mapCategory);
  const items = itemRows.map(mapMenuItem);

  return (
    <div className="min-h-screen bg-[#f7f4ee] text-[#1f1b16]">
      <header className="border-b border-[#1f1b16]/10 bg-[#fdfbf7]">
        <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-medium text-[#1f1b16]">{restaurant.name}</h1>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-[#5e554a]">
              <MapPin className="h-3.5 w-3.5" strokeWidth={1.75} />
              {restaurant.address}
            </p>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[#5e554a]">
              <Phone className="h-3.5 w-3.5" strokeWidth={1.75} />
              {restaurant.phone}
            </p>
          </div>
          <div className="rounded-lg border border-[#c2410c]/20 bg-orange-50 px-3.5 py-2 text-xs text-[#9a3412] flex items-center gap-2">
            <QrCode className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            <span>Scan your table QR code to start ordering</span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6 space-y-6">
        <AllergenDisclaimerBanner />

        {categories.length === 0 || items.length === 0 ? (
          <div className="rounded-xl border border-[#1f1b16]/10 bg-white p-8 text-center text-sm text-[#5e554a]">
            Menu items will appear here once published by the restaurant.
          </div>
        ) : (
          categories.map((cat) => {
            const catItems = items.filter((i) => i.categoryId === cat.id);
            if (catItems.length === 0) return null;
            return (
              <section key={cat.id} className="space-y-3">
                <h2 className="text-base font-semibold text-[#1f1b16]">{cat.name}</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  {catItems.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-[#1f1b16]/10 bg-white p-4 space-y-2.5"
                    >
                      <div className="flex justify-between gap-4">
                        <div className="min-w-0 space-y-1">
                          <p className="text-sm font-medium text-[#1f1b16]">{item.name}</p>
                          {item.description && (
                            <p className="text-xs text-[#5e554a] line-clamp-2">{item.description}</p>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-sm font-medium tabular-nums text-[#1f1b16]">
                          {formatINR(item.pricePaise)}
                        </span>
                      </div>
                      <DietaryTagBadges tags={item.dietaryTags} />
                      <AllergenSummary declaration={item.allergenDeclaration} variant="compact" />
                    </div>
                  ))}
                </div>
              </section>
            );
          })
        )}
      </main>
    </div>
  );
}
