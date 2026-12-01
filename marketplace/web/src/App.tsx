import { useEffect } from 'react';
import { Link, NavLink, Route, Routes } from 'react-router-dom';
import { setToken } from './lib/api';
import { LANGS, setLang, useLang, useT } from './lib/i18n';
import { setCustomer, useStore } from './lib/store';
import { AccountPage, OrderPage, OrdersPage } from './pages/Account';
import { CartPage, CheckoutPage } from './pages/Cart';
import { AreaPage, ShopPage } from './pages/Shop';

export function App() {
  const t = useT();
  const lang = useLang();
  const { zone, cart, customer } = useStore();

  // the shop no longer accepts this sign-in (it expired): forget who was signed in
  useEffect(() => {
    const out = () => {
      setToken(null);
      setCustomer(null);
    };
    window.addEventListener('shop-signed-out', out);
    return () => window.removeEventListener('shop-signed-out', out);
  }, []);
  useEffect(() => {
    document.title = t('Online shop');
  }, [t, lang]);

  const other = LANGS.find((l) => l.code !== lang)!;
  return (
    <>
      <header className="top">
        <Link to="/" className="brand">
          {t('Online shop')}
        </Link>
        <nav>
          {zone && (
            <NavLink to="/area" className="chip on" data-testid="area-chip" title={t('Change the delivery area')}>
              {zone.name}
            </NavLink>
          )}
          <NavLink to="/cart" data-testid="cart-link">
            {t('Cart')}
            {cart.length > 0 && (
              <span className="badge" data-testid="cart-count">
                {cart.length}
              </span>
            )}
          </NavLink>
          <NavLink to="/account" data-testid="account-link">
            {customer ? customer.name.split(' ')[0] : t('Sign in')}
          </NavLink>
          <button className="link" onClick={() => setLang(other.code)} data-testid="lang-switch" lang={other.code}>
            {other.name}
          </button>
        </nav>
      </header>
      <Routes>
        <Route path="/" element={<ShopPage />} />
        <Route path="/area" element={<AreaPage />} />
        <Route path="/cart" element={<CartPage />} />
        <Route path="/checkout" element={<CheckoutPage />} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/orders/:id" element={<OrderPage />} />
        <Route path="*" element={<ShopPage />} />
      </Routes>
    </>
  );
}
