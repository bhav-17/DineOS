-- Keeps track of uploaded menu images, so replaced and abandoned files can be removed
-- without ever removing one that a dish still shows.
--
-- Rollout: additive. Apply before deploying the application code. Files that a dish uses
-- today are registered below and are cleaned up when they are replaced. Older files that
-- no dish uses are left alone, because this migration cannot tell who may link to them.

CREATE TABLE IF NOT EXISTS public.menu_image_assets (
  -- Also the folder (or, for older uploads, the file name) inside the restaurant's folder.
  id UUID PRIMARY KEY,
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  object_paths TEXT[] NOT NULL CHECK (cardinality(object_paths) > 0),
  uploaded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Set when the image is given up. From then on no dish can start using it.
  deleted_at TIMESTAMPTZ,
  -- Set once storage confirmed the removal. Until then it is tried again.
  purged_at TIMESTAMPTZ,
  CHECK (object_paths[1] LIKE restaurant_id::text || '/%')
);
CREATE INDEX IF NOT EXISTS idx_menu_image_assets_cleanup
  ON public.menu_image_assets (restaurant_id, created_at) WHERE purged_at IS NULL;

-- No policies on purpose: only the server routes use this table, with the service role.
ALTER TABLE public.menu_image_assets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.menu_image_assets FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.menu_image_assets TO service_role;

INSERT INTO public.menu_image_assets (id, restaurant_id, object_paths)
SELECT DISTINCT ON (found.parts[2]) found.parts[2]::uuid, found.restaurant_id,
  ARRAY[found.parts[1] || '/' || found.parts[2] || '.' || found.parts[3]]
FROM (
  SELECT restaurant_id,
    regexp_match(image_url, '/menu-images/([0-9a-f-]{36})/([0-9a-f-]{36})\.(jpg|png|webp)$') AS parts
  FROM public.menu_items
) found
-- A dish that shows another restaurant's file must not decide what happens to it.
WHERE found.parts[1] = found.restaurant_id::text
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.internal_menu_image_in_use(p_restaurant_id UUID, p_image_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  -- Archived dishes count: their picture stays with them.
  SELECT EXISTS (
    SELECT 1 FROM public.menu_items
    WHERE restaurant_id = p_restaurant_id
      AND position('/menu-images/' || p_restaurant_id || '/' || p_image_id IN image_url) > 0
  ) OR EXISTS (
    SELECT 1 FROM public.restaurants
    WHERE id = p_restaurant_id
      AND position('/menu-images/' || p_restaurant_id || '/' || p_image_id IN cover_image_url) > 0
  );
$$;

-- Every way of saving a dish passes here, including the CSV import.
CREATE OR REPLACE FUNCTION public.internal_check_menu_item_image()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_image_id UUID := (regexp_match(NEW.image_url,
    '/menu-images/[0-9a-f-]{36}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[./]'))[1]::uuid;
  v_asset public.menu_image_assets%ROWTYPE;
BEGIN
  IF v_image_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.image_url IS NOT DISTINCT FROM OLD.image_url) THEN
    RETURN NEW;
  END IF;
  -- Holds off rpc_claim_unused_menu_images until this dish is saved.
  SELECT * INTO v_asset FROM public.menu_image_assets WHERE id = v_image_id FOR SHARE;
  IF FOUND AND v_asset.restaurant_id <> NEW.restaurant_id THEN
    RAISE EXCEPTION 'RESTRO_ERR:400:This image belongs to another restaurant. Upload your own copy.' USING ERRCODE = 'P0001';
  END IF;
  IF v_asset.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'RESTRO_ERR:409:This image was already removed. Upload it again.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_menu_items_check_image ON public.menu_items;
CREATE TRIGGER trg_menu_items_check_image
  BEFORE INSERT OR UPDATE OF image_url ON public.menu_items
  FOR EACH ROW EXECUTE FUNCTION public.internal_check_menu_item_image();

-- Gives up images that nothing shows and returns the files to remove. With p_image_ids only
-- those are considered; without, uploads that no dish used within a day. Images whose files
-- could not be removed earlier are returned again.
CREATE OR REPLACE FUNCTION public.rpc_claim_unused_menu_images(
  p_restaurant_id UUID,
  p_image_ids UUID[] DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ids UUID[];
  v_claimed JSONB;
BEGIN
  SELECT array_agg(locked.id) INTO v_ids FROM (
    SELECT id FROM public.menu_image_assets
    WHERE restaurant_id = p_restaurant_id AND purged_at IS NULL
      AND CASE
        WHEN deleted_at IS NOT NULL THEN deleted_at < NOW() - INTERVAL '10 minutes'
        WHEN p_image_ids IS NOT NULL THEN id = ANY (p_image_ids)
        ELSE created_at < NOW() - INTERVAL '1 day'
          AND NOT public.internal_menu_image_in_use(p_restaurant_id, id)
      END
    ORDER BY created_at
    LIMIT 50
    -- A locked image is being saved on a dish right now.
    FOR UPDATE SKIP LOCKED
  ) locked;

  -- A separate statement, so it also sees dishes saved just before the lock was taken.
  WITH claimed AS (
    UPDATE public.menu_image_assets SET deleted_at = NOW()
    WHERE id = ANY (v_ids)
      AND (deleted_at IS NOT NULL OR NOT public.internal_menu_image_in_use(p_restaurant_id, id))
    RETURNING id, object_paths
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'paths', object_paths)), '[]'::jsonb)
  INTO v_claimed FROM claimed;
  RETURN v_claimed;
END;
$$;

REVOKE ALL ON FUNCTION public.internal_menu_image_in_use(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.internal_menu_image_in_use(UUID, UUID) TO service_role;
REVOKE ALL ON FUNCTION public.internal_check_menu_item_image() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_claim_unused_menu_images(UUID, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_claim_unused_menu_images(UUID, UUID[]) TO service_role;

-- A second line of defence behind the route's own checks.
UPDATE storage.buckets
SET file_size_limit = 5242880, allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']
WHERE id = 'menu-images';

-- Uploads must go through the server route, which checks the file and picks the folder.
-- Restrictive, so a wider policy added later cannot open this bucket to browsers. Public
-- image links keep working, because a public bucket serves them without a policy.
DROP POLICY IF EXISTS "menu images are managed by the server" ON storage.objects;
CREATE POLICY "menu images are managed by the server" ON storage.objects
  AS RESTRICTIVE FOR ALL TO anon, authenticated
  USING (bucket_id <> 'menu-images')
  WITH CHECK (bucket_id <> 'menu-images');
