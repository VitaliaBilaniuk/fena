import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import type { Currency, Product } from '../api/types';
import { useCart } from '../cart/cart';
import { Badge, ErrorBanner, Spinner } from '../components/ui';
import { money } from '../lib/format';

const CURRENCY_KEY = 'fena.displayCurrency';

function readCurrency(): Currency {
  try {
    return localStorage.getItem(CURRENCY_KEY) === 'EUR' ? 'EUR' : 'GBP';
  } catch {
    return 'GBP';
  }
}

function stockBadge(p: Product) {
  if (p.inStock > 5) return <Badge tone="ok">In stock</Badge>;
  if (p.inStock > 0) return <Badge tone="warn">Only {p.inStock} left</Badge>;
  if (p.allowSellingWhenOutOfStock) return <Badge tone="info">Available on backorder</Badge>;
  return <Badge tone="muted">Out of stock</Badge>;
}

export function ShopPage() {
  const products = useQuery({ queryKey: ['products'], queryFn: api.products });
  const cart = useCart();
  const [currency, setCurrency] = useState<Currency>(readCurrency);

  const changeCurrency = (c: Currency) => {
    setCurrency(c);
    try {
      localStorage.setItem(CURRENCY_KEY, c);
    } catch {
      /* ignore */
    }
  };

  return (
    <section>
      <div className="page-head">
        <h1>Products</h1>
        <div className="segmented" role="group" aria-label="Display prices in">
          {(['GBP', 'EUR'] as const).map((c) => (
            <button key={c} type="button" aria-pressed={currency === c} onClick={() => changeCurrency(c)}>
              {c === 'GBP' ? '£ GBP' : '€ EUR'}
            </button>
          ))}
        </div>
      </div>
      <p className="muted small">
        Prices exclude VAT. Your order is charged in your account's currency, with VAT for your delivery country.
      </p>

      {products.isPending && <Spinner />}
      <ErrorBanner error={products.error} title="Couldn't load products." />

      <ul className="product-grid">
        {products.data?.map((p) => {
          const price = currency === 'GBP' ? p.priceList.gbpMinor : p.priceList.eurMinor;
          const inCart = cart.lines.find((l) => l.productId === p.id)?.quantity ?? 0;
          const purchasable = p.inStock > 0 || p.allowSellingWhenOutOfStock;
          return (
            <li key={p.id} className="card product">
              <div className="product-top">
                {p.category && <span className="category">{p.category}</span>}
                {stockBadge(p)}
              </div>
              <h2>{p.name}</h2>
              <p className="muted small">{p.shortDescription}</p>
              <div className="product-bottom">
                <span className="price">
                  {price === null ? <span className="muted small">Not sold in {currency}</span> : <>{money(price, currency)} <small>+ VAT</small></>}
                </span>
                <button type="button" className="btn" disabled={!purchasable} onClick={() => cart.add(p.id)}>
                  {inCart > 0 ? `Add another (${inCart})` : 'Add to cart'}
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {cart.count > 0 && (
        <div className="sticky-cta">
          <Link to="/checkout" className="btn btn-primary">
            Checkout ({cart.count} {cart.count === 1 ? 'item' : 'items'})
          </Link>
        </div>
      )}
    </section>
  );
}
