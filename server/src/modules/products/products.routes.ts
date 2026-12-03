import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Db } from '../../db/database.js';

/**
 * Read-only catalogue for the storefront. Product management belongs to the existing
 * products module (out of scope); the Orders module only reads it.
 */
export const productsRoutes = (db: Db): FastifyPluginAsyncZod =>
  async (app) => {
    app.get('/products', async () => {
      const rows = await db.selectFrom('products').selectAll().orderBy('name').execute();
      return {
        products: rows.map((p) => ({
          id: p.id,
          name: p.name,
          shortDescription: p.short_description,
          category: p.category,
          inStock: p.in_stock,
          allowSellingWhenOutOfStock: p.allow_selling_when_out_of_stock,
          priceList: { gbpMinor: p.price_gbp_minor, eurMinor: p.price_eur_minor },
        })),
      };
    });
  };

/** Dev-only helper so reviewers can discover seeded customers/coupons. Disabled in production. */
export const demoRoutes = (db: Db): FastifyPluginAsyncZod =>
  async (app) => {
    app.get('/demo/customers', async () => {
      const customers = await db.selectFrom('customers').selectAll().orderBy('id').execute();
      const coupons = await db.selectFrom('discount_coupons').selectAll().orderBy('code').execute();
      return {
        customers: customers.map((c) => ({
          name: c.name,
          email: c.email,
          deliveryCountry: c.delivery_country,
          orderCurrency: c.order_currency,
          completedOrdersCount: c.completed_orders_count,
          abandonedOrdersCount: c.abandoned_orders_count,
          coupons: coupons
            .filter((k) => k.customer_id === c.id)
            .map((k) => ({
              code: k.code,
              discountPercentage: Number(k.discount_percentage),
              category: k.category,
              state: k.expired ? 'expired' : k.redeemed_at ? 'used' : k.reserved_by_order_id ? 'reserved' : 'available',
            })),
        })),
      };
    });
  };
