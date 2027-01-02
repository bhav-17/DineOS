import 'server-only';
import { z } from 'zod';
import { requireSupabaseDb, unwrapMaybe, unwrapVoid } from '@/lib/db';
import {
  DEFAULT_CUSTOMER_PREFERENCES,
  normalizeDietaryTags,
  type CustomerDietaryPreferences,
} from './logic';

export const dietaryPreferencesInputSchema = z.strictObject({
  dietaryTags: z.array(z.enum(['VEG', 'NON_VEG', 'EGG', 'VEGAN'])).max(4),
  filterEnabled: z.boolean().default(true),
});

interface PreferenceRow {
  dietary_tags: string[];
  filter_enabled: boolean;
}

export async function getCustomerDietaryPreferences(
  customerId: string
): Promise<CustomerDietaryPreferences> {
  const db = requireSupabaseDb();
  const row = unwrapMaybe(
    await db
      .from('customer_dietary_preferences')
      .select('dietary_tags, filter_enabled')
      .eq('customer_id', customerId)
      .maybeSingle<PreferenceRow>(),
    'getCustomerDietaryPreferences'
  );
  if (!row) {
    return { ...DEFAULT_CUSTOMER_PREFERENCES };
  }
  return {
    dietaryTags: normalizeDietaryTags(row.dietary_tags ?? []),
    filterEnabled: Boolean(row.filter_enabled),
  };
}

export async function saveCustomerDietaryPreferences(
  customerId: string,
  input: z.infer<typeof dietaryPreferencesInputSchema>
): Promise<CustomerDietaryPreferences> {
  const db = requireSupabaseDb();
  const normalizedTags = normalizeDietaryTags(input.dietaryTags);
  unwrapVoid(
    await db.from('customer_dietary_preferences').upsert(
      {
        customer_id: customerId,
        dietary_tags: normalizedTags,
        filter_enabled: input.filterEnabled,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'customer_id' }
    ),
    'saveCustomerDietaryPreferences'
  );
  return {
    dietaryTags: normalizedTags,
    filterEnabled: input.filterEnabled,
  };
}
