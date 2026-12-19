import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronRight, Search, SlidersHorizontal, Star } from 'lucide-react';
import { EmptyState, FormField, LoadingState, Notice, PageHeading, StatusBadge } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, apiFetch, formatArabicDate, formatNumber } from '../lib/api';
import { SHEET_LISTS } from '../data/sheetLists';
import type { Review } from '../types';
import { readKept, writeKept } from '../lib/persist';

interface ReviewsResponse {
  items: Review[];
  total: number;
  page: number;
  pageSize: number;
  duplicateTickets: string[];
  rowsBeforeWindow?: number;
  windowStart?: string;
}

const LIST_FILTERS = [
  { key: 'connection', label: 'حالة الاتصال', list: 'connectionStatus' },
  { key: 'reason', label: 'سبب عدم الرضا', list: 'dissatisfactionReason' },
  { key: 'party', label: 'الجهة المسؤولة', list: 'responsibleParty' },
  { key: 'issue', label: 'المشكلة قائمة؟', list: 'issueOngoing' },
  { key: 'action', label: 'الإجراء المتخذ', list: 'actionTaken' },
  { key: 'satisfaction', label: 'الرضا بعد الاتصال', list: 'satisfaction' },
  { key: 'trader', label: 'وضع التاجر', list: 'traderStatus' },
] as const;

const ALL_FILTER_KEYS = ['q', 'status', 'priority', 'from', 'to', ...LIST_FILTERS.map((item) => item.key)] as const;
const SAVED_FILTERS_KEY = 'nawras:savedFilters';
interface SavedFilter { name: string; params: string; }
function loadSaved(): SavedFilter[] { try { const raw = JSON.parse(localStorage.getItem(SAVED_FILTERS_KEY) || '[]'); return Array.isArray(raw) ? raw.filter((item) => item && typeof item.name === 'string' && typeof item.params === 'string').slice(0, 30) : []; } catch { return []; } }

const pageSize = 25;
const FILTERS_MEMORY = 'reviews:params';

export function ReviewsPage() {
  const { session } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const submittedQuery = searchParams.get('q') || '';
  const [query, setQuery] = useState(searchParams.get('q') || '');
  const [status, setStatus] = useState(searchParams.get('status') || '');
  const [listValues, setListValues] = useState<Record<string, string>>(() => Object.fromEntries(
    LIST_FILTERS.map((item) => [item.key, searchParams.get(item.key) || '']),
  ));
  const [priority, setPriority] = useState(searchParams.get('priority') || '');
  const [dateFrom, setDateFrom] = useState(searchParams.get('from') || '');
  const [dateTo, setDateTo] = useState(searchParams.get('to') || '');
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>(() => loadSaved());
  const [showFilters, setShowFilters] = useState(() => LIST_FILTERS.some((item) => searchParams.get(item.key)) || Boolean(searchParams.get('priority') || searchParams.get('from') || searchParams.get('to')));
  const [page, setPage] = useState(Number(searchParams.get('page') || '1'));
  const [result, setResult] = useState<ReviewsResponse | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);

  // Remember the last filters: reopen the same filtered list after closing the browser.
  const restoredRef = useRef(false);
  useEffect(() => {
    const current = searchParams.toString();
    if (!restoredRef.current) {
      restoredRef.current = true;
      if (current === '') {
        const saved = readKept(FILTERS_MEMORY);
        if (saved) {
          const params = new URLSearchParams(saved);
          setQuery(params.get('q') || ''); setStatus(params.get('status') || ''); setPriority(params.get('priority') || '');
          setDateFrom(params.get('from') || ''); setDateTo(params.get('to') || '');
          setListValues(Object.fromEntries(LIST_FILTERS.map((item) => [item.key, params.get(item.key) || ''])));
          setPage(Number(params.get('page') || '1'));
          setSearchParams(params, { replace: true });
          return;
        }
      }
    }
    writeKept(FILTERS_MEMORY, current);
  }, [searchParams, setSearchParams]);

  useEffect(() => { setQuery(submittedQuery); }, [submittedQuery]);
  useEffect(() => { setStatus(searchParams.get('status') || ''); setPage(1); }, [searchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  const [revision, setRevision] = useState(0);
  const silentRef = useRef(false);
  useEffect(() => {
    let alive = true;
    if (!silentRef.current) setLoading(true);
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (submittedQuery.trim()) params.set('q', submittedQuery.trim());
    if (status) params.set('status', status);
    if (priority) params.set('priority', priority);
    if (dateFrom) params.set('from', dateFrom);
    if (dateTo) params.set('to', dateTo);
    LIST_FILTERS.forEach((item) => { if (listValues[item.key]) params.set(item.key, listValues[item.key]); });
    void apiFetch<ReviewsResponse>(`/api/reviews?${params}`, session?.access_token)
      .then((data) => { if (alive) { setResult(data); setError(null); } })
      .catch((reason) => { if (alive) { setResult(null); setError(reason instanceof ApiError ? reason : new ApiError('تعذر تحميل التقييمات.', 0)); } })
      .finally(() => { if (alive) { setLoading(false); silentRef.current = false; } });
    return () => { alive = false; };
  }, [session?.access_token, submittedQuery, status, priority, dateFrom, dateTo, listValues, page, revision]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      silentRef.current = true;
      setRevision((value) => value + 1);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    const next = new URLSearchParams();
    if (query.trim()) next.set('q', query.trim());
    if (status) next.set('status', status);
    if (priority) next.set('priority', priority);
    if (dateFrom) next.set('from', dateFrom);
    if (dateTo) next.set('to', dateTo);
    LIST_FILTERS.forEach((item) => { if (listValues[item.key]) next.set(item.key, listValues[item.key]); });
    setSearchParams(next);
  }

  function persistSaved(next: SavedFilter[]) { setSavedFilters(next); try { localStorage.setItem(SAVED_FILTERS_KEY, JSON.stringify(next)); } catch { /* storage full/blocked */ } }
  function saveCurrentFilters() {
    const name = window.prompt('اسم الفلتر المحفوظ:')?.trim();
    if (!name) return;
    const params = new URLSearchParams(searchParams).toString();
    if (!params) { window.alert('طبّق فلتراً أو بحثاً أولاً.'); return; }
    persistSaved([{ name: name.slice(0, 60), params }, ...savedFilters.filter((item) => item.name !== name)].slice(0, 30));
  }
  function applySaved(saved: SavedFilter) {
    const params = new URLSearchParams(saved.params);
    setSearchParams(params);
    setQuery(params.get('q') || ''); setStatus(params.get('status') || ''); setPriority(params.get('priority') || '');
    setDateFrom(params.get('from') || ''); setDateTo(params.get('to') || '');
    setListValues(Object.fromEntries(LIST_FILTERS.map((item) => [item.key, params.get(item.key) || ''])));
    setPage(Number(params.get('page') || '1'));
  }

  function clearFilters() {
    writeKept(FILTERS_MEMORY, null);
    restoredRef.current = true;
    setQuery('');
    setStatus(''); setPriority(''); setDateFrom(''); setDateTo('');
    setListValues({});
    setPage(1);
    setSearchParams(new URLSearchParams());
  }

  const activeFilterCount = (status ? 1 : 0) + (priority ? 1 : 0) + (dateFrom ? 1 : 0) + (dateTo ? 1 : 0) + LIST_FILTERS.filter((item) => listValues[item.key]).length + (submittedQuery.trim() ? 1 : 0);

  const disconnected = error?.code === 'sheets_not_configured' || error?.status === 503;
  const totalPages = result ? Math.max(1, Math.ceil(result.total / pageSize)) : 1;

  return (
    <div className="page-stack">
      <PageHeading eyebrow="إدارة الحالات" title="التقييمات" description="ابحث برقم التذكرة أو الطلبية أو المتجر، وفلتر بحسب القوائم المسجّلة في الشيت، ثم افتح الحالة المطلوبة." />
      <form className="filter-toolbar" onSubmit={submitSearch}>
        <label className="search-box"><Search size={18} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ابحث برقم التذكرة، الطلبية، المتجر أو الموظف" aria-label="بحث في التقييمات" /></label>
        <FormField label="الحالة">
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">كل الحالات</option>
            {SHEET_LISTS.followupStatus.map((value) => <option key={value} value={value}>{value}</option>)}
            <option value="متأخر">متأخر</option>
            <option value="بانتظار رد التاجر">بانتظار رد التاجر</option>
          </select>
        </FormField>
        <button type="button" className="button button-outline" onClick={() => setShowFilters((current) => !current)}>
          <SlidersHorizontal size={16} /> فلاتر متقدمة{activeFilterCount ? ` (${formatNumber(activeFilterCount)})` : ''}
        </button>
        <button type="submit" className="button">تطبيق</button>
      </form>
      {showFilters && (
        <div className="panel list-filter-panel">
          {savedFilters.length > 0 && (
            <div className="saved-filters">
              <span className="form-microcopy">فلاتر محفوظة:</span>
              {savedFilters.map((saved) => <span className="saved-filter-chip" key={saved.name}><button type="button" onClick={() => applySaved(saved)}>{saved.name}</button><button type="button" aria-label={`حذف ${saved.name}`} onClick={() => persistSaved(savedFilters.filter((item) => item.name !== saved.name))}>×</button></span>)}
            </div>
          )}
          <div className="form-grid">
            <FormField label="الأولوية">
              <select value={priority} onChange={(e) => { setPriority(e.target.value); setPage(1); }}>
                <option value="">الكل</option>
                <option value="عاجل">عاجل</option>
                <option value="عادي">عادي</option>
                <option value="منخفض">منخفض</option>
                <option value="none">بدون أولوية</option>
              </select>
            </FormField>
            <FormField label="تاريخ الإغلاق من"><input type="date" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setPage(1); }} /></FormField>
            <FormField label="تاريخ الإغلاق إلى"><input type="date" value={dateTo} onChange={(e) => { setDateTo(e.target.value); setPage(1); }} /></FormField>
            {LIST_FILTERS.map((item) => (
              <FormField key={item.key} label={item.label}>
                <select value={listValues[item.key] || ''} onChange={(e) => { setListValues((current) => ({ ...current, [item.key]: e.target.value })); setPage(1); }}>
                  <option value="">الكل</option>
                  {SHEET_LISTS[item.list].map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </FormField>
            ))}
          </div>
          <div className="filter-actions"><button type="button" className="button button-small button-outline" onClick={clearFilters}>مسح كل الفلاتر</button>
            <button type="button" className="button button-small" onClick={saveCurrentFilters}>حفظ الفلاتر الحالية</button></div>
        </div>
      )}

      {result?.duplicateTickets?.length ? (
        <Notice title="يوجد تكرار في أرقام التذاكر" tone="danger">لن نفتح تحديثاً لأي تذكرة مكررة. تواصل مع مدير النظام لمراجعة {formatNumber(result.duplicateTickets.length)} رقم تذكرة.</Notice>
      ) : null}
      {error && disconnected && <Notice title="لا يوجد اتصال دائم بالشيت بعد" tone="warning">لم يتم تحميل أي بيانات تجريبية. إعداد Google للخادم غير مكتمل، والكتابة للإنتاج متوقفة.</Notice>}
      {error && !disconnected && <Notice title="تعذر تحميل القائمة" tone="danger">{error.message}</Notice>}

      {loading ? <div className="panel"><LoadingState label="جاري تحميل التقييمات" /></div> : result?.items?.length ? (
        <>
          <div className="reviews-summary"><span>النتائج: <strong>{formatNumber(result.total)}</strong></span><span>الصفحة {formatNumber(page)} من {formatNumber(totalPages)}</span>{result.windowStart ? <span>من تاريخ <strong>{result.windowStart}</strong> إلى الآن</span> : null}</div>
          <div className="review-list">
            {result.items.map((review) => (
              <Link to={`/reviews/${encodeURIComponent(review.ticketNumber)}`} className="review-card" key={review.ticketNumber}>
                <div className="review-card-head">
                  <div className="review-ticket"><span className="review-ticket-label">رقم التذكرة</span><strong dir="ltr">#{review.ticketNumber}</strong></div>
                  <StatusBadge value={review.operationalStatus || review.followupStatus || 'غير محدد'} />
                </div>
                <div className="review-card-main">
                  <div className="review-store"><strong>{review.store || 'متجر غير محدد'}</strong><span>طلبية {review.orderCode || '—'}{review.category ? ` · ${review.category}` : ''}</span></div>
                  <span className="star-rating" aria-label={`التقييم ${review.stars ?? 'غير محدد'} نجوم`}><Star size={15} fill="currentColor" />{review.stars ?? '—'}</span>
                </div>
                <p className="review-subject">{review.ticketSubject || review.category || 'لا يوجد موضوع مسجل'}</p>
                <div className="review-card-foot">
                  <span>{review.dissatisfactionReason || 'لم يسجل سبب عدم الرضا'}</span>
                  <span>{review.contactBefore ? `الاتصال قبل ${formatArabicDate(review.contactBefore)}` : 'وقت الوصول غير معروف'}</span>
                  <span>إغلاق {formatArabicDate(review.closedAt)}</span>
                  <span>دعم: {review.supportEmployee || '—'}</span>
                  {review.contactedBy ? <span>اتصل: {review.contactedBy}</span> : null}
                  {review.responsibleParty ? <span>الجهة: {review.responsibleParty}</span> : null}
                  <span className="review-card-open">التفاصيل <ArrowLeft size={14} /></span>
                </div>
              </Link>
            ))}
          </div>
          <div className="pagination">
            <button className="button button-small button-outline" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}><ChevronRight size={16} /> السابق</button>
            <span>{formatNumber(page)} / {formatNumber(totalPages)}</span>
            <button className="button button-small button-outline" disabled={page >= totalPages} onClick={() => setPage((current) => Math.min(totalPages, current + 1))}>التالي <ArrowLeft size={16} /></button>
          </div>
        </>
      ) : !loading ? (
        <div className="panel"><EmptyState icon={<Star size={25} />} title={disconnected ? 'التقييمات ستظهر بعد ربط المصدر' : 'ما فيش نتائج'} description={disconnected ? 'تظل Google Sheets المصدر الأساسي. لم يتم إنشاء نسخة بديلة أو بيانات شكلية.' : 'جرّب تغيير كلمات البحث أو المرشحات.'} /></div>
      ) : null}
    </div>
  );
}
