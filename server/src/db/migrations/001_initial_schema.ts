import { sql, type Kysely } from 'kysely';

/**
 * Initial schema.
 *
 * - `customers`, `discount_coupons` and `products` mirror the existing data structures
 *   (owned by the existing customer/product modules). Coupons are normalised into their
 *   own table so they can be row-locked and reserved by an order.
 * - Orders snapshot everything that affects the price (unit prices, VAT rate, coupon) so an
 *   order never changes when products, prices or coupons change later.
 * - All money is stored as integer minor units.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE customers (
      id                      text PRIMARY KEY,
      name                    text NOT NULL,
      email                   text NOT NULL,
      delivery_country        text NOT NULL CHECK (delivery_country IN ('GB', 'IE')),
      order_currency          text NOT NULL CHECK (order_currency IN ('GBP', 'EUR')),
      completed_orders_count  integer NOT NULL DEFAULT 0 CHECK (completed_orders_count >= 0),
      abandoned_orders_count  integer NOT NULL DEFAULT 0 CHECK (abandoned_orders_count >= 0),
      created_at              timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX customers_email_lower_uq ON customers (lower(email));

    CREATE TABLE products (
      id                                text PRIMARY KEY,
      name                              text NOT NULL,
      short_description                 text NOT NULL,
      in_stock                          integer NOT NULL CHECK (in_stock >= 0),
      allow_selling_when_out_of_stock   boolean NOT NULL DEFAULT false,
      category                          text NULL CHECK (category IN ('furniture', 'electronics')),
      price_gbp_minor                   integer NULL CHECK (price_gbp_minor >= 0),
      price_eur_minor                   integer NULL CHECK (price_eur_minor >= 0),
      created_at                        timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE discount_coupons (
      id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      customer_id           text NOT NULL REFERENCES customers (id),
      code                  text NOT NULL,
      expired               boolean NOT NULL DEFAULT false,
      discount_percentage   numeric(5, 2) NOT NULL CHECK (discount_percentage > 0 AND discount_percentage <= 100),
      category              text NULL CHECK (category IN ('furniture', 'electronics')),
      -- Set while a pending order holds the coupon; cleared if that order expires.
      reserved_by_order_id  uuid NULL,
      -- Set once the order holding the coupon is paid. Coupons are single-use.
      redeemed_at           timestamptz NULL
    );
    CREATE UNIQUE INDEX discount_coupons_customer_code_uq ON discount_coupons (customer_id, upper(code));

    CREATE SEQUENCE order_reference_seq START 1001;

    CREATE TABLE orders (
      id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      reference                   text NOT NULL UNIQUE DEFAULT ('FEN-' || nextval('order_reference_seq')),
      customer_id                 text NOT NULL REFERENCES customers (id),
      customer_name               text NOT NULL,
      customer_email              text NOT NULL,
      delivery_country            text NOT NULL CHECK (delivery_country IN ('GB', 'IE')),
      currency                    text NOT NULL CHECK (currency IN ('GBP', 'EUR')),
      vat_rate_bps                integer NOT NULL CHECK (vat_rate_bps >= 0),
      coupon_id                   uuid NULL REFERENCES discount_coupons (id),
      coupon_code                 text NULL,
      coupon_discount_percentage  numeric(5, 2) NULL,
      coupon_category             text NULL,
      subtotal_minor              integer NOT NULL CHECK (subtotal_minor >= 0),
      discount_minor              integer NOT NULL CHECK (discount_minor >= 0),
      vat_minor                   integer NOT NULL CHECK (vat_minor >= 0),
      total_minor                 integer NOT NULL CHECK (total_minor >= 0),
      status                      text NOT NULL CHECK (status IN ('pending', 'confirmed', 'cancelled')),
      payment_status              text NOT NULL CHECK (payment_status IN ('pending', 'paid', 'expired', 'refund_pending', 'refunded')),
      idempotency_key             text NULL UNIQUE,
      idempotency_fingerprint     text NULL,
      expires_at                  timestamptz NOT NULL,
      paid_at                     timestamptz NULL,
      expired_at                  timestamptz NULL,
      refunded_at                 timestamptz NULL,
      created_at                  timestamptz NOT NULL DEFAULT now(),
      updated_at                  timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX orders_created_idx ON orders (created_at DESC, id DESC);
    CREATE INDEX orders_customer_created_idx ON orders (customer_id, created_at DESC);
    -- Small partial index used by the expiry sweeper.
    CREATE INDEX orders_pending_expiry_idx ON orders (expires_at) WHERE payment_status = 'pending';

    ALTER TABLE discount_coupons
      ADD CONSTRAINT discount_coupons_reserved_order_fk FOREIGN KEY (reserved_by_order_id) REFERENCES orders (id);

    CREATE TABLE order_items (
      id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id            uuid NOT NULL REFERENCES orders (id),
      product_id          text NOT NULL REFERENCES products (id),
      product_name        text NOT NULL,
      product_category    text NULL,
      unit_price_minor    integer NOT NULL CHECK (unit_price_minor >= 0),
      quantity            integer NOT NULL CHECK (quantity > 0),
      -- How many units were taken from stock (the rest is backordered). Released on expiry.
      reserved_quantity   integer NOT NULL CHECK (reserved_quantity >= 0 AND reserved_quantity <= quantity),
      subtotal_minor      integer NOT NULL,
      discount_minor      integer NOT NULL,
      vat_minor           integer NOT NULL,
      total_minor         integer NOT NULL,
      UNIQUE (order_id, product_id)
    );

    CREATE TABLE payment_attempts (
      id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id         uuid NOT NULL REFERENCES orders (id),
      idempotency_key  text NOT NULL,
      outcome          text NOT NULL CHECK (outcome IN ('succeeded', 'failed')),
      failure_reason   text NULL,
      amount_minor     integer NOT NULL,
      created_at       timestamptz NOT NULL DEFAULT now(),
      UNIQUE (order_id, idempotency_key)
    );

    CREATE TABLE refunds (
      id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id            uuid NOT NULL UNIQUE REFERENCES orders (id),
      amount_minor        integer NOT NULL,
      status              text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
      attempts            integer NOT NULL DEFAULT 0,
      last_error          text NULL,
      provider_reference  text NULL,
      created_at          timestamptz NOT NULL DEFAULT now(),
      completed_at        timestamptz NULL
    );

    -- Doubles as a transactional outbox for emails: the row is written in the same
    -- transaction as the business change, so a notification can never be lost.
    CREATE TABLE notifications (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id    uuid NOT NULL REFERENCES orders (id),
      type        text NOT NULL CHECK (type IN ('order_confirmation', 'refund_confirmation')),
      recipient   text NOT NULL,
      subject     text NOT NULL,
      body        text NOT NULL,
      status      text NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
      attempts    integer NOT NULL DEFAULT 0,
      last_error  text NULL,
      sent_at     timestamptz NULL,
      created_at  timestamptz NOT NULL DEFAULT now(),
      UNIQUE (order_id, type)
    );

    -- Append-only audit trail shown as the order timeline.
    CREATE TABLE order_events (
      id          bigserial PRIMARY KEY,
      order_id    uuid NOT NULL REFERENCES orders (id),
      type        text NOT NULL,
      message     text NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX order_events_order_idx ON order_events (order_id, id);
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE order_events, notifications, refunds, payment_attempts, order_items;
    ALTER TABLE discount_coupons DROP CONSTRAINT discount_coupons_reserved_order_fk;
    DROP TABLE orders;
    DROP SEQUENCE order_reference_seq;
    DROP TABLE discount_coupons, products, customers;
  `.execute(db);
}
