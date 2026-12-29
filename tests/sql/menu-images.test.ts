import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Fixtures, type Json, one, rows, rpc, seed, setupSchema } from './setup';

const mocks = vi.hoisted(() => ({ db: vi.fn() }));
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  requireSupabaseDb: mocks.db,
  getSupabaseDb: mocks.db,
}));

import type { ActiveMembershipContext } from '@/lib/auth/session';
import { menuCardImageUrl, menuImageId } from '@/lib/menu-images';
import { createMenuItem, updateMenuItem } from '@/services/menu';
import { processMenuImage, removeUnusedMenuImages, uploadMenuImage } from '@/services/menu/images';

const db = new PGlite({ extensions: { pgcrypto } });
const migration = (file: string) =>
  readFileSync(path.resolve(__dirname, '../../supabase/migrations', file), 'utf8');
const HOST = 'https://project.supabase.co/storage/v1/object/public/menu-images/';
/** What the bucket holds, and the storage failures a test asks for. */
const stored = new Map<string, Buffer>();
let failUpload: (path: string) => boolean = () => false;
let failRemove = false;
let fx: Fixtures;
let actor: ActiveMembershipContext;
let categoryId: string;

/** The parts of the Supabase client used here: real tables and functions, storage in memory. */
function supabaseShim() {
  const settle = async (run: () => Promise<Json>) => {
    try {
      return { data: await run(), error: null };
    } catch (error) {
      return { data: null, error };
    }
  };
  return {
    from: (table: string) => ({
      select: (columns: string) => {
        const where: string[] = [];
        const params: unknown[] = [];
        const query = {
          eq: (c: string, v: unknown) => (where.push(`${c} = $${params.push(v)}`), query),
          maybeSingle: () =>
            settle(async () => (await one(db, `SELECT ${columns} FROM ${table} WHERE ${where.join(' AND ')}`, params)) ?? null),
        };
        return query;
      },
      insert: (row: Record<string, unknown>) =>
        settle(() =>
          rows(
            db,
            `INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`)})`,
            Object.values(row)
          )
        ),
      update: (row: { purged_at: string }) => ({
        in: (_column: string, ids: string[]) =>
          settle(() => rows(db, `UPDATE ${table} SET purged_at = $1 WHERE id = ANY($2)`, [row.purged_at, ids])),
      }),
    }),
    rpc: (fn: string, params: Record<string, unknown>) =>
      settle(async () => {
        const args = Object.keys(params).map((name, i) => `${name} => $${i + 1}`).join(', ');
        const values = Object.entries(params).map(([name, v]) => (name === 'p_customizations' ? JSON.stringify(v) : v));
        return (await one(db, `SELECT public.${fn}(${args}) AS result`, values)).result;
      }),
    storage: {
      from: () => ({
        upload: async (objectPath: string, body: Buffer) => {
          if (failUpload(objectPath)) return { data: null, error: new Error('storage is down') };
          stored.set(objectPath, body);
          return { data: {}, error: null };
        },
        remove: async (paths: string[]) => {
          if (failRemove) return { data: null, error: new Error('storage is down') };
          for (const objectPath of paths) stored.delete(objectPath);
          return { data: [], error: null };
        },
        getPublicUrl: (objectPath: string) => ({ data: { publicUrl: HOST + objectPath } }),
      }),
    },
  };
}

const picture = (width = 2000, height = 1000) =>
  sharp({ create: { width, height, channels: 3, background: '#c2410c' } });
const upload = async () => uploadMenuImage(actor, await picture(400, 300).png().toBuffer());
const filesOf = (id: string) => [...stored.keys()].filter((p) => p.includes(id));
const dish = (imageUrl: string) =>
  createMenuItem(actor, { categoryId, name: `Dish ${randomUUID()}`, pricePaise: 1000, imageUrl });
const age = (id: string, column: 'created_at' | 'deleted_at' = 'created_at') =>
  rows(db, `UPDATE menu_image_assets SET ${column} = NOW() - INTERVAL '2 days' WHERE id = $1`, [id]);

beforeAll(async () => {
  await setupSchema(db);
  for (const file of ['00005_customer_localization.sql', '00017_scheduled_menu_availability.sql', '00032_menu_image_lifecycle.sql']) {
    await db.exec(migration(file));
  }
}, 60_000);
afterAll(() => db.close());

beforeEach(async () => {
  stored.clear();
  failUpload = () => false;
  failRemove = false;
  mocks.db.mockReturnValue(supabaseShim());
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  fx = await seed(db);
  actor = { restaurantId: fx.restaurantId, userId: fx.userId, memberId: fx.memberId, role: 'OWNER' } as ActiveMembershipContext;
  categoryId = (
    await one(db, 'INSERT INTO menu_categories (restaurant_id, name) VALUES ($1, $2) RETURNING id', [fx.restaurantId, randomUUID()])
  ).id;
});

describe('checking a file', () => {
  it('makes two WebP sizes, turns the picture upright and drops its metadata', async () => {
    const photo = await picture().withExif({ IFD0: { Copyright: 'secret place' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const variants = await processMenuImage(photo);
    const sizes = await Promise.all(variants.map(({ body }) => sharp(body).metadata()));
    expect(variants.map((v) => v.file)).toEqual(['detail.webp', 'card.webp']);
    expect(sizes.map((s) => [s.format, s.width, s.height, s.exif])).toEqual([
      ['webp', 800, 1600, undefined],
      ['webp', 400, 800, undefined],
    ]);
  });

  it('does not enlarge a small picture', async () => {
    const [detail] = await processMenuImage(await picture(300, 200).webp().toBuffer());
    expect(await sharp(detail.body).metadata()).toMatchObject({ width: 300, height: 200 });
  });

  it('rejects other formats, damaged files and unsuitable sizes', async () => {
    const png = await picture(400, 400).png().toBuffer();
    const noise = await sharp(Buffer.from(Array.from({ length: 400 * 400 * 3 }, (_, i) => (i * 7919) % 256)), {
      raw: { width: 400, height: 400, channels: 3 },
    }).jpeg().toBuffer();
    // A tiny file whose header promises 60000 x 60000 pixels.
    const bomb = Buffer.from(png);
    bomb.writeUInt32BE(60_000, 16);
    bomb.writeUInt32BE(60_000, 20);
    for (const [file, message] of [
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"/>'), /Only JPEG/],
      [await picture(400, 400).gif().toBuffer(), /Only JPEG/],
      [Buffer.alloc(0), /Only JPEG/],
      [Buffer.concat([png.subarray(0, 8), Buffer.from('not a picture')]), /damaged/],
      [noise.subarray(0, noise.length / 2), /damaged/],
      [bomb, /damaged|too large/],
      [await picture(100, 400).png().toBuffer(), /too small/],
      [await picture(8001, 200).png().toBuffer(), /too large/],
      [Buffer.alloc(5 * 1024 * 1024 + 1), /5 MB/],
    ] as const) {
      await expect(processMenuImage(file)).rejects.toThrow(message);
    }
  });
});

describe('uploading', () => {
  it("stores both sizes in the restaurant's folder", async () => {
    const image = await upload();
    const folder = `${fx.restaurantId}/${image.id}`;
    expect([...stored.keys()].sort()).toEqual([`${folder}/card.webp`, `${folder}/detail.webp`]);
    expect(image.url).toBe(`${HOST}${folder}/detail.webp`);
    expect(menuCardImageUrl(image.url)).toBe(image.cardUrl);
    expect(menuImageId(image.url)).toBe(image.id);
  });

  it('removes the other size when one cannot be stored', async () => {
    failUpload = (objectPath) => objectPath.endsWith('card.webp');
    await expect(upload()).rejects.toMatchObject({ statusCode: 502 });
    expect(stored.size).toBe(0);
  });

  it('cleans up uploads that no dish used within a day, but nothing newer or in use', async () => {
    const [abandoned, recent, used] = [await upload(), await upload(), await upload()];
    await dish(used.url);
    await age(abandoned.id);
    await age(used.id);
    await upload();
    expect(filesOf(abandoned.id)).toEqual([]);
    expect(filesOf(recent.id)).toHaveLength(2);
    expect(filesOf(used.id)).toHaveLength(2);
  });
});

describe('replacing and removing', () => {
  it('removes the old picture after the dish is saved', async () => {
    const [first, second] = [await upload(), await upload()];
    const { id } = await dish(first.url);
    await updateMenuItem(actor, id, { name: 'Same picture' });
    expect(filesOf(first.id)).toHaveLength(2);
    await updateMenuItem(actor, id, { imageUrl: second.url });
    expect(filesOf(first.id)).toEqual([]);
    await updateMenuItem(actor, id, { imageUrl: '' });
    expect(filesOf(second.id)).toEqual([]);
  });

  it('keeps the old picture when saving fails', async () => {
    const [first, second] = [await upload(), await upload()];
    const { id } = await dish(first.url);
    await expect(updateMenuItem(actor, id, { imageUrl: second.url, categoryId: randomUUID() })).rejects.toThrow();
    expect(filesOf(first.id)).toHaveLength(2);
    expect(filesOf(second.id)).toHaveLength(2);
  });

  it('keeps a picture that another dish, an archived dish or the cover still shows', async () => {
    const [shared, archived, cover] = [await upload(), await upload(), await upload()];
    const { id } = await dish(shared.url);
    await dish(shared.url);
    const old = await dish(archived.url);
    await rows(db, 'UPDATE menu_items SET is_archived = true WHERE id = $1', [old.id]);
    await rows(db, 'UPDATE restaurants SET cover_image_url = $1 WHERE id = $2', [cover.url, fx.restaurantId]);
    await updateMenuItem(actor, id, { imageUrl: '' });
    await removeUnusedMenuImages(fx.restaurantId, [archived.id, cover.id]);
    expect(stored.size).toBe(6);
  });

  it('gives back only what was not saved when a form closes', async () => {
    const [saved, dropped] = [await upload(), await upload()];
    await dish(saved.url);
    await removeUnusedMenuImages(fx.restaurantId, [saved.id, dropped.id]);
    expect(filesOf(saved.id)).toHaveLength(2);
    expect(filesOf(dropped.id)).toEqual([]);
  });

  it('still saves the dish when storage is down, and removes the files later', async () => {
    const image = await upload();
    const { id } = await dish(image.url);
    failRemove = true;
    expect((await updateMenuItem(actor, id, { imageUrl: '' })).imageUrl).toBeNull();
    expect(filesOf(image.id)).toHaveLength(2);
    failRemove = false;
    await age(image.id, 'deleted_at');
    await upload();
    expect(filesOf(image.id)).toEqual([]);
  });

  it('refuses a picture that was already removed, so no dish points to a missing file', async () => {
    const image = await upload();
    await removeUnusedMenuImages(fx.restaurantId, [image.id]);
    await expect(dish(image.url)).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('tenant isolation', () => {
  it("neither removes nor reuses another restaurant's picture", async () => {
    const image = await upload();
    const other = await seed(db);
    await removeUnusedMenuImages(other.restaurantId, [image.id]);
    expect(filesOf(image.id)).toHaveLength(2);

    const { id: theirCategory } = await one(
      db, "INSERT INTO menu_categories (restaurant_id, name) VALUES ($1, 'Mains') RETURNING id", [other.restaurantId]
    );
    const outsider = { ...actor, restaurantId: other.restaurantId, userId: other.userId, memberId: other.memberId };
    await expect(
      createMenuItem(outsider, { categoryId: theirCategory, name: 'Copy', pricePaise: 1000, imageUrl: image.url })
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('keeps external links and unknown files working', async () => {
    expect((await dish('https://example.com/naan.jpg')).imageUrl).toBe('https://example.com/naan.jpg');
    const url = `${HOST}${fx.restaurantId}/${randomUUID()}.jpg`;
    expect((await dish(url)).imageUrl).toBe(url);
  });

  it('closes the bucket to browser roles, even next to a policy that allows everything', async () => {
    await db.exec(`
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA storage TO anon, authenticated;
      GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated;
      CREATE POLICY "too wide" ON storage.objects FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
      INSERT INTO storage.objects (id, bucket_id, name) VALUES (gen_random_uuid(), 'menu-images', 'a/b.webp');
    `);
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`SET ROLE ${role}`);
      try {
        expect(await rows(db, "SELECT * FROM storage.objects WHERE bucket_id = 'menu-images'")).toEqual([]);
        await expect(
          rows(db, "INSERT INTO storage.objects (id, bucket_id, name) VALUES (gen_random_uuid(), 'menu-images', 'x')")
        ).rejects.toThrow(/row-level security/);
        await rows(db, "INSERT INTO storage.objects (id, bucket_id, name) VALUES (gen_random_uuid(), 'other', 'x')");
        await expect(rows(db, 'SELECT * FROM menu_image_assets')).rejects.toThrow(/permission denied/);
        await expect(rpc(db, 'rpc_claim_unused_menu_images', [fx.restaurantId, null])).rejects.toThrow(/permission denied/);
      } finally {
        await db.exec('RESET ROLE');
      }
    }
    expect(await one(db, "SELECT file_size_limit::int AS size FROM storage.buckets WHERE id = 'menu-images'")).toEqual({ size: 5242880 });
  });
});

it('takes over the files dishes already use and can be applied twice', async () => {
  const [mine, theirs] = [randomUUID(), randomUUID()];
  const insert = (name: string, url: string) =>
    rows(db, 'INSERT INTO menu_items (restaurant_id, category_id, name, price_paise, image_url) VALUES ($1, $2, $3, 1000, $4)', [
      fx.restaurantId, categoryId, name, url,
    ]);
  await insert('Old upload', `${HOST}${fx.restaurantId}/${mine}.jpg`);
  await insert('Same upload', `${HOST}${fx.restaurantId}/${mine}.jpg`);
  await insert('Borrowed', `${HOST}${fx.otherRestaurantId}/${theirs}.jpg`);
  await db.exec(migration('00032_menu_image_lifecycle.sql'));
  expect(await rows(db, 'SELECT object_paths FROM menu_image_assets WHERE id = ANY($1)', [[mine, theirs]])).toEqual([
    { object_paths: [`${fx.restaurantId}/${mine}.jpg`] },
  ]);
});
