import { pathToFileURL } from 'node:url';
import { sql } from 'kysely';
import { loadConfig } from '../config.js';
import { createDb, type Db } from './database.js';
import { SEED_CUSTOMERS, SEED_PRODUCTS } from './seed-data.js';

/**
 * Loads the initial customers/products. Re-runnable: upserts by id.
 * `--reset` also wipes all orders and restores seed stock/coupons (handy between demo runs).
 */
export async function seed(db: Db, { reset }: { reset: boolean }): Promise<void> {
  await db.transaction().execute(async (tx) => {
    if (reset) {
      await sql`TRUNCATE order_events, notifications, refunds, payment_attempts, order_items RESTART IDENTITY`.execute(tx);
      await sql`UPDATE discount_coupons SET reserved_by_order_id = NULL, redeemed_at = NULL`.execute(tx);
      await sql`DELETE FROM orders`.execute(tx);
      await sql`DELETE FROM discount_coupons`.execute(tx);
      await sql`ALTER SEQUENCE order_reference_seq RESTART WITH 1001`.execute(tx);
      // Leftover queued jobs for deleted orders are harmless: every handler no-ops when its row is gone.
    }

    for (const c of SEED_CUSTOMERS) {
      await tx
        .insertInto('customers')
        .values({
          id: c.id,
          name: c.name,
          email: c.email,
          delivery_country: c.deliveryCountry,
          order_currency: c.orderCurrency,
          completed_orders_count: c.completedOrdersCount,
          abandoned_orders_count: c.abandonedOrdersCount,
        })
        .onConflict((oc) =>
          oc.column('id').doUpdateSet({
            name: c.name,
            email: c.email,
            delivery_country: c.deliveryCountry,
            order_currency: c.orderCurrency,
            ...(reset ? { completed_orders_count: c.completedOrdersCount, abandoned_orders_count: c.abandonedOrdersCount } : {}),
          }),
        )
        .execute();
      for (const k of c.discountCoupons) {
        await sql`
          INSERT INTO discount_coupons (customer_id, code, expired, discount_percentage, category)
          VALUES (${c.id}, ${k.code}, ${k.expired}, ${k.discountPercentage}, ${k.category})
          ON CONFLICT (customer_id, upper(code)) DO UPDATE
            SET expired = EXCLUDED.expired, discount_percentage = EXCLUDED.discount_percentage, category = EXCLUDED.category
        `.execute(tx);
      }
    }

    for (const p of SEED_PRODUCTS) {
      const values = {
        name: p.name,
        short_description: p.shortDescription,
        allow_selling_when_out_of_stock: p.allowSellingWhenOutOfStock,
        category: p.category,
        price_gbp_minor: p.priceList.gbpMinor ?? null,
        price_eur_minor: p.priceList.eurMinor ?? null,
      };
      await tx
        .insertInto('products')
        .values({ id: p.id, in_stock: p.inStock, ...values })
        // Don't clobber live stock on a plain re-seed; --reset restores it.
        .onConflict((oc) => oc.column('id').doUpdateSet(reset ? { ...values, in_stock: p.inStock } : values))
        .execute();
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const config = loadConfig();
  const db = createDb(config.DATABASE_URL);
  const reset = process.argv.includes('--reset');
  try {
    await seed(db, { reset });
    console.log(`seeded ${SEED_CUSTOMERS.length} customers and ${SEED_PRODUCTS.length} products${reset ? ' (reset)' : ''}`);
  } finally {
    await db.destroy();
  }
}
