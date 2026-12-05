import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { LanguageSwitch } from './components/LanguageSwitch';
import { get, post } from './lib/api';
import { roleWord } from './lib/format';
import { useT } from './lib/lang';
import { canPayroll, clearSession, getMe, isAdmin, setSession, type Me } from './lib/session';
import { AttendancePage } from './pages/AttendancePage';
import { BackupsPage } from './pages/BackupsPage';
import { BranchesPage } from './pages/BranchesPage';
import { CatalogPage } from './pages/CatalogPage';
import { ChoosePasswordPage } from './pages/ChoosePasswordPage';
import { FirstRunPage } from './pages/FirstRunPage';
import { CustomersPage } from './pages/CustomersPage';
import { LoginPage } from './pages/LoginPage';
import { MyPayPage } from './pages/MyPayPage';
import { ActivityPage } from './pages/ActivityPage';
import { OverviewPage } from './pages/OverviewPage';
import { PayrollPage } from './pages/PayrollPage';
import { PaySetupPage } from './pages/PaySetupPage';
import { PeoplePage } from './pages/PeoplePage';
import { PurchasingPage } from './pages/PurchasingPage';
import { OnlineShopPage } from './pages/OnlineShopPage';
import { RatesPage } from './pages/RatesPage';
import { RestockPage } from './pages/RestockPage';
import { SchedulePage } from './pages/SchedulePage';
import { BranchStaffPage } from './pages/BranchStaffPage';
import { StaffPage } from './pages/StaffPage';

/** The Branches link, with how many branches are waiting for HQ to accept them (docs/12 §26), so an admin notices without looking. */
function BranchesLink() {
  const t = useT();
  // The same query as the panel on the Branches page, so deciding a request (or just opening the page) updates the number at once.
  const waiting = useQuery({
    queryKey: ['branch-requests'],
    queryFn: () => get<{ data: { status: string }[] }>('/branch-requests').then((r) => r.data.filter((x) => x.status === 'pending')),
    refetchInterval: 15_000,
    staleTime: 0,
  });
  const n = waiting.data?.length ?? 0;
  return (
    <NavLink to="/branches">
      {t('Branches')}
      {n > 0 && (
        <span className="pill warn" style={{ marginInlineStart: 6 }} data-testid="requests-badge" aria-label={t('{n} waiting', { n })}>
          {n}
        </span>
      )}
    </NavLink>
  );
}

export function App() {
  const t = useT();
  const [me, setMe] = useState<Me | null>(() => getMe());
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  // HQ stopped accepting the sign-in (it expired, or the account changed): back to the sign-in page, with nothing of the last person left on screen.
  useEffect(() => {
    const out = () => {
      queryClient.clear();
      setMe(null);
      navigate('/login');
    };
    window.addEventListener('hq-signed-out', out);
    return () => window.removeEventListener('hq-signed-out', out);
  }, [queryClient, navigate]);

  const signedIn = (token: string, person: Me) => {
    setSession(token, person);
    setMe(person);
  };
  async function signOut() {
    try {
      await post('/auth/logout');
    } catch {
      /* already out */
    }
    clearSession();
    queryClient.clear();
    setMe(null);
    navigate('/login');
  }

  if (!me)
    return (
      <Routes>
        <Route path="/login" element={<LoginPage onSignedIn={signedIn} />} />
        {/* First run of a new HQ: the owner's account, made on the HQ machine only (docs/23 §7). */}
        <Route path="/first-run" element={<FirstRunPage me={null} onSignedIn={signedIn} />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  // An account that must choose its own password sees nothing else until it has (the server refuses everything else too).
  if (me.mustResetPassword) return <ChoosePasswordPage me={me} onDone={signedIn} onCancel={signOut} />;
  // The first-run page has no menu around it: an admin who is part-way through it (or has just made the owner's account) carries on here.
  if (pathname === '/first-run' && isAdmin(me)) return <FirstRunPage me={me} onSignedIn={signedIn} />;
  // An employee account sees only its own attendance and paid payslips.
  if (me.role === 'employee') return <MyPayPage name={me.name} onSignOut={() => void signOut()} />;

  return (
    <div className="shell">
      <nav className="side" aria-label={t('Main')}>
        <div className="brand">{t('HQ')}</div>
        <NavLink to="/" end>
          {t('Overview')}
        </NavLink>
        <NavLink to="/activity">{t('Branch activity')}</NavLink>
        <BranchesLink />
        <NavLink to="/catalog">{t('Catalog')}</NavLink>
        <NavLink to="/rates">{t('Exchange rate')}</NavLink>
        <NavLink to="/customers">{t('Customers')}</NavLink>
        <NavLink to="/online">{t('Online shop')}</NavLink>
        <NavLink to="/purchasing">{t('Purchasing')}</NavLink>
        <NavLink to="/restock">{t('Stock suggestions')}</NavLink>
        <NavLink to="/people">{t('People')}</NavLink>
        <NavLink to="/attendance">{t('Attendance')}</NavLink>
        <NavLink to="/schedule">{t('Schedule')}</NavLink>
        {canPayroll(me) && <NavLink to="/payroll">{t('Payroll')}</NavLink>}
        {canPayroll(me) && <NavLink to="/pay-setup">{t('Pay setup')}</NavLink>}
        {isAdmin(me) && <NavLink to="/backups">{t('Backups')}</NavLink>}
        {isAdmin(me) && <NavLink to="/branch-staff">{t('Branch accounts')}</NavLink>}
        {isAdmin(me) && <NavLink to="/staff">{t('Staff')}</NavLink>}
        <div className="spacer" />
        <div className="who">
          {me.name}
          <span className="muted"> · {roleWord(me.role)}</span>
        </div>
        <LanguageSwitch />
        <button className="btn ghost" onClick={() => void signOut()}>
          {t('Sign out')}
        </button>
      </nav>
      <main className="page">
        <Routes>
          <Route path="/" element={<OverviewPage me={me} />} />
          <Route path="/activity" element={<ActivityPage />} />
          <Route path="/branches" element={<BranchesPage me={me} />} />
          <Route path="/catalog" element={<CatalogPage me={me} />} />
          <Route path="/rates" element={<RatesPage me={me} />} />
          <Route path="/customers" element={<CustomersPage />} />
          <Route path="/online" element={<OnlineShopPage me={me} />} />
          <Route path="/purchasing" element={<PurchasingPage me={me} />} />
          <Route path="/restock" element={<RestockPage me={me} />} />
          <Route path="/people" element={<PeoplePage me={me} />} />
          <Route path="/attendance" element={<AttendancePage me={me} />} />
          <Route path="/schedule" element={<SchedulePage me={me} />} />
          <Route path="/payroll" element={canPayroll(me) ? <PayrollPage /> : <Navigate to="/" replace />} />
          <Route path="/pay-setup" element={canPayroll(me) ? <PaySetupPage /> : <Navigate to="/" replace />} />
          <Route path="/backups" element={isAdmin(me) ? <BackupsPage /> : <Navigate to="/" replace />} />
          <Route path="/branch-staff" element={isAdmin(me) ? <BranchStaffPage /> : <Navigate to="/" replace />} />
          <Route path="/staff" element={isAdmin(me) ? <StaffPage me={me} /> : <Navigate to="/" replace />} />
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
