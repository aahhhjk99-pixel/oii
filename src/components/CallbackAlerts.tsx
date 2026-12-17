import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BellRing, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../lib/api';
import { useCan } from '../lib/access';
import type { DayItem } from './MyDayPanel';

const PREF_KEY = 'nawras:browser-notifications';
export function browserNotificationsAllowed() { try { return localStorage.getItem(PREF_KEY) !== 'off'; } catch { return true; } }
export function setBrowserNotificationsAllowed(on: boolean) { try { localStorage.setItem(PREF_KEY, on ? 'on' : 'off'); } catch { /* ignore */ } }

function beep() {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine'; osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.6);
  } catch { /* audio unavailable */ }
}

interface Toast { key: string; title: string; text: string; ticket: string }

/** While the site is open, remind the agent when a merchant's callback time arrives. */
export function CallbackAlerts() {
  const { session } = useAuth();
  const canCalls = useCan('page_calls');
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    if (!canCalls || !session?.access_token) return;
    let alive = true;
    async function check() {
      try {
        const data = await apiFetch<{ callbacksDue: DayItem[] }>('/api/my-day', session!.access_token);
        if (!alive) return;
        const fresh: Toast[] = [];
        for (const item of data.callbacksDue.slice(0, 5)) {
          const key = `nawras:cb:${item.ticketNumber}:${item.callbackAt}`;
          try { if (sessionStorage.getItem(key)) continue; sessionStorage.setItem(key, '1'); } catch { /* ignore */ }
          fresh.push({ key, ticket: item.ticketNumber, title: 'موعد إعادة الاتصال حان', text: `${item.store} · تذكرة #${item.ticketNumber}${item.assignedName ? ` · ${item.assignedName}` : ''}` });
        }
        if (!fresh.length) return;
        setToasts((current) => [...fresh, ...current].slice(0, 4));
        beep();
        if (browserNotificationsAllowed() && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          for (const toast of fresh) { try { new Notification(toast.title, { body: toast.text, tag: toast.key }); } catch { /* ignore */ } }
        }
      } catch { /* offline or sheet unavailable */ }
    }
    const first = window.setTimeout(() => void check(), 15_000);
    const timer = window.setInterval(() => { if (!document.hidden) void check(); }, 60_000);
    return () => { alive = false; window.clearTimeout(first); window.clearInterval(timer); };
  }, [canCalls, session?.access_token]);

  if (!toasts.length) return null;
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div className="toast" key={toast.key}>
          <BellRing size={18} />
          <div><strong>{toast.title}</strong><small>{toast.text}</small><Link to={`/reviews/${encodeURIComponent(toast.ticket)}`} className="toast-link">فتح التذكرة</Link></div>
          <button className="icon-button" aria-label="إغلاق" onClick={() => setToasts((current) => current.filter((item) => item.key !== toast.key))}><X size={16} /></button>
        </div>
      ))}
    </div>
  );
}

export async function requestBrowserNotifications(): Promise<'granted' | 'denied' | 'unsupported'> {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'granted') { setBrowserNotificationsAllowed(true); return 'granted'; }
  if (Notification.permission === 'denied') return 'denied';
  const result = await Notification.requestPermission();
  if (result === 'granted') setBrowserNotificationsAllowed(true);
  return result === 'granted' ? 'granted' : 'denied';
}
