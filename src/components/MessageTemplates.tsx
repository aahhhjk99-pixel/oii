import { useEffect, useState, type FormEvent } from 'react';
import { Copy, MessageCircle, Pencil, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../lib/api';
import { useCan } from '../lib/access';
import { FormField, LoadingState, Notice } from './ui';
import { SHEET_LISTS } from '../data/sheetLists';

interface Template { templateId: string; name: string; body: string; sortOrder: number; category?: string }
const GENERAL_CATEGORY = 'عام';
/** Suggests replies by issue type: templates tagged with the review's dissatisfaction reason come first, then general ones. */
function orderTemplates(items: Template[], reason?: string | null): Template[] {
  const rank = (item: Template) => (reason && item.category === reason ? 0 : (item.category || GENERAL_CATEGORY) === GENERAL_CATEGORY ? 2 : 1);
  return [...items].sort((a, b) => rank(a) - rank(b) || a.sortOrder - b.sortOrder);
}

export function fillTemplate(body: string, values: { store: string; ticket: string }) {
  return body.replace(/\{\{\s*store\s*\}\}/g, values.store || 'المتجر').replace(/\{\{\s*ticket\s*\}\}/g, values.ticket || '');
}

/** Ready-made WhatsApp messages for a ticket. Managers can add or edit templates for the whole team. */
export function MessageTemplates({ store, ticketNumber, phone, reason }: { store: string; ticketNumber: string; phone?: string | null; reason?: string | null }) {
  const { session } = useAuth();
  const canEdit = useCan('act_alerts_send');
  const [items, setItems] = useState<Template[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const [form, setForm] = useState({ name: '', body: '', category: GENERAL_CATEGORY });

  function load() {
    void apiFetch<{ items: Template[] }>('/api/message-templates', session?.access_token)
      .then((result) => { setItems(result.items); setError(''); })
      .catch((reason) => setError(reason instanceof Error ? reason.message : 'تعذر تحميل القوالب.'));
  }
  useEffect(load, [session?.access_token]); // eslint-disable-line react-hooks/exhaustive-deps

  const ordered = items ? orderTemplates(items, reason) : null;
  const selected = ordered?.find((item) => item.templateId === selectedId) || ordered?.[0];
  const suggested = Boolean(reason && selected && selected.category === reason);
  useEffect(() => {
    if (selected) { setSelectedId(selected.templateId); setDraft(fillTemplate(selected.body, { store, ticket: ticketNumber })); }
  }, [selected?.templateId, selected?.body, store, ticketNumber]); // eslint-disable-line react-hooks/exhaustive-deps

  const waPhone = (phone || '').replace(/[^\d]/g, '').replace(/^00/, '');
  const waLink = waPhone ? `https://wa.me/${waPhone}?text=${encodeURIComponent(draft)}` : null;

  async function copy() {
    try { await navigator.clipboard.writeText(draft); setNotice('تم نسخ الرسالة.'); setTimeout(() => setNotice(''), 1500); } catch { setNotice('تعذر النسخ؛ حدّد النص وانسخه يدوياً.'); }
  }

  async function saveTemplate(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const body = JSON.stringify({ name: form.name.trim(), body: form.body.trim(), category: form.category });
      if (editing && editing !== 'new') await apiFetch(`/api/message-templates/${encodeURIComponent(editing.templateId)}`, session?.access_token, { method: 'PATCH', body });
      else await apiFetch('/api/message-templates', session?.access_token, { method: 'POST', body });
      setEditing(null); load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر حفظ القالب.'); }
    finally { setBusy(false); }
  }

  async function removeTemplate(template: Template) {
    if (!window.confirm(`حذف قالب «${template.name}» لكل الفريق؟`)) return;
    try { await apiFetch(`/api/message-templates/${encodeURIComponent(template.templateId)}`, session?.access_token, { method: 'DELETE' }); load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر حذف القالب.'); }
  }

  return (
    <div className="templates-box">
      {error && <Notice title="تعذر" tone="danger">{error}</Notice>}
      {notice && <Notice title="تم" tone="success">{notice}</Notice>}
      {!items ? (error ? null : <LoadingState label="جاري تحميل القوالب" />) : items.length ? (
        <>
          {reason && items.some((item) => item.category === reason) && <p className="form-microcopy">اقتراح حسب نوع المشكلة: «{reason}» — القالب المقترح يظهر أولاً.</p>}
          <div className="template-chips">
            {ordered!.map((item) => (
              <button type="button" key={item.templateId} className={`template-chip ${item.templateId === selected?.templateId ? 'template-chip-on' : ''}`} onClick={() => setSelectedId(item.templateId)}>{reason && item.category === reason ? '★ ' : ''}{item.name}</button>
            ))}
            {canEdit && <button type="button" className="template-chip template-chip-add" onClick={() => { setEditing('new'); setForm({ name: '', body: '', category: reason || GENERAL_CATEGORY }); }}><Plus size={13} /> قالب جديد</button>}
          </div>
          {selected && !editing && (
            <>
              {suggested && <p className="form-microcopy">رد مقترح لنوع المشكلة «{reason}».</p>}
              <textarea className="template-body" rows={4} value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="نص الرسالة" />
              <div className="form-actions">
                <button type="button" className="button button-small button-outline" onClick={() => void copy()}><Copy size={14} /> نسخ</button>
                {waLink ? <a className="button button-small button-primary" href={waLink} target="_blank" rel="noreferrer"><MessageCircle size={14} /> فتح واتساب بالنص</a> : <span className="form-microcopy">احفظ رقم التاجر في زر الاتصال السريع أولاً لإرسال مباشر.</span>}
                {canEdit && <button type="button" className="button button-small button-outline" onClick={() => { setEditing(selected); setForm({ name: selected.name, body: selected.body, category: selected.category || GENERAL_CATEGORY }); }}><Pencil size={14} /> تعديل القالب</button>}
                {canEdit && <button type="button" className="button button-small button-danger-outline" onClick={() => void removeTemplate(selected)}><Trash2 size={14} /></button>}
              </div>
            </>
          )}
        </>
      ) : !error ? <p className="form-microcopy">لا توجد قوالب بعد.</p> : null}
      {editing && (
        <form className="form-grid template-edit" onSubmit={saveTemplate}>
          <FormField label="اسم القالب" required><input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required maxLength={80} /></FormField>
          <FormField label="النص" required hint="استخدم {{store}} لاسم المتجر و{{ticket}} لرقم التذكرة."><textarea rows={5} value={form.body} onChange={(event) => setForm({ ...form, body: event.target.value })} required maxLength={2000} /></FormField>
          <label className="form-field"><span>يُقترح لنوع المشكلة</span><select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>{[GENERAL_CATEGORY, ...SHEET_LISTS.dissatisfactionReason].map((option) => <option key={option} value={option}>{option === GENERAL_CATEGORY ? 'عام (لكل التذاكر)' : option}</option>)}</select></label> value={form.category} values={[GENERAL_CATEGORY, ...SHEET_LISTS.dissatisfactionReason]} 
          <div className="form-actions"><button className="button button-small button-primary" disabled={busy}>{busy ? 'جاري الحفظ…' : 'حفظ القالب'}</button><button type="button" className="button button-small button-outline" onClick={() => setEditing(null)}>إلغاء</button></div>
        </form>
      )}
    </div>
  );
}
