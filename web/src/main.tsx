import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, NavLink, Route, Routes } from 'react-router-dom';
import { ApiError } from './api/client';
import { CartProvider, useCart } from './cart/cart';
import { CheckoutPage } from './pages/CheckoutPage';
import { OrderPage } from './pages/OrderPage';
import { OrdersPage } from './pages/OrdersPage';
import { ShopPage } from './pages/ShopPage';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Don't retry business errors (4xx); do retry network/5xx blips.
      retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      refetchOnWindowFocus: true,
    },
  },
});

function Header() {
  const cart = useCart();
  return (
    <header className="site-header">
      <div className="container header-inner">
        <NavLink to="/" className="brand">
          Fena Shop
        </NavLink>
        <nav>
          <NavLink to="/" end>
            Shop
          </NavLink>
          <NavLink to="/checkout">Cart{cart.count > 0 && <span className="count">{cart.count}</span>}</NavLink>
          <NavLink to="/orders">Orders</NavLink>
        </nav>
      </div>
    </header>
  );
}

export function App() {
  return (
    <>
      <Header />
      <main className="container">
        <Routes>
          <Route path="/" element={<ShopPage />} />
          <Route path="/checkout" element={<CheckoutPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/orders/:orderId" element={<OrderPage />} />
          <Route path="*" element={<p>Page not found.</p>} />
        </Routes>
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <CartProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </CartProvider>
    </QueryClientProvider>
  </StrictMode>,
);
