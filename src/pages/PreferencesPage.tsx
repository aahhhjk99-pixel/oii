import { useEffect, useState } from 'react';
import { Bell, Send, ShieldCheck } from 'lucide-react';
import { LoadingState, Notice, PageHeading, Panel, StatusBadge } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../lib/api';
import { NotificationTypesPicker } from '../components/NotificationTypes';
import { ToggleSwitch } from '../components/ToggleSwitch';

interface PrefsResponse { mutedTypes: string[]; telegramEnabled: boolean; telegramLinked: boolean; telegramConfigured: boolean; }

export function PreferencesPage() {
  const { session } = useAuth();
  const [prefs, setPrefs] = useState<PrefsResponse | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void apiFetch<PrefsResponse>('/api/me/notification-prefs', session?.access_token)
      .then((data) => { if (alive) setPrefs(data); })
      .catch((reason) => { if (alive) setError(reason instanceof Error ? reason.message : 'تعذر تحميل التفضيلات.'); });
    return () => { alive = false; };
  }, [session?.access_token]);

  async function save(next: Partial<PrefsResponse>) {
    if (!prefs) return;
    const merged = { ...prefs, ...next };
    setPrefs(merged); setBusy(true); setMessage(''); setError('');
    try {
      await apiFetch('/api/me/notification-prefs', session?.access_token, { method: 'PUT', body: JSON.stringify({ mutedTypes: merged.mutedTypes, telegramEnabled: merged.telegramEnabled }) });
      setMessage('تم حفظ التفضيلات.');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر الحفظ.'); }
    finally { setBusy(false); }
  }

  async function testTelegram() {
    setTestBusy(true); setMessage(''); setError('');
    try {
      const result = await apiFetch<{ message: string }>('/api/me/test-telegram', session?.access_token, { method: 'POST', body: '{}' });
      setMessage(result.message);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر إرسال الاختبار.'); }
    finally { setTestBusy(false); }
  }

  return (
    <div className="page-stack">
      <PageHeading eyebrow="حسابي" title="تفضيلات الإشعارات" description="اختر الإشعارات التي تريد استلامها، وفعّل إشعارات تيليجرام على تليفونك." />
      {error && <Notice title="تنبيه" tone="danger">{error}</Notice>}
      {message && <Notice title="تم" tone="success">{message}</Notice>}
      {!prefs ? <Panel><LoadingState label="جاري تحميل التفضيلات" /></Panel> : (
        <div className="settings-grid">
          <Panel title="الإشعارات داخل الموقع" subtitle="أوقف الأنواع التي لا تحتاجها.">
            <NotificationTypesPicker muted={prefs.mutedTypes} disabled={busy} onChange={(next) => void save({ mutedTypes: next })} />
          </Panel>
          <Panel title="إشعارات تيليجرام" subtitle="تنبيهات فورية على تليفونك.">
            <div className="setting-status-row"><span className="setting-status-icon setting-purple"><Bell size={20} /></span><div><strong>حالة الربط</strong><small>يربط مدير النظام حسابك بتيليجرام عبر معرّف الدردشة.</small></div><StatusBadge value={prefs.telegramLinked ? 'مرتبط' : 'غير مرتبط'} /></div>
            <div className="setting-status-row"><span className="setting-status-icon setting-locked"><ShieldCheck size={20} /></span><div><strong>خدمة البوت على الخادم</strong><small>تتطلب رمز بوت تيليجرام.</small></div><StatusBadge value={prefs.telegramConfigured ? 'مفعّلة' : 'غير مهيأة'} /></div>
            <div className="toggle-row toggle-row-card"><ToggleSwitch checked={prefs.telegramEnabled} disabled={busy} onChange={(value) => void save({ telegramEnabled: value })} label="إرسال الإشعارات إلى تيليجرام" /><span>إرسال الإشعارات إلى تيليجرام أيضاً</span></div>
            <div className="form-actions"><button className="button button-outline" disabled={testBusy || !prefs.telegramLinked} onClick={() => void testTelegram()}><Send size={15} /> {testBusy ? 'جاري الإرسال…' : 'إرسال رسالة اختبار'}</button></div>
          </Panel>
        </div>
      )}
    </div>
  );
}
