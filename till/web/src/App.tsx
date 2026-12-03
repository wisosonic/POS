import { QueryClientProvider } from '@tanstack/react-query';
import { lazy, useEffect, type ComponentType } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { TillLayout } from './components/TillLayout';
import { Toasts } from './components/Toasts';
import { LoginPage } from './features/auth/LoginPage';
import { ChangePasswordPage } from './features/auth/ChangePasswordPage';
import { CheckoutPage } from './features/checkout/CheckoutPage';
import { queryClient } from './hooks/useTillData';
import { useSession } from './store/session';

// Everything except the till and the sign-in is fetched when it is first opened, so the till starts fast. (They are all
// saved for offline use by the service worker the first time the app loads.)
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) =>
  lazy(() => load().then((m) => ({ default: m[name] })));
const UsersPage = page(() => import('./features/users/UsersPage'), 'UsersPage');
const TerminalsPage = page(() => import('./features/terminals/TerminalsPage'), 'TerminalsPage');
const CustomersPage = page(() => import('./features/customers/CustomersPage'), 'CustomersPage');
const DebtsPage = page(() => import('./features/customers/DebtsPage'), 'DebtsPage');
const BackupsPage = page(() => import('./features/backups/BackupsPage'), 'BackupsPage');
const ConnectionPage = page(() => import('./features/settings/ConnectionPage'), 'ConnectionPage');
const HqLinkPage = page(() => import('./features/settings/HqLinkPage'), 'HqLinkPage');
const HardwarePage = page(() => import('./features/settings/HardwarePage'), 'HardwarePage');
const SetupPage = page(() => import('./features/settings/SetupPage'), 'SetupPage');
const FirstRunPage = page(() => import('./features/setup/FirstRunPage'), 'FirstRunPage');
const RatePage = page(() => import('./features/settings/RatePage'), 'RatePage');
const SettingsLayout = page(() => import('./features/settings/SettingsLayout'), 'SettingsLayout');
const LanguagePage = page(() => import('./features/settings/LanguagePage'), 'LanguagePage');
const AppearancePage = page(() => import('./features/settings/AppearancePage'), 'AppearancePage');
const SettingsPage = page(() => import('./features/settings/SettingsPage'), 'SettingsPage');
const WalletsPage = page(() => import('./features/wallets/WalletsPage'), 'WalletsPage');
const CashPage = page(() => import('./features/register/CashPage'), 'CashPage');
const CloseRegisterPage = page(() => import('./features/register/CloseRegisterPage'), 'CloseRegisterPage');
const ExpensesPage = page(() => import('./features/expenses/ExpensesPage'), 'ExpensesPage');
const BarcodesPage = page(() => import('./features/products/BarcodesPage'), 'BarcodesPage');
const ListsPage = page(() => import('./features/products/ListsPage'), 'ListsPage');
const AttendancePage = page(() => import('./features/attendance/AttendancePage'), 'AttendancePage');
const TransfersPage = page(() => import('./features/transfers/TransfersPage'), 'TransfersPage');
const OnlineOrdersPage = page(() => import('./features/onlineOrders/OnlineOrdersPage'), 'OnlineOrdersPage');
const DashboardPage = page(() => import('./features/reports/DashboardPage'), 'DashboardPage');
const TillsPage = page(() => import('./features/tills/TillsPage'), 'TillsPage');
const TillPage = page(() => import('./features/tills/TillPage'), 'TillPage');
const ReportsPage = page(() => import('./features/reports/ReportsPage'), 'ReportsPage');
const ProductsPage = page(() => import('./features/products/ProductsPage'), 'ProductsPage');
const PurchasesPage = page(() => import('./features/purchases/PurchasesPage'), 'PurchasesPage');
const ReturnsPage = page(() => import('./features/returns/ReturnsPage'), 'ReturnsPage');
const SalesPage = page(() => import('./features/sales/SalesPage'), 'SalesPage');
const ServicesPage = page(() => import('./features/services/ServicesPage'), 'ServicesPage');
const LowStockPage = page(() => import('./features/stock/LowStockPage'), 'LowStockPage');
const StocktakePage = page(() => import('./features/stock/StocktakePage'), 'StocktakePage');
const StocktakeCountPage = page(() => import('./features/stock/StocktakeCountPage'), 'StocktakeCountPage');

function Protected() {
  const status = useSession((s) => s.status);
  const mustReset = useSession((s) => s.user?.mustResetPassword === true);
  if (status === 'loading') return <main className="page muted">Loading…</main>;
  if (status === 'anonymous') return <Navigate to="/login" replace />;
  // The admin gave this person a first password: they choose their own before anything else.
  if (mustReset) return <ChangePasswordPage forced />;
  return <TillLayout />;
}

/** Pages only the admin account may use (backups). The server enforces it too. */
function AdminOnly({ otherwise = '/' }: { otherwise?: string }) {
  const role = useSession((s) => s.user?.role);
  return role === 'admin' ? <Outlet /> : <Navigate to={otherwise} replace />;
}

/** Back-office pages. The server enforces the role; this only keeps a cashier from landing on a page full of errors. */
function ManagerOnly() {
  const role = useSession((s) => s.user?.role);
  return role === 'manager' || role === 'admin' ? <Outlet /> : <Navigate to="/" replace />;
}

export function App() {
  const bootstrap = useSession((s) => s.bootstrap);
  useEffect(() => void bootstrap(), [bootstrap]);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          {/* Where the branch server is: reachable without signing in, because it is what a till needs when it cannot sign in. */}
          <Route path="/connection" element={<ConnectionPage />} />
          {/* Setting up a new till in one flow: the address, an admin's sign-in with the one-time code, done (docs/14 §7). */}
          <Route path="/setup" element={<SetupPage />} />
          {/* First run of a NEW branch server: the first admin, the shop, a chain or alone (docs/23). The server only makes the admin on its own PC. */}
          <Route path="/first-run" element={<FirstRunPage />} />
          <Route element={<Protected />}>
            <Route path="/" element={<CheckoutPage />} />
            <Route path="/sales" element={<SalesPage />} />
            <Route path="/returns" element={<ReturnsPage />} />
            <Route path="/password" element={<ChangePasswordPage />} />
            <Route path="/customers" element={<CustomersPage />} />
            <Route path="/debts" element={<DebtsPage />} />
            <Route path="/low-stock" element={<LowStockPage />} />
            <Route path="/register/close" element={<CloseRegisterPage />} />
            {/* Settings: a side menu and a section beside it. Appearance is for everyone, the rest for the admin. */}
            <Route path="/settings" element={<SettingsLayout />}>
              <Route index element={<Navigate to="appearance" replace />} />
              <Route path="appearance" element={<AppearancePage />} />
              <Route path="language" element={<LanguagePage />} />
              <Route element={<AdminOnly otherwise="/settings/appearance" />}>
                <Route path="shop" element={<SettingsPage />} />
                <Route path="rate" element={<RatePage />} />
                <Route path="users" element={<UsersPage />} />
                <Route path="terminals" element={<TerminalsPage />} />
                <Route path="connection" element={<ConnectionPage />} />
                <Route path="hq" element={<HqLinkPage />} />
                <Route path="hardware" element={<HardwarePage />} />
                <Route path="backups" element={<BackupsPage />} />
              </Route>
            </Route>
            {/* the old addresses still work */}
            <Route path="/rate" element={<Navigate to="/settings/rate" replace />} />
            <Route path="/users" element={<Navigate to="/settings/users" replace />} />
            <Route path="/backups" element={<Navigate to="/settings/backups" replace />} />
            <Route element={<ManagerOnly />}>
              <Route path="/products" element={<ProductsPage />} />
              <Route path="/products/lists" element={<ListsPage />} />
              <Route path="/barcodes" element={<BarcodesPage />} />
              <Route path="/purchases" element={<PurchasesPage />} />
              <Route path="/transfers" element={<TransfersPage />} />
              <Route path="/online-orders" element={<OnlineOrdersPage />} />
              <Route path="/attendance" element={<AttendancePage />} />
              <Route path="/stocktake" element={<StocktakePage />} />
              <Route path="/stocktake/:id" element={<StocktakeCountPage />} />
              <Route path="/expenses" element={<ExpensesPage />} />
              <Route path="/services" element={<ServicesPage />} />
              <Route path="/cash" element={<CashPage />} />
              <Route path="/wallets" element={<WalletsPage />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/tills" element={<TillsPage />} />
              <Route path="/tills/:id" element={<TillPage />} />
              <Route path="/reports" element={<ReportsPage />} />
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
      <Toasts />
    </QueryClientProvider>
  );
}
