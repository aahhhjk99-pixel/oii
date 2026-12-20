import { ToggleSwitch } from './ToggleSwitch';
export const NOTIFICATION_TYPE_OPTIONS: Array<{ type: string; label: string }> = [
  { type: 'new_review', label: 'تقييم سلبي جديد' },
  { type: 'followup_overdue', label: 'تجاوز مهلة 24 ساعة' },
  { type: 'call_due', label: 'مواعيد الاتصال وتذكير الساعة' },
  { type: 'callback_due', label: 'مواعيد إعادة الاتصال' },
  { type: 'call_exhausted', label: 'استنفاد المحاولات الثلاث' },
  { type: 'assignment', label: 'إسناد تذكرة لي' },
  { type: 'merchant_at_risk', label: 'التاجر يفكّر يوقف التعامل' },
  { type: 'repeat_store_issue', label: 'تكرار تقييمات لمتجر' },
  { type: 'priority_changed', label: 'تغيير الأولوية (عاجل)' },
  { type: 'note_added', label: 'ملاحظة داخلية جديدة' },
  { type: 'call_update', label: 'تحديث اتصال' },
  { type: 'daily_digest', label: 'الملخص الصباحي للمدراء' },
  { type: 'daily_brief', label: 'مهام الموظف لليوم' },
  { type: 'weekly_report', label: 'التقرير الأسبوعي' },
  { type: 'sheet_edit_detected', label: 'تعديل يدوي في الشيت' },
  { type: 'login_alert', label: 'دخول جديد' },
  { type: 'manual', label: 'رسائل الإدارة' },
  { type: 'sync_failed', label: 'فشل المزامنة' },
];

export function NotificationTypesPicker({ muted, disabled, onChange }: { muted: string[]; disabled?: boolean; onChange: (next: string[]) => void }) {
  return (
    <div className="perm-rows perm-rows-modal notify-grid">
      {NOTIFICATION_TYPE_OPTIONS.map((item) => {
        const enabled = !muted.includes(item.type);
        return (
          <div className={`perm-row ${enabled ? 'perm-row-on' : ''}`} key={item.type} onClick={() => { if (!disabled) onChange(enabled ? [...muted, item.type] : muted.filter((type) => type !== item.type)); }}>
            <span className="perm-row-text"><strong>{item.label}</strong><small>{enabled ? 'يصل إشعار' : 'مكتوم'}</small></span>
            <ToggleSwitch checked={enabled} disabled={disabled} onChange={(value) => onChange(value ? muted.filter((type) => type !== item.type) : [...muted, item.type])} label={item.label} />
          </div>
        );
      })}
    </div>
  );
}
