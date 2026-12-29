import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Db, type Fixtures, one, rows, rpc, seed, setupSchema } from '../sql/setup';
import { assertDisposablePinTestDatabaseUrl, assertPinTestResetAllowed } from './pin-test-database-guard';

// Only an explicitly disposable PostgreSQL server. Never read DATABASE_URL.
const sourceUrl = process.env.PIN_TEST_DATABASE_URL;
const databaseName = `dineos_menu_images_${randomUUID().replaceAll('-', '')}`;
let admin: Client;
let saving: Client;
let cleaning: Client;
let fx: Fixtures;
let categoryId: string;

const asDb = (client: Client): Db => ({
  query: (sql, params) => client.query(sql, params),
  exec: (sql) => client.query(sql),
});

async function connect(uri: string) {
  const client = new Client({ connectionString: uri, connectionTimeoutMillis: 3000 });
  await client.connect();
  return client;
}

async function newImage() {
  const id = randomUUID();
  const folder = `${fx.restaurantId}/${id}`;
  await rows(asDb(cleaning), 'INSERT INTO menu_image_assets (id, restaurant_id, object_paths) VALUES ($1, $2, $3)', [
    id, fx.restaurantId, [`${folder}/detail.webp`],
  ]);
  return { id, url: `https://x/storage/v1/object/public/menu-images/${folder}/detail.webp` };
}
const saveDish = (url: string) =>
  rows(
    asDb(saving),
    'INSERT INTO menu_items (restaurant_id, category_id, name, price_paise, image_url) VALUES ($1, $2, $3, 1000, $4)',
    [fx.restaurantId, categoryId, randomUUID(), url]
  );
const claim = (id: string) => rpc(asDb(cleaning), 'rpc_claim_unused_menu_images', [fx.restaurantId, [id]]);

describe.skipIf(!sourceUrl)('menu image races on real PostgreSQL', () => {
  beforeAll(async () => {
    const target = assertDisposablePinTestDatabaseUrl(sourceUrl!);
    assertPinTestResetAllowed();
    admin = await connect(target.connectionString);
    await admin.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(target.connectionString);
    url.pathname = `/${databaseName}`;
    [saving, cleaning] = await Promise.all([connect(url.href), connect(url.href)]);
    await setupSchema(asDb(cleaning));
    await cleaning.query(
      readFileSync(path.resolve(__dirname, '../../supabase/migrations/00032_menu_image_lifecycle.sql'), 'utf8')
    );
    fx = await seed(asDb(cleaning));
    categoryId = (
      await one(asDb(cleaning), "INSERT INTO menu_categories (restaurant_id, name) VALUES ($1, 'Mains') RETURNING id", [fx.restaurantId])
    ).id;
  }, 60_000);

  afterAll(async () => {
    await Promise.all([saving, cleaning].filter(Boolean).map((c) => c.end()));
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`).catch(() => undefined);
      await admin.end();
    }
  });

  it('leaves an image alone while a dish is being saved with it', async () => {
    const image = await newImage();
    await saving.query('BEGIN');
    try {
      await saveDish(image.url);
      expect(await claim(image.id)).toEqual([]);
      await saving.query('COMMIT');
    } finally {
      await saving.query('ROLLBACK');
    }
    expect(await claim(image.id)).toEqual([]);
  });

  it('refuses a dish that picks an image while it is being removed', async () => {
    const image = await newImage();
    await cleaning.query('BEGIN');
    try {
      expect(await claim(image.id)).toMatchObject([{ id: image.id }]);
      const pending = expect(saveDish(image.url)).rejects.toThrow(/RESTRO_ERR:409/);
      await cleaning.query('COMMIT');
      await pending;
    } finally {
      await cleaning.query('ROLLBACK');
    }
  });
});
