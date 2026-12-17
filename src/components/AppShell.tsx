import { Suspense, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity, BarChart3, Bell, ClipboardList, FileClock, LayoutDashboard,
  LogOut, Menu, Phone, Settings, ShieldCheck, Star, Users, X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import type { SystemRole } from '../domain/types';
import { LoadingState } from './ui';

const roleLabel: Record<SystemRole, string> = {
  system_admin: 'مدير النظام',
  company_manager: 'مدير الشركة',
  quality_manager: 'مدير الجودة',
  review_agent: 'موظف التقييمات',
  viewer: 'مشاهد فقط',
};

const navigation = [
  { to: '/', label: 'لوحة التحكم', icon: LayoutDashboard, roles: null, end: true },
  { to: '/reviews', label: 'التقييمات', icon: Star, roles: null },
  { to: '/alerts', label: 'التنبيهات', icon: Bell, roles: null },
  { to: '/reports', label: 'التقارير', icon: BarChart3, roles: null },
  { to: '/calls', label: 'سجل الاتصالات', icon: Phone, roles: ['system_admin', 'company_manager', 'quality_manager', 'review_agent'] },
  { to: '/audit', label: 'سجل التدقيق', icon: ShieldCheck, roles: ['system_admin'] },
  { to: '/users', label: 'إدارة الحسابات', icon: Users, roles: ['system_admin'] },
  { to: '/settings', label: 'الإعدادات', icon: Settings, roles: ['system_admin'] },
] as const;

const pageTitles: Array<[string, string]> = [
  ['/reviews/', 'تفاصيل التقييم'], ['/reviews', 'التقييمات'], ['/alerts', 'التنبيهات'],
  ['/reports', 'التقارير'], ['/calls', 'سجل الاتصالات'], ['/audit', 'سجل التدقيق'],
  ['/users', 'إدارة الحسابات'], ['/settings', 'الإعدادات'], ['/', 'لوحة التحكم'],
];

export function AppShell() {
  const { profile, signOut, config } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const title = useMemo(
    () => pageTitles.find(([path]) => path !== '/' ? location.pathname.startsWith(path) : location.pathname === '/')?.[1] || 'النورس',
    [location.pathname],
  );
  const items = navigation.filter((item) => !item.roles || (profile && (item.roles as readonly string[]).includes(profile.role)));
  const initial = profile?.fullName?.trim().slice(0, 1) || 'ن';

  async function handleSignOut() {
    await signOut();
    navigate('/login', { replace: true });
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileMenuOpen ? 'sidebar-open' : ''}`} aria-label="التنقل الرئيسي">
        <div className="brand-lockup">
          <img src="/assets/nawras-mark.svg" alt="" className="brand-mark" />
          <div className="brand-text"><strong>النورس</strong><span>متابعة الجودة</span></div>
          <button className="icon-button mobile-close" aria-label="إغلاق القائمة" onClick={() => setMobileMenuOpen(false)}><X size={20} /></button>
        </div>
        <div className="workspace-label">مساحة العمل</div>
        <nav className="side-nav">
          {items.map(({ to, label, icon: Icon, ...rest }) => (
            <NavLink
              key={to}
              to={to}
              end={'end' in rest ? rest.end : false}
              className={({ isActive }) => `nav-item ${isActive ? 'nav-item-active' : ''}`}
              onClick={() => setMobileMenuOpen(false)}
            >
              <Icon size={19} strokeWidth={1.8} />
              <span>{label}</span>
              {label === 'التنبيهات' && <span className="nav-dot" aria-label="تنبيهات" />}
            </NavLink>
          ))}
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

      {mobileMenuOpen && <button className="mobile-scrim" aria-label="إغلاق القائمة" onClick={() => setMobileMenuOpen(false)} />}

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-start">
            <button className="icon-button mobile-menu-button" aria-label="فتح القائمة" onClick={() => setMobileMenuOpen(true)}><Menu size={21} /></button>
            <div className="breadcrumb"><span>النورس</span><i>/</i><strong>{title}</strong></div>
          </div>
          <div className="topbar-end">
            <Link to="/alerts" className="topbar-alert" aria-label="التنبيهات"><Bell size={19} /><span className="topbar-alert-dot" /></Link>
            <div className="user-chip">
              <span className="user-avatar">{initial}</span>
              <span className="user-chip-copy"><strong>{profile?.fullName || 'مستخدم'}</strong><small>{profile ? roleLabel[profile.role] : ''}</small></span>
            </div>
          </div>
        </header>
        <main className="page-content"><Suspense fallback={<LoadingState label="جاري تحميل الصفحة" />}><Outlet /></Suspense></main>
        <footer className="app-footer"><span>النورس · متابعة الجودة</span><span><Activity size={13} /> نظام متابعة داخلي</span></footer>
      </div>

      <nav className="mobile-bottom-nav" aria-label="التنقل السريع">
        <NavLink to="/" end className={({ isActive }) => isActive ? 'mobile-nav-active' : ''}><LayoutDashboard size={19} /><span>الرئيسية</span></NavLink>
        <NavLink to="/reviews" className={({ isActive }) => isActive ? 'mobile-nav-active' : ''}><ClipboardList size={19} /><span>التقييمات</span></NavLink>
        <NavLink to="/alerts" className={({ isActive }) => isActive ? 'mobile-nav-active' : ''}><Bell size={19} /><span>التنبيهات</span></NavLink>
        <button onClick={() => setMobileMenuOpen(true)}><Menu size={19} /><span>المزيد</span></button>
      </nav>
    </div>
  );
}
