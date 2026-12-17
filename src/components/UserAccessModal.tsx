import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../lib/api';
import { PERMISSIONS } from '../domain/permissions';
import type { SystemRole } from '../domain/types';
import { LoadingState, Notice } from './ui';
import { ToggleSwitch } from '../pages/AccessPage';

interface Group { groupId: string; name: string; description?: string | null; permissions: string[]; isActive: boolean; memberCount: number }
interface Overview { groups: Group[]; memberships: Record<string, string[]>; overrides: Record<string, Record<string, boolean>> }

export function UserAccessModal({ userId, fullName, role, token, onClose, onSaved }: {
  userId: string; fullName: string; role: SystemRole; token?: string; onClose: () => void; onSaved: (message: string) => void;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [groupIds, setGroupIds] = useState<Set<string>>(new Set());
  const [overrides, setOverrides] = useState<Record<string, boolean | null>>({});
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void apiFetch<Overview>('/api/access/overview', token)
      .then((data) => {
        if (!active) return;
        setOverview(data);
        setGroupIds(new Set(data.memberships[userId] || []));
        setOverrides({ ...(data.overrides[userId] || {}) });
      })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : 'تعذر تحميل الصلاحيات.'); });
    return () => { active = false; };
  }, [userId, token]);

  const sections = useMemo(() => {
    const map = new Map<string, typeof PERMISSIONS>();
    for (const item of PERMISSIONS) map.set(item.section, [...(map.get(item.section) || []), item]);
    return [...map.entries()];
  }, []);

  async function save() {
    setBusy(true); setError('');
    try {
      const result = await apiFetch<{ message: string }>(`/api/users/${encodeURIComponent(userId)}/access`, token, {
        method: 'PUT', body: JSON.stringify({ groupIds: [...groupIds], overrides }),
      });
      onSaved(result.message);
      onClose();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر حفظ الصلاحيات.'); }
    finally { setBusy(false); }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="صلاحيات الحساب" onClick={onClose}>
      <div className="modal-card" onClick={(event) => event.stopPropagation()}>
        <div className="modal-head"><div><h3>صلاحيات {fullName}</h3><p>فعّل المجموعات دفعة واحدة، واستثنِ أو امنح صلاحية فردية عند الحاجة. يُطبّق التغيير فوراً.</p></div><button className="icon-button" onClick={onClose} aria-label="إغلاق">✕</button></div>
        {error && <Notice title="تعذر" tone="danger">{error}</Notice>}
        {!overview ? (error ? null : <LoadingState label="جاري تحميل الصلاحيات" />) : (
          <div className="modal-body">
            <div className="modal-section-bar"><h4>المجموعات</h4><span className="perm-total">{groupIds.size} مفعّلة</span></div>
            {overview.groups.length === 0 && <p className="form-microcopy">لا توجد مجموعات بعد؛ أنشئها من صفحة «المجموعات والصلاحيات».</p>}
            <div className="perm-rows perm-rows-modal">
              {overview.groups.map((group) => {
                const on = groupIds.has(group.groupId);
                return (
                  <div className={`perm-row ${on ? 'perm-row-on' : ''} ${group.isActive ? '' : 'access-item-off'}`} key={group.groupId} onClick={() => setGroupIds((current) => {
                    const next = new Set(current); if (next.has(group.groupId)) next.delete(group.groupId); else next.add(group.groupId); return next;
                  })}>
                    <span className="perm-row-text"><strong>{group.name}</strong><small>{group.permissions.length} صلاحية{group.isActive ? '' : ' · المجموعة معطلة حالياً'}</small></span>
                    <ToggleSwitch checked={on} onChange={(value) => setGroupIds((current) => { const next = new Set(current); if (value) next.add(group.groupId); else next.delete(group.groupId); return next; })} label={group.name} />
                  </div>
                );
              })}
            </div>
            <div className="modal-section-bar"><h4>استثناءات فردية</h4><span className="perm-total">{Object.keys(overrides).length} استثناء</span></div>
            <p className="form-microcopy">«افتراضي» يترك الصلاحية كما يحددها الدور والمجموعات. «مسموح» يمنحها لهذا الحساب فقط، و«ممنوع» يسحبها منه فقط.</p>
            <div className="perm-toolbar"><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ابحث عن صلاحية…" aria-label="بحث في الصلاحيات" /></div>
            {sections.map(([section, items]) => {
              const shown = q ? items.filter((item) => `${item.label} ${item.key}`.toLowerCase().includes(q)) : items;
              if (!shown.length) return null;
              const setCount = items.filter((item) => overrides[item.key] !== undefined).length;
              return (
                <div key={section} className="perm-section">
                  <header className="perm-section-head"><div><strong>{section}</strong><small>{setCount ? `${setCount} معدّلة` : `${items.length} صلاحية`}</small></div></header>
                  <div className="perm-rows">
                    {shown.map((item) => {
                      const value = overrides[item.key] ?? null;
                      return (
                        <div className={`perm-row perm-row-tri ${value !== null ? 'perm-row-on' : ''}`} key={item.key}>
                          <span className="perm-row-text"><strong>{item.label}</strong><small>{item.key}</small></span>
                          <span className="segmented" role="group" aria-label={item.label}>
                            {([[null, 'افتراضي'], [true, 'مسموح'], [false, 'ممنوع']] as const).map(([v, text]) => (
                              <button type="button" key={text} className={value === v ? `segmented-on ${v === true ? 'seg-allow' : v === false ? 'seg-deny' : ''}` : ''} onClick={() => setOverrides((current) => {
                                const next = { ...current }; if (v === null) delete next[item.key]; else next[item.key] = v; return next;
                              })}>{text}</button>
                            ))}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <div className="modal-foot"><button className="button button-outline" onClick={onClose}>إلغاء</button><button className="button button-primary" disabled={busy || !overview || role === 'system_admin'} onClick={() => void save()}>{busy ? 'جاري الحفظ…' : 'حفظ الصلاحيات'}</button></div>
      </div>
    </div>
  );
}
