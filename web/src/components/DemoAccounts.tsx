import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

/**
 * Reviewer convenience: lists seeded customers and their coupons (dev-only endpoint).
 * Renders nothing if the endpoint is disabled.
 */
export function DemoAccounts({ onPick }: { onPick: (email: string, couponCode: string | null) => void }) {
  const customers = useQuery({ queryKey: ['demo-customers'], queryFn: api.demoCustomers, retry: false, staleTime: 5_000 });
  if (!customers.data) return null;
  return (
    <details className="demo">
      <summary>Demo accounts (seed data)</summary>
      <ul>
        {customers.data.map((c) => (
          <li key={c.email}>
            <button type="button" className="btn-link" onClick={() => onPick(c.email, null)}>
              {c.email}
            </button>{' '}
            <span className="muted small">
              {c.deliveryCountry} · {c.orderCurrency}
            </span>
            {c.coupons.length > 0 && (
              <div className="coupons">
                {c.coupons.map((k) => (
                  <button
                    key={k.code}
                    type="button"
                    className={`chip ${k.state !== 'available' ? 'chip-off' : ''}`}
                    title={`${k.discountPercentage}% off ${k.category ?? 'everything'} (${k.state})`}
                    onClick={() => onPick(c.email, k.code)}
                  >
                    {k.code} · {k.discountPercentage}% {k.category ?? 'all'} {k.state !== 'available' && `(${k.state})`}
                  </button>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
