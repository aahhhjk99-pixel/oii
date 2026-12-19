import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound, Moon, Sun, UserRound } from 'lucide-react';
import { FormField, Notice, PageHeading, Panel } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import { getTheme, setTheme, type ThemeMode } from '../lib/theme';
import type { SystemRole } from '../domain/types';

const roleLabel: Record<SystemRole, string> = {
  system_admin: 'مدير النظام',
  company_manager: 'مدير الشركة',
  quality_manager: 'مدير الجودة',
  review_agent: 'موظف التقييمات',
  viewer: 'مشاهد فقط',
};

/** Self-service settings available to every signed-in account: own name and password. */
export function MyProfilePage() {
  const { profile, session, refreshProfile } = useAuth();
  const [name, setName] = useState('');
  const [nameBusy, setNameBusy] = useState(false);
  const [nameMessage, setNameMessage] = useState('');
  const [nameError, setNameError] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [theme, setThemeState] = useState<ThemeMode>(() => getTheme());

  useEffect(() => { if (profile?.fullName) setName(profile.fullName); }, [profile?.fullName]);

  function chooseTheme(mode: ThemeMode) {
    setTheme(mode);
    setThemeState(mode);
  }

  async function saveName(event: FormEvent) {
    event.preventDefault();
    setNameBusy(true); setNameMessage(''); setNameError('');
    try {
      await apiFetch('/api/my-profile', session?.access_token, { method: 'PUT', body: JSON.stringify({ fullName: name.trim() }) });
      await refreshProfile();
      setNameMessage('تم حفظ الاسم.');
    } catch (reason) {
      setNameError(reason instanceof ApiError ? reason.message : 'تعذر حفظ الاسم.');
    } finally { setNameBusy(false); }
  }

  async function savePassword(event: FormEvent) {
    event.preventDefault();
    setPasswordMessage(''); setPasswordError('');
    if (next !== confirm) { setPasswordError('كلمتا المرور الجديدتان غير متطابقتين.'); return; }
    setPasswordBusy(true);
    try {
      await apiFetch('/api/my-profile/password', session?.access_token, { method: 'POST', body: JSON.stringify({ currentPassword: current, newPassword: next }) });
      setCurrent(''); setNext(''); setConfirm('');
      setPasswordMessage('تم تغيير كلمة المرور. استخدمي الكلمة الجديدة في المرة القادمة.');
    } catch (reason) {
      setPasswordError(reason instanceof ApiError ? reason.message : 'تعذر تغيير كلمة المرور.');
    } finally { setPasswordBusy(false); }
  }

  const initial = (profile?.fullName || 'م').trim().charAt(0);

  return (
    <div className="page-stack">
      <PageHeading eyebrow="حسابي" title="إعدادات حسابي" description="عدّل اسمك وكلمة مرورك ومظهر المنظومة لحسابك فقط." />

      <div className="profile-grid">
        <div className="profile-side">
          <Panel>
            <div className="profile-identity">
              <span className="user-avatar user-avatar-large">{initial}</span>
              <div>
                <strong>{profile?.fullName || 'مستخدم'}</strong>
                <small>{profile?.email}</small>
                {profile && <span className="status-badge status-plum">{roleLabel[profile.role]}</span>}
              </div>
            </div>
          </Panel>
          <Panel title="المظهر" subtitle="اختر الوضع المريح لعينيك.">
            <div className="theme-choice" role="radiogroup" aria-label="مظهر المنظومة">
              <button type="button" role="radio" aria-checked={theme === 'light'} className={theme === 'light' ? 'is-on' : ''} onClick={() => chooseTheme('light')}><Sun size={18} /><span>الوضع النهاري</span></button>
              <button type="button" role="radio" aria-checked={theme === 'dark'} className={theme === 'dark' ? 'is-on' : ''} onClick={() => chooseTheme('dark')}><Moon size={18} /><span>الوضع الليلي</span></button>
            </div>
          </Panel>
        </div>

        <div className="profile-main">
          <Panel title="البيانات الأساسية" subtitle="البريد الإلكتروني والدور يعدّلهم مدير النظام فقط.">
            <form className="form-grid" onSubmit={saveName}>
              <FormField label="الاسم الكامل" required hint="حرفان على الأقل.">
                <input value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={120} required autoComplete="name" />
              </FormField>
              <FormField label="البريد الإلكتروني">
                <input value={profile?.email || ''} readOnly disabled />
              </FormField>
              <div className="form-actions">
                <button type="submit" className="button button-primary" disabled={nameBusy || !name.trim() || name.trim() === profile?.fullName}>
                  <UserRound size={16} /> {nameBusy ? 'جاري الحفظ…' : 'حفظ الاسم'}
                </button>
              </div>
            </form>
            {nameMessage && <Notice title="تم" tone="success">{nameMessage}</Notice>}
            {nameError && <Notice title="تعذر الحفظ" tone="danger">{nameError}</Notice>}
          </Panel>

          <Panel title="تغيير كلمة المرور" subtitle="يجب إدخال كلمة المرور الحالية للتأكيد.">
            <form className="form-grid" onSubmit={savePassword}>
              <div className="field-wide">
                <FormField label="كلمة المرور الحالية" required>
                  <input type="password" value={current} onChange={(event) => setCurrent(event.target.value)} required autoComplete="current-password" />
                </FormField>
              </div>
              <FormField label="كلمة المرور الجديدة" required hint="12 حرفاً على الأقل.">
                <input type="password" minLength={12} value={next} onChange={(event) => setNext(event.target.value)} required autoComplete="new-password" />
              </FormField>
              <FormField label="تأكيد كلمة المرور الجديدة" required>
                <input type="password" minLength={12} value={confirm} onChange={(event) => setConfirm(event.target.value)} required autoComplete="new-password" />
              </FormField>
              <div className="form-actions">
                <button type="submit" className="button button-primary" disabled={passwordBusy || !current || next.length < 12 || !confirm}>
                  <KeyRound size={16} /> {passwordBusy ? 'جاري التغيير…' : 'تغيير كلمة المرور'}
                </button>
              </div>
            </form>
            {passwordMessage && <Notice title="تم" tone="success">{passwordMessage}</Notice>}
            {passwordError && <Notice title="تعذر التغيير" tone="danger">{passwordError}</Notice>}
          </Panel>
        </div>
      </div>
    </div>
  );
}
