import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { KeySquare, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { EmptyState, FormField, LoadingState, Notice, PageHeading, Panel } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../lib/api';
import { PERMISSIONS, type PermissionDef } from '../domain/permissions';

interface Group { groupId: string; name: string; description?: string | null; permissions: string[]; isActive: boolean; memberCount: number }
interface Overview { groups: Group[]; disabledFeatures: string[] }

const sections = [...new Set(PERMISSIONS.map((item) => item.section))];

function PermissionPicker({ selected, onToggle }: { selected: Set<string>; onToggle: (key: string) => void }) {
  const grouped = useMemo(() => sections.map((section) => [section, PERMISSIONS.filter((item) => item.section === section)] as const), []);
  return (
    <div className="access-sections">
      {grouped.map(([section, items]) => (
        <div key={section} className="access-section">
          <strong className="access-section-title">{section}</strong>
          <div className="access-grid">
            {items.map((item: PermissionDef) => (
              <label className="access-item" key={item.key}>
                <input type="checkbox" checked={selected.has(item.key)} onChange={() => onToggle(item.key)} />
                <span><strong>{item.label}</strong><small>{item.key}</small></span>
              </label>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function AccessPage() {
  const { session, can } = useAuth();
  const token = session?.access_token;
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tab, setTab] = useState<'groups' | 'features'>('groups');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Group | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const manage = can('act_manage_permissions');

  function load() {
    void apiFetch<Overview>('/api/access/overview', token)
      .then((data) => { setOverview(data); setError(''); })
      .catch((reason) => setError(reason instanceof Error ? reason.message : 'تعذر تحميل الصلاحيات.'));
  }
  useEffect(load, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  function startEdit(group: Group | null) {
    setEditing(group);
    setName(group?.name || '');
    setDescription(group?.description || '');
    setPicked(new Set(group?.permissions || []));
    setError(''); setNotice('');
  }

  async function saveGroup(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setError('اسم المجموعة مطلوب.');
    setBusy(true); setError('');
    try {
      const body = JSON.stringify({ name: name.trim(), description: description.trim(), permissions: [...picked] });
      const result = editing
        ? await apiFetch<{ message: string }>(`/api/groups/${encodeURIComponent(editing.groupId)}`, token, { method: 'PATCH', body })
        : await apiFetch<{ message: string }>('/api/groups', token, { method: 'POST', body });
      setNotice(result.message); setEditing(null); setName(''); setDescription(''); setPicked(new Set()); load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر حفظ المجموعة.'); }
    finally { setBusy(false); }
  }

  async function setGroupActive(group: Group, isActive: boolean) {
    setBusy(true); setError('');
    try {
      const result = await apiFetch<{ message: string }>(`/api/groups/${encodeURIComponent(group.groupId)}`, token, { method: 'PATCH', body: JSON.stringify({ isActive }) });
      setNotice(result.message); load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر تغيير حالة المجموعة.'); }
    finally { setBusy(false); }
  }

  async function removeGroup(group: Group) {
    if (!window.confirm(`حذف مجموعة «${group.name}»؟ ستُسحب صلاحياتها من ${group.memberCount} حساب فوراً.`)) return;
    setBusy(true); setError('');
    try {
      const result = await apiFetch<{ message: string }>(`/api/groups/${encodeURIComponent(group.groupId)}`, token, { method: 'DELETE' });
      setNotice(result.message); if (editing?.groupId === group.groupId) setEditing(null); load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر حذف المجموعة.'); }
    finally { setBusy(false); }
  }

  async function toggleFeature(def: PermissionDef, enabled: boolean) {
    setBusy(true); setError('');
    try {
      const result = await apiFetch<{ message: string }>(`/api/features/${encodeURIComponent(def.key)}`, token, { method: 'PUT', body: JSON.stringify({ enabled }) });
      setNotice(result.message); load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر تغيير حالة المكون.'); }
    finally { setBusy(false); }
  }

  const disabled = new Set(overview?.disabledFeatures || []);

  return (
    <div className="page-stack">
      <PageHeading eyebrow="التحكم المركزي" title="المجموعات والصلاحيات" description="اجمع الصلاحيات في مجموعات وفعّلها أو افصلها دفعة واحدة، أو أوقف أي صفحة أو عنصر للنظام كامل. التغيير يُطبّق فوراً." action={<button className="button button-outline" onClick={load}><RefreshCw size={16} /> تحديث</button>} />
      {!manage && <Notice title="صلاحية محدودة" tone="warning">عرض فقط؛ إدارة المجموعات والمكونات لمدير النظام.</Notice>}
      {error && <Notice title="تعذر إكمال العملية" tone="danger">{error}</Notice>}
      {notice && <Notice title="تم" tone="success">{notice}</Notice>}
      <div className="segmented segmented-lg" role="tablist">
        <button type="button" className={tab === 'groups' ? 'segmented-on' : ''} onClick={() => setTab('groups')}>مجموعات الصلاحيات</button>
        <button type="button" className={tab === 'features' ? 'segmented-on' : ''} onClick={() => setTab('features')}>المكونات والصفحات</button>
      </div>

      {tab === 'groups' ? (
        <div className="users-layout">
          <Panel title={editing ? `تعديل «${editing.name}»` : 'مجموعة جديدة'} subtitle="اختر عدة صلاحيات مع بعض؛ أعضاء المجموعة يحصلون عليها كلها معاً.">
            {manage ? (
              <form className="form-grid" onSubmit={saveGroup}>
                <FormField label="اسم المجموعة" required><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></FormField>
                <FormField label="وصف مختصر"><input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} /></FormField>
                <PermissionPicker selected={picked} onToggle={(key) => setPicked((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; })} />
                <div className="form-actions">
                  <button className="button button-primary" disabled={busy}>{busy ? 'جاري الحفظ…' : <><Plus size={16} /> {editing ? 'حفظ المجموعة' : 'إنشاء المجموعة'}</>}</button>
                  <span className="form-microcopy">{picked.size} صلاحية مختارة</span>
                  {editing && <button type="button" className="button button-outline" onClick={() => startEdit(null)}>مجموعة جديدة</button>}
                </div>
              </form>
            ) : null}
          </Panel>
          <Panel title="المجموعات الحالية" subtitle="تعطيل المجموعة يسحب صلاحياتها من كل أعضائها فوراً دون حذفها.">
            {!overview ? <LoadingState label="جاري التحميل" /> : overview.groups.length ? (
              <div className="user-list">
                {overview.groups.map((group) => (
                  <article className="user-row" key={group.groupId}>
                    <span className="user-avatar"><KeySquare size={16} /></span>
                    <div className="user-row-main">
                      <strong>{group.name}</strong>
                      <small>{group.description || '—'}</small>
                      <div className="user-row-tags"><span className="status-badge">{group.permissions.length} صلاحية</span><span className="status-badge">{group.memberCount} عضو</span><span className={`status-badge ${group.isActive ? '' : 'status-badge-danger'}`}>{group.isActive ? 'مفعّلة' : 'معطّلة'}</span></div>
                      <small className="access-perm-list">{group.permissions.map((key) => PERMISSIONS.find((p) => p.key === key)?.label || key).join(' · ') || 'بلا صلاحيات'}</small>
                    </div>
                    {manage && <>
                      <button className="button button-small button-outline" onClick={() => startEdit(group)}>تعديل</button>
                      <button className={`button button-small ${group.isActive ? 'button-outline' : 'button-primary'}`} disabled={busy} onClick={() => void setGroupActive(group, !group.isActive)}>{group.isActive ? 'تعطيل' : 'تفعيل'}</button>
                      <button className="button button-small button-danger-outline" disabled={busy} onClick={() => void removeGroup(group)}><Trash2 size={14} /></button>
                    </>}
                  </article>
                ))}
              </div>
            ) : <EmptyState icon={<KeySquare size={22} />} title="لا توجد مجموعات" description="أنشئ أول مجموعة من اليسار." />}
          </Panel>
        </div>
      ) : (
        <Panel title="تشغيل وإيقاف الصفحات والعناصر" subtitle="الإيقاف يخفي الصفحة أو العنصر من النظام كامل ويمنع الوصول إليه للجميع؛ مدير النظام يبقى قادراً على إعادة التفعيل.">
          {!overview ? <LoadingState label="جاري التحميل" /> : (
            <div className="access-sections">
              {sections.map((section) => (
                <div key={section} className="access-section">
                  <strong className="access-section-title">{section}</strong>
                  <div className="access-grid">
                    {PERMISSIONS.filter((item) => item.section === section).map((item) => {
                      const enabled = !disabled.has(item.key);
                      return (
                        <div className="access-item" key={item.key}>
                          <span><strong>{item.label}</strong><small>{item.path ? `${item.path} · ` : ''}{item.locked ? 'صفحة أساسية' : item.key}</small></span>
                          <button type="button" role="switch" aria-checked={enabled} disabled={!manage || busy || item.locked} className={`toggle-switch ${enabled ? 'toggle-on' : ''}`} onClick={() => void toggleFeature(item, !enabled)}><span /></button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}
