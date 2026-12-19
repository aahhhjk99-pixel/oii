import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, BadgeCheck, Clock3, Phone, ShieldAlert, Star, Store, TrendingUp,
} from 'lucide-react';
import {
  Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { PageHeading, Panel, StatCard, Notice, EmptyState, LoadingState, StatusBadge } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, apiFetch, formatNumber } from '../lib/api';
import type { DashboardMetrics, SyncStatus } from '../types';
import { MyDayPanel, MyStatsPanel } from '../components/MyDayPanel';
import { useCan } from '../lib/access';

interface DashboardResponse {
  metrics: DashboardMetrics;
  sync: SyncStatus;
  duplicateTickets: string[];
  unknownArrivalTime: number;
  latestActivity: Array<{ ticketNumber: string; store: string; status: string; stars: number | null; nextAction: string }>;
}

export function DashboardPage() {
  const { session, profile, config } = useAuth();
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    void apiFetch<DashboardResponse>('/api/dashboard', session?.access_token)
      .then((result) => { if (alive) { setData(result); setError(null); } })
      .catch((reason) => { if (alive) setError(reason instanceof ApiError ? reason : new ApiError('تعذر تحميل اللوحة.', 0)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session?.access_token]);

  const m = data?.metrics;
  const disconnected = !data && (error?.code === 'sheets_not_configured' || error?.status === 503);
  const metrics = [
    { label: 'إجمالي التقييمات', value: m ? formatNumber(m.totalReviews) : '—', icon: <Star size={18} />, tone: 'plum' as const, helper: 'من كامل الشيت' },
    { label: 'جديدة', value: m ? formatNumber(m.newReviews) : '—', icon: <TrendingUp size={18} />, tone: 'sky' as const, helper: 'بانتظار بدء المتابعة' },
    { label: 'متأخرة', value: m ? formatNumber(m.overdueReviews) : '—', icon: <Clock3 size={18} />, tone: 'rose' as const, helper: 'تحتاج إجراء' },
    { label: 'مغلقة', value: m ? formatNumber(m.closedReviews) : '—', icon: <BadgeCheck size={18} />, tone: 'mint' as const, helper: m ? `${Math.round(m.closureRate * 100)}٪ من الإجمالي` : 'نسبة الإغلاق' },
    { label: 'عاجلة اليوم', value: m ? formatNumber(m.urgentReviews) : '—', icon: <AlertTriangle size={18} />, tone: 'gold' as const, helper: 'المهلة تقترب' },
    { label: 'بانتظار رد التاجر', value: m ? formatNumber(m.waitingForMerchant) : '—', icon: <Phone size={18} />, tone: 'plum' as const, helper: 'موعد إعادة اتصال' },
  ];

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="مركز العمليات"
        title="لوحة متابعة الجودة"
        description="نظرة يومية على الحالات، المهل، وما يحتاج خطوة منك."
        action={<Link to="/reviews" className="button button-primary">عرض التقييمات <ArrowLeft size={16} /></Link>}
      />

      {loading && <div className="loading-banner"><LoadingState label="جاري تحديث المؤشرات" /></div>}
      {disconnected && (
        <Notice title="بيانات الشيت غير متصلة بعد" tone="warning" action={profile?.role === 'system_admin' ? <Link to="/settings" className="button button-small button-outline">إعداد الربط</Link> : undefined}>
          لن نعرض أرقاماً افتراضية. المزامنة مع Google Sheets تحتاج تفويضاً دائماً للخادم؛ والكتابة إلى الشيت متوقفة افتراضياً.
        </Notice>
      )}
      {error && !disconnected && <Notice title="تعذر تحميل المؤشرات" tone="danger">{error.message}</Notice>}

      <section className="stats-grid" aria-label="المؤشرات الرئيسية">
        {metrics.map((item) => <StatCard key={item.label} {...item} />)}
      </section>

      <div className="dashboard-columns">
        <Panel title="المتاجر الأكثر تكراراً" subtitle="آخر 30 يوماً · من بيانات المصدر كاملة" className="dashboard-chart-panel">
          {m?.repeatedStores?.length ? (
            <div className="chart-wrap">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={m.repeatedStores} layout="vertical" margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--line)" />
                  <XAxis type="number" allowDecimals={false} tick={{ fill: 'var(--text-3)', fontSize: 12 }} />
                  <YAxis type="category" dataKey="store" width={112} tick={{ fill: 'var(--text-2)', fontSize: 12 }} />
                  <Tooltip cursor={{ fill: 'var(--plum-soft)' }} />
                  <Bar dataKey="count" name="عدد التقييمات" fill="var(--plum)" radius={[0, 6, 6, 0]} barSize={22} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState icon={<Store size={24} />} title={disconnected ? 'الرسم يظهر بعد الربط' : 'لا توجد بيانات متاحة'} description="يعرض هذا الرسم المتاجر التي تكرر لديها التقييم خلال 30 يوماً، من دون الاعتماد على صيغ لوحة الشيت." />
          )}
        </Panel>

        <Panel title="حالة المصدر" subtitle="Google Sheets هو المرجع النهائي للتقييمات">
          <div className="source-status-card">
            <div className="source-status-top">
              <span className={`source-status-icon ${data?.sync.status === 'succeeded' ? 'source-ok' : ''}`}><ShieldAlert size={21} /></span>
              <div><strong>ملف متابعة النورس</strong><small>صفحة «التقييمات السيئة»</small></div>
              <StatusBadge value={data?.sync.status === 'succeeded' || data?.sync.status === 'partial' ? 'قراءة مؤكدة' : config?.sheetsReadConfigured ? 'إعداد موجود' : 'غير مربوط'} />
            </div>
            <div className="source-status-meta">
              <div><span>آخر مزامنة ناجحة</span><strong>{data?.sync.lastSuccessAt ? new Date(data.sync.lastSuccessAt).toLocaleString('ar-LY') : '—'}</strong></div>
              <div><span>الصفوف المقبولة</span><strong>{data ? formatNumber(data.sync.rowsAccepted) : '—'}</strong></div>
              <div><span>تذاكر مكررة</span><strong className={data?.duplicateTickets.length ? 'text-danger' : ''}>{data ? formatNumber(data.duplicateTickets.length) : '—'}</strong></div>
            </div>
            {!config?.sheetsReadConfigured && <p className="source-status-note">لم تُضف إعدادات Apps Script إلى الخادم بعد. لم يتم تفعيل كتابة أو تعديل الشيت.</p>}
          </div>
          <div className="legend-line"><span className="legend-dot legend-purple" /> جديد <span className="legend-dot legend-gold" /> مهلة تقترب <span className="legend-dot legend-red" /> متأخر</div>
        </Panel>
      </div>

      <div className="dashboard-columns"><MyDayPanel /><MyStatsPanel /></div>

      <div className="dashboard-lower-grid">
        <Panel title="الحالات التي تحتاج متابعة" subtitle="أولوية اليوم حسب قواعد العمل" action={<Link to="/reviews" className="text-link">كل الحالات <ArrowLeft size={14} /></Link>}>
          {data?.latestActivity?.length ? (
            <div className="priority-list">
              {data.latestActivity.map((item) => (
                <Link to={`/reviews/${encodeURIComponent(item.ticketNumber)}`} className="priority-row" key={item.ticketNumber}>
                  <span className="priority-mark" />
                  <span className="priority-copy"><strong>#{item.ticketNumber} · {item.store || 'متجر غير محدد'}</strong><small>{item.nextAction || 'مراجعة الحالة وتحديد الخطوة التالية'}</small></span>
                  <StatusBadge value={item.status} />
                </Link>
              ))}
            </div>
          ) : (
            <EmptyState icon={<Clock3 size={23} />} title="قائمة المتابعة ستظهر هنا" description="ستُرتب الحالات حسب المهلة والحاجة إلى الاتصال فور توصيل الشيت." />
          )}
        </Panel>
        <Panel title="قواعد ثابتة" subtitle="تذكير سريع أثناء العمل">
          <ul className="rules-list">
            <li><span className="rule-icon rule-icon-purple"><Clock3 size={16} /></span><span><strong>اتصال خلال 24 ساعة</strong><small>يُحسب للتقييمات الجديدة من أول ظهور موثوق.</small></span></li>
            <li><span className="rule-icon rule-icon-gold"><Phone size={16} /></span><span><strong>ثلاث محاولات بأوقات مختلفة</strong><small>توثّق كل محاولة في سجل الاتصالات.</small></span></li>
            <li><span className="rule-icon rule-icon-red"><AlertTriangle size={16} /></span><span><strong>تصعيد الحالات الحساسة</strong><small>تكرار التقييم أو التفكير في إيقاف التعامل.</small></span></li>
          </ul>
        </Panel>
      </div>
    </div>
  );
}
