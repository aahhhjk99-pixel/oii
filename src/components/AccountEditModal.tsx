import { ToggleSwitch } from './ToggleSwitch';
import { useState, type FormEvent } from 'react';
import { apiFetch } from '../lib/api';
import type { SystemRole } from '../domain/types';
import type { UserProfile } from '../types';
import { FormField, Notice } from './ui';

const roleLabels: Record<SystemRole, string> = {
  system_admin: 'مدير النظام', company_manager: 'مدير الشركة', quality_manager: 'مدير الجودة', review_agent: 'موظف التقييمات', viewer: 'مشاهد فقط',
};

export function AccountEditModal({ user, isSelf, token, onClose, onSaved }: {
  user: UserProfile; isSelf: boolean; token?: string; onClose: () => void; onSaved: (message: string) => void;
}) {
  const isAdmin = user.role === 'system_admin';
  const [fullName, setFullName] = useState(user.fullName);
  const [email, setEmail] = useState(user.email);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [role, setRole] = useState<SystemRole>(user.role);
  const [isActive, setIsActive] = useState(user.isActive);
  const [requireChange, setRequireChange] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (password && password !== confirm) return setError('كلمتا المرور غير متطابقتين.');
    const body: Record<string, unknown> = {};
    if (fullName.trim() && fullName.trim() !== user.fullName) body.fullName = fullName.trim();
    if (!isAdmin && email.trim().toLowerCase() !== user.email.toLowerCase()) body.email = email.trim();
    if (password) { body.password = password; body.mustChangePassword = requireChange; }
    if (!isAdmin && role !== user.role) body.role = role;
    if (!isAdmin && isActive !== user.isActive) body.isActive = isActive;
    if (Object.keys(body).length === 0) return setError('لم تغيّر أي بيانات.');
    setBusy(true);
    try {
      const result = await apiFetch<{ message: string }>(`/api/users/${encodeURIComponent(user.userId)}`, token, { method: 'PATCH', body: JSON.stringify(body) });
      onSaved(password ? `${result.message} تم تعيين كلمة المرور وإنهاء جلسات الحساب على الأجهزة.` : result.message);
      onClose();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر حفظ التعديل.'); }
    finally { setBusy(false); }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="تعديل الحساب" onClick={onClose}>
      <div className="modal-card modal-card-narrow" onClick={(event) => event.stopPropagation()}>
        <div className="modal-head"><div><h3>تعديل الحساب</h3><p>{user.fullName}</p></div><button className="icon-button" onClick={onClose} aria-label="إغلاق">✕</button></div>
        {error && <Notice title="تعذر" tone="danger">{error}</Notice>}
        {isAdmin && <Notice title="حساب مدير النظام" tone="info">من هنا تغيّر اسمك فقط؛ بريد مدير النظام وكلمة مروره والدور والحالة محمية من شاشة الحسابات.</Notice>}
        <form onSubmit={submit} className="form-grid">
          <FormField label="الاسم الكامل" required><input value={fullName} onChange={(e) => setFullName(e.target.value)} required maxLength={160} autoComplete="off" /></FormField>
          {!isAdmin && <FormField label="البريد الإلكتروني (Gmail)" required hint="يُستخدم للدخول؛ يتأكد البريد تلقائياً بدون رسالة تأكيد."><input type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={320} autoComplete="off" /></FormField>}
          {!isAdmin && <FormField label="كلمة مرور جديدة" hint="اتركها فارغة إذا لا تريد تغييرها. 12 حرفاً على الأقل."><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={12} maxLength={128} autoComplete="new-password" /></FormField>}
          {!isAdmin && password && <FormField label="تأكيد كلمة المرور" required><input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} minLength={12} autoComplete="new-password" /></FormField>}
          {!isAdmin && password && <div className="toggle-row toggle-row-card"><span>أطلب تغييرها عند أول دخول</span><ToggleSwitch checked={requireChange} onChange={setRequireChange} label="أطلب تغيير كلمة المرور" /></div>}
          {!isAdmin && <FormField label="الدور"><select value={role} onChange={(e) => setRole(e.target.value as SystemRole)}>{(['company_manager', 'quality_manager', 'review_agent', 'viewer'] as const).map((item) => <option key={item} value={item}>{roleLabels[item]}</option>)}</select></FormField>}
          {!isAdmin && !isSelf && <div className="toggle-row toggle-row-card"><span>الحساب مفعّل (يستطيع الدخول)</span><ToggleSwitch checked={isActive} onChange={setIsActive} label="الحساب مفعّل" /></div>}
          <div className="modal-foot"><button type="button" className="button button-outline" onClick={onClose}>إلغاء</button><button className="button button-primary" disabled={busy}>{busy ? 'جاري الحفظ…' : 'حفظ التعديل'}</button></div>
        </form>
      </div>
    </div>
  );
}
