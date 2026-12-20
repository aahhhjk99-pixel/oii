import { lazy, useState, type FormEvent, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import { ArrowLeft, KeyRound, LockKeyhole, Mail, ShieldCheck } from 'lucide-react';
import { AppShell } from './components/AppShell';
import { EmptyState, FormField, LoadingState, Notice } from './components/ui';
import { useAuth } from './contexts/AuthContext';
import { firstAllowedPath } from './domain/permissions';
import { apiFetch } from './lib/api';
// Pages are code-split so the login screen loads a much smaller bundle.
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((module) => ({ default: module.DashboardPage })));
const ReviewsPage = lazy(() => import('./pages/ReviewsPage').then((module) => ({ default: module.ReviewsPage })));
const ReviewDetailPage = lazy(() => import('./pages/ReviewDetailPage').then((module) => ({ default: module.ReviewDetailPage })));
const AlertsPage = lazy(() => import('./pages/OperationalPages').then((module) => ({ default: module.AlertsPage })));
const BackupsPage = lazy(() => import('./pages/BackupsPage').then((module) => ({ default: module.BackupsPage })));
const AuditPage = lazy(() => import('./pages/OperationalPages').then((module) => ({ default: module.AuditPage })));
const PreferencesPage = lazy(() => import('./pages/PreferencesPage').then((module) => ({ default: module.PreferencesPage })));
const PerformancePage = lazy(() => import('./pages/OperationalPages').then((module) => ({ default: module.PerformancePage })));
const AchievementsPage = lazy(() => import('./pages/AchievementsPage').then((module) => ({ default: module.AchievementsPage })));
const MyProfilePage = lazy(() => import('./pages/MyProfilePage').then((module) => ({ default: module.MyProfilePage })));
const CallsPage = lazy(() => import('./pages/OperationalPages').then((module) => ({ default: module.CallsPage })));
const ReportsPage = lazy(() => import('./pages/OperationalPages').then((module) => ({ default: module.ReportsPage })));
const SettingsPage = lazy(() => import('./pages/OperationalPages').then((module) => ({ default: module.SettingsPage })));
const HelpPage = lazy(() => import('./pages/HelpPage').then((module) => ({ default: module.HelpPage })));
const AccessPage = lazy(() => import('./pages/AccessPage').then((module) => ({ default: module.AccessPage })));
const UsersPage = lazy(() => import('./pages/OperationalPages').then((module) => ({ default: module.UsersPage })));

function RequireAuth() {
  const { loading, session, profile, profileError } = useAuth();
  if (loading) return <div className="full-screen-state"><LoadingState label="جاري التحقق من الدخول" /></div>;
  if (!session) return <Navigate to="/login" replace />;
  if (!profile) {
    return (
      <div className="full-screen-state">
        <div className="auth-card auth-card-compact">
          <div className="auth-brand"><img src={`${import.meta.env.BASE_URL}assets/nawras-mark.svg`} alt="" /><span>النورس</span></div>
          <Notice title="الحساب غير جاهز للدخول" tone="warning">
            {profileError || 'لم يُعثر على دور نشط لهذا الحساب. يراجع مدير النظام إعداد الحساب.'}
          </Notice>
        </div>
      </div>
    );
  }
  if (!profile.isActive) return <Navigate to="/login?disabled=1" replace />;
  if (profile.mustChangePassword) return <Navigate to="/change-password" replace />;
  return <Outlet />;
}

function LoginPage() {
  const { config, signIn, session, loading } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const navigate = useNavigate();

  if (loading) return <div className="full-screen-state"><LoadingState label="جاري تحميل صفحة الدخول" /></div>;
  if (session) return <Navigate to="/" replace />;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      await signIn(email.trim(), password);
      navigate('/', { replace: true });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'تعذر تسجيل الدخول.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-art-panel">
        <div className="auth-art-brand"><img src={`${import.meta.env.BASE_URL}assets/nawras-mark.svg`} alt="" /><div><strong>النورس</strong><span>مركز متابعة الجودة</span></div></div>
        <div className="auth-message">
          <span className="auth-kicker">منظومة داخلية</span>
          <h1>كل تقييم سلبي<br /><em>له خطوة تالية.</em></h1>
          <p>تابع الحالات، وثّق الاتصالات، وخلي الإجراء واضح من أول يوم.</p>
        </div>
        <div className="auth-ornament"><span /><span /><span /></div>
        <div className="auth-art-footer">البيانات الأصلية تبقى في Google Sheets.</div>
      </div>
      <div className="auth-form-panel">
        <div className="auth-form-wrap">
          <div className="mobile-auth-brand"><img src={`${import.meta.env.BASE_URL}assets/nawras-mark.svg`} alt="" /><strong>النورس</strong></div>
          <span className="auth-kicker auth-kicker-light">أهلاً بعودتك</span>
          <h2>تسجيل الدخول</h2>
          <p className="auth-subtitle">استخدم البريد وكلمة المرور التي أنشأها مدير النظام.</p>
          {!config?.supabaseConfigured && (
            <Notice title="الدخول غير مهيأ بعد" tone="warning">
              لا يوجد تسجيل عام. يلزم إعداد مفاتيح الخادم وإنشاء حساب مدير النظام الأول قبل استخدام المنظومة.
            </Notice>
          )}
          {new URLSearchParams(window.location.search).has('disabled') && (
            <Notice title="الحساب معطل" tone="danger">تواصل مع مدير النظام لإعادة تفعيل حسابك.</Notice>
          )}
          {message && <Notice title="تعذر تسجيل الدخول" tone="danger">{message}</Notice>}
          <form onSubmit={handleSubmit} className="auth-form">
            <FormField label="البريد الإلكتروني" required>
              <span className="input-icon-wrap"><Mail size={18} /><input autoComplete="username" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="name@company.com" /></span>
            </FormField>
            <FormField label="كلمة المرور" required>
              <span className="input-icon-wrap"><LockKeyhole size={18} /><input autoComplete="current-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} placeholder="••••••••••" /></span>
            </FormField>
            <button className="button button-primary button-wide" type="submit" disabled={busy || !config?.supabaseConfigured}>
              {busy ? 'جاري الدخول…' : 'دخول'} <ArrowLeft size={17} />
            </button>
          </form>
          <div className="auth-footnote"><ShieldCheck size={16} /><span>الدخول مخصص للحسابات التي ينشئها مدير النظام فقط.</span></div>
          <a href="/bootstrap" className="setup-link">إعداد مدير النظام الأول <ArrowLeft size={14} /></a>
        </div>
      </div>
    </div>
  );
}

function BootstrapPage() {
  const { config, loading } = useAuth();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const navigate = useNavigate();

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      await apiFetch('/api/setup/bootstrap', undefined, {
        method: 'POST',
        body: JSON.stringify({ fullName: fullName.trim(), email: email.trim(), password, token }),
      });
      setDone(true);
      setPassword('');
      setToken('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'تعذر إنشاء المدير الأول.');
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <div className="full-screen-state"><LoadingState /></div>;
  return (
    <div className="auth-page auth-page-single">
      <div className="auth-form-panel auth-form-panel-full">
        <div className="auth-form-wrap">
          <div className="auth-brand"><img src={`${import.meta.env.BASE_URL}assets/nawras-mark.svg`} alt="" /><span>النورس</span></div>
          <span className="auth-kicker auth-kicker-light">إعداد لمرة واحدة</span>
          <h2>إنشاء مدير النظام الأول</h2>
          <p className="auth-subtitle">هذه الصفحة لا تفتح تسجيلًا عامًا. يلزم رمز إعداد سري مخزّن على الخادم.</p>
          {done ? (
            <>
              <Notice title="تم إنشاء الحساب" tone="success">حساب مدير النظام جاهز. سجّل الدخول بالبريد وكلمة المرور التي أدخلتها.</Notice>
              <button className="button button-primary button-wide" onClick={() => navigate('/login')}>الانتقال للدخول <ArrowLeft size={17} /></button>
            </>
          ) : !config?.bootstrapConfigured ? (
            <Notice title="تهيئة الخادم مطلوبة" tone="warning">إعداد مدير النظام غير متاح قبل إدخال مفتاح الخادم ورمز التهيئة عبر المسار الآمن.</Notice>
          ) : (
            <>
              {message && <Notice title="تعذر إكمال الإعداد" tone="danger">{message}</Notice>}
              <form onSubmit={handleSubmit} className="auth-form">
                <FormField label="الاسم الكامل" required><input value={fullName} onChange={(e) => setFullName(e.target.value)} required maxLength={160} autoComplete="name" /></FormField>
                <FormField label="البريد الإلكتروني" required><span className="input-icon-wrap"><Mail size={18} /><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></span></FormField>
                <FormField label="كلمة المرور" required hint="12 حرفاً على الأقل."><span className="input-icon-wrap"><LockKeyhole size={18} /><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={12} autoComplete="new-password" /></span></FormField>
                <FormField label="رمز الإعداد السري" required hint="لا تشاركه مع أي شخص ولا تستخدم كلمة مرور Google."><span className="input-icon-wrap"><KeyRound size={18} /><input type="password" value={token} onChange={(e) => setToken(e.target.value)} required autoComplete="off" /></span></FormField>
                <button className="button button-primary button-wide" type="submit" disabled={busy}>{busy ? 'جاري الإنشاء…' : 'إنشاء الحساب'} <ArrowLeft size={17} /></button>
              </form>
            </>
          )}
          <a href="/login" className="setup-link">العودة لتسجيل الدخول</a>
        </div>
      </div>
    </div>
  );
}

function ChangePasswordPage() {
  const { client, session, profile, refreshProfile, signOut } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const navigate = useNavigate();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password !== confirm) return setMessage('كلمتا المرور غير متطابقتين.');
    setBusy(true);
    setMessage('');
    try {
      const { error } = await client!.auth.updateUser({ password });
      if (error) throw new Error('تعذر تغيير كلمة المرور.');
      await apiFetch('/api/me/password-changed', session?.access_token, { method: 'POST' });
      await refreshProfile();
      navigate('/', { replace: true });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'تعذر تغيير كلمة المرور.');
    } finally {
      setBusy(false);
    }
  }

  if (!session) return <Navigate to="/login" replace />;
  return (
    <div className="auth-page auth-page-single">
      <div className="auth-form-panel auth-form-panel-full">
        <div className="auth-form-wrap">
          <div className="auth-brand"><img src={`${import.meta.env.BASE_URL}assets/nawras-mark.svg`} alt="" /><span>النورس</span></div>
          <span className="auth-kicker auth-kicker-light">خطوة أمان</span>
          <h2>غيّر كلمة المرور</h2>
          <p className="auth-subtitle">يلزم ضبط كلمة مرور جديدة قبل الدخول إلى بيانات المتابعة.</p>
          {message && <Notice title="تنبيه" tone="danger">{message}</Notice>}
          <form onSubmit={submit} className="auth-form">
            <FormField label="كلمة المرور الجديدة" required hint="12 حرفاً على الأقل."><input type="password" minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" /></FormField>
            <FormField label="تأكيد كلمة المرور" required><input type="password" minLength={12} value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" /></FormField>
            <button className="button button-primary button-wide" disabled={busy}>{busy ? 'جاري الحفظ…' : 'حفظ كلمة المرور'} <ArrowLeft size={17} /></button>
          </form>
          <button className="text-button" onClick={() => void signOut()}>تسجيل الخروج</button>
        </div>
      </div>
    </div>
  );
}

function Guarded({ children, perm }: { children: ReactNode; perm: string }) {
  const { loading, session, profile, can, permissions } = useAuth();
  if (loading) return <div className="full-screen-state"><LoadingState /></div>;
  if (!session) return <Navigate to="/login" replace />;
  if (profile?.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (!profile || !can(perm)) return <Navigate to={firstAllowedPath(permissions)} replace />;
  return <>{children}</>;
}

export function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || undefined}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/bootstrap" element={<BootstrapPage />} />
        <Route path="/change-password" element={<ChangePasswordPage />} />
        <Route element={<RequireAuth />}>
          <Route element={<AppShell />}>
            <Route index element={<Guarded perm="page_dashboard"><DashboardPage /></Guarded>} />
            <Route path="reviews" element={<Guarded perm="page_reviews"><ReviewsPage /></Guarded>} />
            <Route path="reviews/:ticketNumber" element={<Guarded perm="page_review_detail"><ReviewDetailPage /></Guarded>} />
            <Route path="alerts" element={<Guarded perm="page_alerts"><AlertsPage /></Guarded>} />
            <Route path="reports" element={<Guarded perm="page_reports"><ReportsPage /></Guarded>} />
            <Route path="calls" element={<Guarded perm="page_calls"><CallsPage /></Guarded>} />
            <Route path="preferences" element={<Guarded perm="page_preferences"><PreferencesPage /></Guarded>} />
            <Route path="achievements" element={<AchievementsPage />} />
            <Route path="profile" element={<MyProfilePage />} />
            <Route path="performance" element={<Guarded perm="page_performance"><PerformancePage /></Guarded>} />
            <Route path="backups" element={<Guarded perm="page_backups"><BackupsPage /></Guarded>} />
            <Route path="audit" element={<Guarded perm="page_audit"><AuditPage /></Guarded>} />
            <Route path="users" element={<Guarded perm="page_users"><UsersPage /></Guarded>} />
            <Route path="help" element={<Guarded perm="page_help"><HelpPage /></Guarded>} />
            <Route path="access" element={<Guarded perm="page_access"><AccessPage /></Guarded>} />
            <Route path="settings" element={<Guarded perm="page_settings"><SettingsPage /></Guarded>} />
          </Route>
        </Route>
        <Route path="*" element={<div className="full-screen-state"><div className="auth-card"><EmptyState icon={<ShieldCheck size={28} />} title="الصفحة غير موجودة" description="المسار المطلوب غير متاح." /></div></div>} />
      </Routes>
    </BrowserRouter>
  );
}
