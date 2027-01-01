-- PENDING MIGRATION: customer_dietary_preferences.sql
-- DO NOT assign a numeric prefix inside supabase/migrations/ until issue #85 resolves
-- the existing migration version collisions. Once #85 lands, move this file into
-- supabase/migrations/<next_version>_customer_dietary_preferences.sql.

CREATE TABLE IF NOT EXISTS public.customer_dietary_preferences (
  customer_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  dietary_tags text[] NOT NULL DEFAULT '{}'
    CHECK (dietary_tags <@ ARRAY['VEG', 'NON_VEG', 'EGG', 'VEGAN']::text[]),
  filter_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.customer_dietary_preferences ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.customer_dietary_preferences FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customer_dietary_preferences TO authenticated;

CREATE POLICY "Customers may read their own dietary preferences"
  ON public.customer_dietary_preferences FOR SELECT TO authenticated
  USING (customer_id = auth.uid());

CREATE POLICY "Customers may save their own dietary preferences"
  ON public.customer_dietary_preferences FOR INSERT TO authenticated
  WITH CHECK (customer_id = auth.uid());

CREATE POLICY "Customers may update their own dietary preferences"
  ON public.customer_dietary_preferences FOR UPDATE TO authenticated
  USING (customer_id = auth.uid())
  WITH CHECK (customer_id = auth.uid());

CREATE POLICY "Customers may delete their own dietary preferences"
  ON public.customer_dietary_preferences FOR DELETE TO authenticated
  USING (customer_id = auth.uid());
