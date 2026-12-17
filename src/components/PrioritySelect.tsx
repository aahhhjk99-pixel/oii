import { PRIORITY_OPTIONS } from '../lib/priority';

export function PrioritySelect({ value, suggested, disabled, onChange, ariaLabel = 'الأولوية' }: {
  value: string | null | undefined;
  suggested?: string | null;
  disabled?: boolean;
  onChange: (value: string | null) => void;
  ariaLabel?: string;
}) {
  const effective = value || suggested || '';
  return (
    <select
      className={`priority-select ${effective === 'عاجل' ? 'priority-urgent' : ''} ${!value && suggested ? 'priority-suggest' : ''}`}
      value={value || ''}
      disabled={disabled}
      aria-label={ariaLabel}
      title={!value && suggested ? `مقترحة تلقائياً: ${suggested}` : 'الأولوية'}
      onChange={(event) => onChange(event.target.value || null)}
    >
      <option value="">{suggested ? `تلقائي (${suggested})` : 'أولوية…'}</option>
      {PRIORITY_OPTIONS.map((option) => <option key={option} value={option}>{option}</option>)}
    </select>
  );
}
