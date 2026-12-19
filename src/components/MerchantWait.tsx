import { useState } from 'react';
import { Clock3, Hourglass, X } from 'lucide-react';
import { apiFetch, formatArabicDate } from '../lib/api';

export interface MerchantWait { note: string | null; since: string; name?: string }

/** Lets the agent park a ticket as "waiting for the merchant's reply" (or take it back). */
export function MerchantWaitControl({ ticketNumber, token, value, onChange, compact }: {
  ticketNumber: string;
  token?: string;
  value: MerchantWait | null;
  onChange: (next: MerchantWait | null, message: string) => void;
  compact?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(waiting: boolean) {
    setBusy(true); setError('');
    try {
      await apiFetch(`/api/reviews/${encodeURIComponent(ticketNumber)}/merchant-wait`, token, {
        method: 'POST', body: JSON.stringify({ waiting, ...(waiting && note.trim() ? { note: note.trim() } : {}) }),
      });
      setEditing(false);
      onChange(waiting ? { note: note.trim() || null, since: new Date().toISOString() } : null,
        waiting ? 'تم نقل التذكرة إلى «بانتظار رد التاجر».' : 'تم إرجاع التذكرة إلى القائمة.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'تعذر حفظ الحالة.');
    } finally { setBusy(false); }
  }

  if (value) {
    return (
      <div className={`merchant-wait-on ${compact ? 'merchant-wait-compact' : ''}`}>
        <span className="merchant-wait-chip"><Hourglass size={13} /> بانتظار رد التاجر</span>
        <small>منذ {formatArabicDate(value.since, true)}{value.name ? ` · ${value.name}` : ''}{value.note ? ` · ${value.note}` : ''}</small>
        <button type="button" className="button button-small button-outline" disabled={busy} onClick={() => void save(false)}>
          <X size={12} /> {busy ? '…' : 'إرجاع للقائمة'}
        </button>
        {error && <small className="field-error">{error}</small>}
      </div>
    );
  }

  if (editing) {
    return (
      <form className="merchant-wait-form" onSubmit={(event) => { event.preventDefault(); void save(true); }}>
        <input value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} placeholder="ملاحظة (اختياري): متى نتصل، ماذا قال…" aria-label="ملاحظة الانتظار" />
        <div className="filter-chips">
          <button className="button button-small button-primary" disabled={busy}>{busy ? 'جاري الحفظ…' : 'حفظ'}</button>
          <button type="button" className="button button-small button-outline" onClick={() => setEditing(false)}>إلغاء</button>
        </div>
        {error && <small className="field-error">{error}</small>}
      </form>
    );
  }

  return (
    <button type="button" className="button button-small button-outline merchant-wait-button" onClick={() => { setNote(''); setError(''); setEditing(true); }} title="كلمته وما رد أو قال بيرد: نقل التذكرة لخانة انتظار رد التاجر">
      <Clock3 size={13} /> بانتظار رد التاجر
    </button>
  );
}
