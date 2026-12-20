import { useState } from 'react';
import { Copy, MessageCircle, Phone, Save } from 'lucide-react';
import { useCan } from '../lib/access';

function normalizePhone(value: string) {
  return value.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
}

/** Quick `tel:` dialer. Prefills the merchant phone from the sheet's «هاتف» column when present; a device-only override can still be saved locally (never written to the Sheet). */
export function QuickCall({ ticketNumber, phone, label = 'اتصال سريع' }: { ticketNumber: string; phone?: string | null; label?: string }) {
  const showCall = useCan('widget_quick_call');
  const showWhatsapp = useCan('widget_whatsapp');
  const key = `nawras:phone:${ticketNumber}`;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(() => { try { return localStorage.getItem(key) || phone || ''; } catch { return phone || ''; } });
  const clean = normalizePhone(value);
  const save = () => { try { if (clean) localStorage.setItem(key, clean); else localStorage.removeItem(key); } catch { /* ignore */ } setEditing(false); };

  if (!showCall) return null;
  if (editing) {
    return (
      <form className="queue-actions-row" onSubmit={(event) => { event.preventDefault(); save(); if (clean) window.location.href = `tel:${clean}`; }}>
        <input className="priority-select mono-value" dir="ltr" inputMode="tel" autoFocus value={value} onChange={(event) => setValue(event.target.value)} placeholder="0910000000" maxLength={20} aria-label="رقم الاتصال" />
        <button type="submit" className="button button-small button-primary"><Phone size={14} /> اتصال</button>
        <button type="button" className="button button-small button-outline" onClick={save} aria-label="حفظ الرقم"><Save size={14} /></button>
      </form>
    );
  }
  return clean ? (
    <span className="queue-actions-row">
      <a className="button button-small button-primary" href={`tel:${clean}`}><Phone size={14} /> {label}</a>
      {showWhatsapp && <a className="button button-small button-outline" href={`https://wa.me/${clean.replace(/^\+/, '').replace(/^00/, '')}`} target="_blank" rel="noreferrer" aria-label="محادثة واتساب"><MessageCircle size={14} /> واتساب</a>}
      <button type="button" className="button button-small button-outline" onClick={() => setEditing(true)} aria-label="تغيير الرقم" dir="ltr">{clean}</button>
    </span>
  ) : (
    <button type="button" className="button button-small button-outline" onClick={() => setEditing(true)}><Phone size={14} /> {label}</button>
  );
}

export function CopyTicketButton({ ticketNumber }: { ticketNumber: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="button button-small button-outline"
      aria-label="نسخ رقم التذكرة"
      onClick={() => void navigator.clipboard?.writeText(ticketNumber).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => undefined)}
    >
      <Copy size={13} /> {done ? 'تم النسخ' : 'نسخ الرقم'}
    </button>
  );
}
