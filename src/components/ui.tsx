import type { ReactNode } from 'react';
import { AlertTriangle, Info, LoaderCircle } from 'lucide-react';

export function PageHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1>{title}</h1>
        {description && <p className="page-description">{description}</p>}
      </div>
      {action && <div className="page-heading-action">{action}</div>}
    </div>
  );
}

export function Panel({
  title,
  subtitle,
  action,
  children,
  className = '',
}: {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel ${className}`}>
      {(title || subtitle || action) && (
        <div className="panel-heading">
          <div>
            {title && <h2>{title}</h2>}
            {subtitle && <p>{subtitle}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function StatCard({
  label,
  value,
  helper,
  icon,
  tone = 'plum',
}: {
  label: string;
  value: string | number;
  helper?: string;
  icon: ReactNode;
  tone?: 'plum' | 'gold' | 'mint' | 'rose' | 'sky';
}) {
  return (
    <article className={`stat-card tone-${tone}`}>
      <div className="stat-card-top">
        <span className="stat-icon">{icon}</span>
        <span className="stat-label">{label}</span>
      </div>
      <strong className="stat-value">{value}</strong>
      {helper && <span className="stat-helper">{helper}</span>}
    </article>
  );
}

export function Notice({
  title,
  children,
  tone = 'info',
  action,
}: {
  title: string;
  children: ReactNode;
  tone?: 'info' | 'warning' | 'success' | 'danger';
  action?: ReactNode;
}) {
  const Icon = tone === 'warning' || tone === 'danger' ? AlertTriangle : Info;
  return (
    <div className={`notice notice-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="notice-icon"><Icon size={18} /></span>
      <div className="notice-copy">
        <strong>{title}</strong>
        <div>{children}</div>
      </div>
      {action && <div className="notice-action">{action}</div>}
    </div>
  );
}

export function LoadingState({ label = 'جاري التحميل' }: { label?: string }) {
  return (
    <div className="loading-state" role="status" aria-live="polite">
      <LoaderCircle className="spin" size={20} />
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon && <div className="empty-state-icon">{icon}</div>}
      <h3>{title}</h3>
      <p>{description}</p>
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}

export function FormField({
  label,
  children,
  hint,
  required,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
  required?: boolean;
}) {
  return (
    <label className="form-field">
      <span className="form-label">{label}{required && <b aria-hidden="true"> *</b>}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function StatusBadge({ value, tone }: { value: string; tone?: string }) {
  const resolved = tone || statusTone(value);
  return <span className={`status-badge status-${resolved}`}>{value}</span>;
}

function statusTone(value: string): string {
  if (value.includes('مغلق') || value.includes('تم الرد') || value.includes('نجاح')) return 'success';
  if (value.includes('متأخر') || value.includes('مشكلة') || value.includes('فشل')) return 'danger';
  if (value.includes('انتظار') || value.includes('مستعجل') || value.includes('يفكّر')) return 'warning';
  if (value.includes('جديد') || value.includes('متابعة')) return 'plum';
  return 'neutral';
}
