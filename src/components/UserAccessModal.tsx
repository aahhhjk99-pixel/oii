import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../lib/api';
import { PERMISSIONS } from '../domain/permissions';
import type { SystemRole } from '../domain/types';
import { LoadingState, Notice } from './ui';

interface Group { groupId: string; name: string; description?: string | null; permissions: string[]; isActive: boolean; memberCount: number }
interface Overview { groups: Group[]; memberships: Record<string, string[]>; overrides: Record<string, Record<string, boolean>> }

export function UserAccessModal({ userId, fullName, role, token, onClose, onSaved }: {
  userId: string; fullName: string; role: SystemRole; token?: string; onClose: () => void; onSaved: (message: string) => void;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [groupIds, setGroupIds] = useState<Set<string>>(new Set());
  const [overrides, setOverrides] = useState<Record<string, boolean | null>>({});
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
            <h4>المجموعات</h4>
            {overview.groups.length === 0 && <p className="form-microcopy">لا توجد مجموعات بعد؛ أنشئها من صفحة «المجموعات والصلاحيات».</p>}
            <div className="access-grid">
              {overview.groups.map((group) => (
                <label className={`access-item ${group.isActive ? '' : 'access-item-off'}`} key={group.groupId}>
                  <input type="checkbox" checked={groupIds.has(group.groupId)} onChange={(event) => setGroupIds((current) => {
                    const next = new Set(current); if (event.target.checked) next.add(group.groupId); else next.delete(group.groupId); return next;
                  })} />
                  <span><strong>{group.name}</strong><small>{group.permissions.length} صلاحية{group.isActive ? '' : ' · المجموعة معطلة حالياً'}</small></span>
                </label>
              ))}
            </div>
            <h4>استثناءات فردية</h4>
            <p className="form-microcopy">«افتراضي» يترك الصلاحية كما يحددها الدور والمجموعات. «مسموح» يمنحها لهذا الحساب فقط، و«ممنوع» يسحبها منه فقط.</p>
            {sections.map(([section, items]) => (
              <div key={section} className="access-section">
                <strong className="access-section-title">{section}</strong>
                <div className="access-grid">
                  {items.map((item) => {
                    const value = overrides[item.key] ?? null;
                    return (
                      <div className="access-item access-item-tri" key={item.key}>
                        <span><strong>{item.label}</strong><small>{item.key}</small></span>
                        <span className="segmented" role="group" aria-label={item.label}>
                          {([[null, 'افتراضي'], [true, 'مسموح'], [false, 'ممنوع']] as const).map(([v, text]) => (
                            <button type="button" key={text} className={value === v ? 'segmented-on' : ''} onClick={() => setOverrides((current) => {
                              const next = { ...current }; if (v === null) delete next[item.key]; else next[item.key] = v; return next;
                            })}>{text}</button>
                          ))}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="modal-foot"><button className="button button-outline" onClick={onClose}>إلغاء</button><button className="button button-primary" disabled={busy || !overview || role === 'system_admin'} onClick={() => void save()}>{busy ? 'جاري الحفظ…' : 'حفظ الصلاحيات'}</button></div>
      </div>
    </div>
  );
}
