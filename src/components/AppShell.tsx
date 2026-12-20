import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { getLang, setLang } from '../lib/i18n';
import { getTheme, setTheme, applyTheme } from '../lib/theme';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity, BarChart3, Bell, BookOpen, ClipboardList, FileClock, KeySquare, Languages, LayoutDashboard, LogOut, Menu, Moon, Phone, Settings, ShieldCheck, Star, Sun, Trophy, UserCog, Users, X, History } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import type { SystemRole } from '../domain/types';
import { apiFetch } from '../lib/api';
import { CallbackAlerts } from './CallbackAlerts';
import { LoadingState } from './ui';
import { useLastPageRestore } from '../lib/persist';


function useUnreadAlerts(token?: string, role?: SystemRole) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!token) return;
    let alive = true;
    const load = () => {
      void apiFetch<{ count: number }>('/api/alerts/unread', token)
        .then((result) => { if (alive) setCount(result.count); })
        .catch(() => undefined);
    };
    load();
    // Poll only while the tab is visible (saves battery/data); refresh instantly when it regains focus.
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 60_000);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, [token, role]);
  return count;
}

const REVIEW_STATUSES = [
  { value: 'جديد', label: 'جديدة' },
  { value: 'قيد المتابعة', label: 'قيد المتابعة' },
  { value: 'بانتظار رد التاجر', label: 'بانتظار رد التاجر' },
  { value: 'متأخر', label: 'متأخرة' },
  { value: 'مغلق', label: 'المغلقة' },
];

const routeChunkLoaders: Record<string, () => Promise<unknown>> = {
  '/': () => import('../pages/DashboardPage'),
  '/reviews': () => import('../pages/ReviewsPage'),
  '/help': () => import('../pages/HelpPage'),
  '/alerts': () => import('../pages/OperationalPages'),
  '/reports': () => import('../pages/OperationalPages'),
  '/calls': () => import('../pages/OperationalPages'),
  '/performance': () => import('../pages/OperationalPages'),
  '/achievements': () => import('../pages/AchievementsPage'),
  '/audit': () => import('../pages/OperationalPages'),
  '/preferences': () => import('../pages/PreferencesPage'),
  '/users': () => import('../pages/OperationalPages'),
  '/settings': () => import('../pages/OperationalPages'),
};
const prefetchRoute = (path: string) => { void routeChunkLoaders[path]?.().catch(() => undefined); };

const MANAGER_ROLES = new Set<SystemRole>(['system_admin', 'company_manager', 'quality_manager']);
const roleLabel: Record<SystemRole, string> = {
  system_admin: 'مدير النظام',
  company_manager: 'مدير الشركة',
  quality_manager: 'مدير الجودة',
  review_agent: 'موظف التقييمات',
  viewer: 'مشاهد فقط',
};

const navigation = [
  { to: '/', label: 'لوحة التحكم', icon: LayoutDashboard, perm: 'page_dashboard', end: true },
  { to: '/reviews', label: 'التقييمات', icon: Star, perm: 'page_reviews' },
  { to: '/achievements', label: 'إنجازاتي', icon: Trophy, perm: '' },
  { to: '/profile', label: 'إعدادات حسابي', icon: UserCog, perm: '' },
  { to: '/alerts', label: 'الإشعارات', icon: Bell, perm: 'page_alerts' },
  { to: '/reports', label: 'التقارير', icon: BarChart3, perm: 'page_reports' },
  { to: '/calls', label: 'الاتصالات', icon: Phone, perm: 'page_calls' },
  { to: '/performance', label: 'أداء الفريق', icon: Activity, perm: 'page_performance' },
  { to: '/preferences', label: 'تفضيلات الإشعارات', icon: Bell, perm: 'page_preferences' },
  { to: '/backups', label: 'النسخ الاحتياطي', icon: History, perm: 'page_backups' },
  { to: '/audit', label: 'سجل التدقيق', icon: ShieldCheck, perm: 'page_audit' },
  { to: '/users', label: 'إدارة الحسابات', icon: Users, perm: 'page_users' },
  { to: '/help', label: 'دليل الاستخدام', icon: BookOpen, perm: 'page_help' },
  { to: '/access', label: 'المجموعات والصلاحيات', icon: KeySquare, perm: 'page_access' },
  { to: '/settings', label: 'الإعدادات', icon: Settings, perm: 'page_settings' },
] as const;

const pageTitles: Array<[string, string]> = [
  ['/reviews/', 'تفاصيل التقييم'], ['/reviews', 'التقييمات'], ['/calls', 'الاتصالات ومحاولات المتابعة'], ['/alerts', 'الإشعارات'],
  ['/achievements', 'إنجازاتي'], ['/profile', 'إعدادات حسابي'],   ['/reports', 'التقارير'], ['/performance', 'لوحة الأداء'], ['/preferences', 'تفضيلات الإشعارات'], ['/calls', 'سجل الاتصالات'], ['/audit', 'سجل التدقيق'], ['/backups', 'النسخ الاحتياطي'],
  ['/help', 'دليل الاستخدام'], ['/users', 'إدارة الحسابات'], ['/access', 'المجموعات والصلاحيات'], ['/settings', 'الإعدادات'], ['/', 'لوحة التحكم'],
];

export function AppShell() {
  const { profile, signOut, config, session, can } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [theme, setThemeState] = useState<'light' | 'dark'>(() => getTheme());
  useEffect(() => { applyTheme(theme); }, [theme]);
  const location = useLocation();
  const navigate = useNavigate();
  // Reopen the page (or ticket / filtered list) the user was on when the browser was closed.
  const restorePath = useCallback((path: string) => navigate(path, { replace: true }), [navigate]);
  useLastPageRestore(`${location.pathname}${location.search}`, restorePath, Boolean(profile));
  const title = useMemo(
    () => pageTitles.find(([path]) => path !== '/' ? location.pathname.startsWith(path) : location.pathname === '/')?.[1] || 'النورس',
    [location.pathname],
  );
  const items = navigation.filter((item) => item.perm === '' || can(item.perm));
  const initial = profile?.fullName?.trim().slice(0, 1) || 'ن';
  const unread = useUnreadAlerts(session?.access_token, profile?.role);
  const unreadLabel = unread > 99 ? '99+' : String(unread);

  async function handleSignOut() {
    await signOut();
    try { localStorage.removeItem('nawras:keep:anon:lastPath'); } catch { /* ignore */ }
    navigate('/login', { replace: true });
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileMenuOpen ? 'sidebar-open' : ''}`} aria-label="التنقل الرئيسي">
        <div className="brand-lockup">
          <img src={`${import.meta.env.BASE_URL}assets/nawras-mark.svg`} alt="" className="brand-mark" />
          <div className="brand-text"><strong>النورس</strong><span>متابعة الجودة</span></div>
          <button className="icon-button mobile-close" aria-label="إغلاق القائمة" onClick={() => setMobileMenuOpen(false)}><X size={20} /></button>
        </div>
        <div className="workspace-label">مساحة العمل</div>
        <nav className="side-nav">
          {items.map(({ to, label: baseLabel, icon: Icon, ...rest }) => { const label = to === '/achievements' && profile && MANAGER_ROLES.has(profile.role) ? 'إنجازات الفريق' : baseLabel; return (
            <NavLink
              key={to}
              to={to}
              end={'end' in rest ? rest.end : false}
              className={({ isActive }) => `nav-item ${isActive ? 'nav-item-active' : ''}`}
              onClick={() => setMobileMenuOpen(false)}
              onMouseEnter={() => prefetchRoute(to)}
              onFocus={() => prefetchRoute(to)}
            >
              <Icon size={19} strokeWidth={1.8} />
              <span>{label}</span>
              {to === '/reviews' && can('page_reviews') && (
                <span className="nav-sub" role="list">
                  {REVIEW_STATUSES.map((status) => {
                    const active = location.pathname === '/reviews' && new URLSearchParams(location.search).get('status') === status.value;
                    return <Link key={status.value} to={`/reviews?status=${encodeURIComponent(status.value)}`} className={`nav-sub-item ${active ? 'nav-sub-active' : ''}`} onClick={() => setMobileMenuOpen(false)} role="listitem">{status.label}</Link>;
                  })}
                </span>
              )}
              {label === 'الإشعارات' && unread > 0 && <span className="nav-dot nav-dot-count" aria-label={`${unread} إشعار غير مقروء`}>{unreadLabel}</span>}
            </NavLink>
          ); })}
        </nav>
        <div className="sidebar-bottom">
          <div className={`sync-mini ${config?.sheetsReadConfigured ? 'sync-connected' : ''}`}>
            <span className="sync-indicator" />
            <div><strong>{config?.sheetsReadConfigured ? 'الشيت متصل' : 'الشيت غير مربوط'}</strong><small>{config?.sheetsWriteEnabled ? 'كتابة K:U مفعّلة بالبوابتين' : config?.sheetsReadConfigured ? 'قراءة متاحة؛ الكتابة متوقفة' : 'الربط يحتاج إعداداً'}</small></div>
          </div>
          <button className="nav-item signout-button" onClick={handleSignOut}>
            <LogOut size={18} /><span>تسجيل الخروج</span>
          </button>
        </div>
      </aside>

      <CallbackAlerts />
      {mobileMenuOpen && <button className="mobile-scrim" aria-label="إغلاق القائمة" onClick={() => setMobileMenuOpen(false)} />}

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-start">
            <button className="icon-button mobile-menu-button" aria-label="فتح القائمة" onClick={() => setMobileMenuOpen(true)}><Menu size={21} /></button>
            <div className="breadcrumb"><span>النورس</span><i>/</i><strong>{title}</strong></div>
          </div>
          <div className="topbar-end">
            <button type="button" className="icon-button theme-toggle" title={theme === 'dark' ? 'التبديل إلى الوضع النهاري' : 'التبديل إلى الوضع الليلي'} aria-label="تبديل الوضع الليلي" onClick={() => { const next = theme === 'dark' ? 'light' : 'dark'; setTheme(next); setThemeState(next); }}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
            {can('widget_language_switch') && <button type="button" className="icon-button" title={getLang() === 'en' ? 'التبديل إلى العربية' : 'Switch to English'} aria-label="Switch language" onClick={() => { const next = getLang() === 'en' ? 'ar' : 'en'; setLang(next); window.location.reload(); }}><Languages size={18} /></button>}
            <Link to="/alerts" className="topbar-alert" aria-label={unread ? `التنبيهات (${unread} غير مقروءة)` : 'التنبيهات'}><Bell size={19} />{unread > 0 && <span className="topbar-alert-dot topbar-alert-count">{unreadLabel}</span>}</Link>
            <Link to="/profile" className="user-chip user-chip-link" title="إعدادات حسابي">
              <span className="user-avatar">{initial}</span>
              <span className="user-chip-copy"><strong>{profile?.fullName || 'مستخدم'}</strong><small>{profile ? roleLabel[profile.role] : ''}</small></span>
            </Link>
          </div>
        </header>
        <main className="page-content"><Suspense fallback={<LoadingState label="جاري تحميل الصفحة" />}><Outlet /></Suspense></main>
        <footer className="app-footer"><span>النورس · متابعة الجودة</span><span><Activity size={13} /> نظام متابعة داخلي</span></footer>
      </div>

      <nav className="mobile-bottom-nav" aria-label="التنقل السريع">
        {can('page_dashboard') && <NavLink to="/" end className={({ isActive }) => isActive ? 'mobile-nav-active' : ''} onTouchStart={() => prefetchRoute('/')}><LayoutDashboard size={19} /><span>الرئيسية</span></NavLink>}
        {can('page_reviews') && <NavLink to="/reviews" className={({ isActive }) => isActive ? 'mobile-nav-active' : ''}><ClipboardList size={19} /><span>التقييمات</span></NavLink>}
        {can('page_calls') && <NavLink to="/calls" className={({ isActive }) => isActive ? 'mobile-nav-active' : ''}><Phone size={19} /><span>الاتصالات</span></NavLink>}
        {can('page_alerts') && <NavLink to="/alerts" className={({ isActive }) => isActive ? 'mobile-nav-active' : ''}><Bell size={19} /><span>الإشعارات</span>{unread > 0 && <i className="mobile-nav-badge">{unreadLabel}</i>}</NavLink>}
        <button onClick={() => setMobileMenuOpen(true)} aria-label="المزيد من الأقسام"><Menu size={19} /><span>المزيد</span></button>
      </nav>
    </div>
  );
}
