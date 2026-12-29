-- Structured dietary tags and allergen declarations for menu items.
-- Backward compatibility:
--   - dietary_tags defaults to '[]'::jsonb (no extra tags declared).
--   - allergen_declaration defaults to NULL (undeclared / unknown — NEVER
--     treated as allergen-free).
-- Historical order_items snapshots are untouched.

ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS dietary_tags jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS allergen_declaration jsonb DEFAULT NULL;

COMMENT ON COLUMN public.menu_items.dietary_tags IS
  'Restaurant-declared supplementary dietary tags (JSON array of supported codes). Empty array means no additional tags declared.';

COMMENT ON COLUMN public.menu_items.allergen_declaration IS
  'Restaurant-declared allergen info: {contains: code[], mayContain: code[], reviewed: boolean, notes?: string|null}. NULL means undeclared — do not infer allergen-free.';

CREATE OR REPLACE FUNCTION public.menu_dietary_tags_is_valid(p_tags jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  allowed CONSTANT text[] := ARRAY[
    'GLUTEN_FREE', 'DAIRY_FREE', 'NUT_FREE', 'SOY_FREE',
    'HALAL', 'KOSHER', 'JAIN', 'KETO', 'LOW_SPICE', 'SPICY'
  ];
  elem jsonb;
  seen text[] := ARRAY[]::text[];
  code text;
BEGIN
  IF p_tags IS NULL OR jsonb_typeof(p_tags) <> 'array' THEN
    RETURN false;
  END IF;
  IF jsonb_array_length(p_tags) > array_length(allowed, 1) THEN
    RETURN false;
  END IF;
  FOR elem IN SELECT value FROM jsonb_array_elements(p_tags) LOOP
    IF jsonb_typeof(elem) <> 'string' THEN
      RETURN false;
    END IF;
    code := elem #>> '{}';
    IF NOT (code = ANY(allowed)) OR code = ANY(seen) THEN
      RETURN false;
    END IF;
    seen := array_append(seen, code);
  END LOOP;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.menu_allergen_declaration_is_valid(p_decl jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  allowed_codes CONSTANT text[] := ARRAY[
    'GLUTEN', 'DAIRY', 'EGGS', 'PEANUTS', 'TREE_NUTS', 'SOY',
    'FISH', 'SHELLFISH', 'SESAME', 'MUSTARD', 'CELERY',
    'SULPHITES', 'LUPIN', 'MOLLUSCS'
  ];
  k text;
  elem jsonb;
  code text;
  contains_arr text[] := ARRAY[]::text[];
  may_contain_arr text[] := ARRAY[]::text[];
  reviewed_val boolean;
BEGIN
  IF p_decl IS NULL OR p_decl = 'null'::jsonb THEN
    RETURN true;
  END IF;
  IF jsonb_typeof(p_decl) <> 'object' THEN
    RETURN false;
  END IF;
  FOR k IN SELECT jsonb_object_keys(p_decl) LOOP
    IF NOT (k = ANY(ARRAY['contains', 'mayContain', 'reviewed', 'notes'])) THEN
      RETURN false;
    END IF;
  END LOOP;
  IF NOT (p_decl ? 'contains' AND p_decl ? 'mayContain' AND p_decl ? 'reviewed') THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(p_decl->'contains') <> 'array'
     OR jsonb_typeof(p_decl->'mayContain') <> 'array'
     OR jsonb_typeof(p_decl->'reviewed') <> 'boolean' THEN
    RETURN false;
  END IF;

  IF p_decl ? 'notes' AND jsonb_typeof(p_decl->'notes') NOT IN ('string', 'null') THEN
    RETURN false;
  END IF;
  IF p_decl ? 'notes' AND jsonb_typeof(p_decl->'notes') = 'string'
     AND char_length(btrim(p_decl->>'notes')) > 300 THEN
    RETURN false;
  END IF;

  FOR elem IN SELECT value FROM jsonb_array_elements(p_decl->'contains') LOOP
    IF jsonb_typeof(elem) <> 'string' THEN
      RETURN false;
    END IF;
    code := elem #>> '{}';
    IF NOT (code = ANY(allowed_codes)) OR code = ANY(contains_arr) THEN
      RETURN false;
    END IF;
    contains_arr := array_append(contains_arr, code);
  END LOOP;

  FOR elem IN SELECT value FROM jsonb_array_elements(p_decl->'mayContain') LOOP
    IF jsonb_typeof(elem) <> 'string' THEN
      RETURN false;
    END IF;
    code := elem #>> '{}';
    IF NOT (code = ANY(allowed_codes))
       OR code = ANY(may_contain_arr)
       OR code = ANY(contains_arr) THEN
      RETURN false;
    END IF;
    may_contain_arr := array_append(may_contain_arr, code);
  END LOOP;

  reviewed_val := (p_decl->>'reviewed')::boolean;
  IF array_length(contains_arr, 1) IS NULL
     AND array_length(may_contain_arr, 1) IS NULL
     AND NOT reviewed_val THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.menu_dietary_allergen_consistent(
  p_tags jsonb,
  p_decl jsonb
) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  tags_arr text[];
  contains_arr text[] := ARRAY[]::text[];
  may_contain_arr text[] := ARRAY[]::text[];
  declared_arr text[];
BEGIN
  IF p_decl IS NULL OR p_decl = 'null'::jsonb OR p_tags IS NULL THEN
    RETURN true;
  END IF;
  IF jsonb_typeof(p_tags) <> 'array' OR jsonb_typeof(p_decl) <> 'object' THEN
    RETURN true;
  END IF;

  SELECT coalesce(array_agg(value #>> '{}'), ARRAY[]::text[])
    INTO tags_arr
    FROM jsonb_array_elements(p_tags);

  IF p_decl ? 'contains' AND jsonb_typeof(p_decl->'contains') = 'array' THEN
    SELECT coalesce(array_agg(value #>> '{}'), ARRAY[]::text[])
      INTO contains_arr
      FROM jsonb_array_elements(p_decl->'contains');
  END IF;

  IF p_decl ? 'mayContain' AND jsonb_typeof(p_decl->'mayContain') = 'array' THEN
    SELECT coalesce(array_agg(value #>> '{}'), ARRAY[]::text[])
      INTO may_contain_arr
      FROM jsonb_array_elements(p_decl->'mayContain');
  END IF;

  declared_arr := contains_arr || may_contain_arr;

  IF 'GLUTEN_FREE' = ANY(tags_arr) AND 'GLUTEN' = ANY(declared_arr) THEN
    RETURN false;
  END IF;
  IF 'DAIRY_FREE' = ANY(tags_arr) AND 'DAIRY' = ANY(declared_arr) THEN
    RETURN false;
  END IF;
  IF 'NUT_FREE' = ANY(tags_arr)
     AND ('PEANUTS' = ANY(declared_arr) OR 'TREE_NUTS' = ANY(declared_arr)) THEN
    RETURN false;
  END IF;
  IF 'SOY_FREE' = ANY(tags_arr) AND 'SOY' = ANY(declared_arr) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

ALTER TABLE public.menu_items
  DROP CONSTRAINT IF EXISTS menu_items_dietary_tags_valid;
ALTER TABLE public.menu_items
  ADD CONSTRAINT menu_items_dietary_tags_valid
  CHECK (public.menu_dietary_tags_is_valid(dietary_tags));

ALTER TABLE public.menu_items
  DROP CONSTRAINT IF EXISTS menu_items_allergen_declaration_valid;
ALTER TABLE public.menu_items
  ADD CONSTRAINT menu_items_allergen_declaration_valid
  CHECK (public.menu_allergen_declaration_is_valid(allergen_declaration));

ALTER TABLE public.menu_items
  DROP CONSTRAINT IF EXISTS menu_items_dietary_allergen_consistent;
ALTER TABLE public.menu_items
  ADD CONSTRAINT menu_items_dietary_allergen_consistent
  CHECK (public.menu_dietary_allergen_consistent(dietary_tags, allergen_declaration));
