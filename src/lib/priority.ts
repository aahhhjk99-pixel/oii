export const PRIORITY_OPTIONS = ['عاجل', 'عادي', 'منخفض'] as const;
export type Priority = (typeof PRIORITY_OPTIONS)[number];

export function priorityClass(value: string | null | undefined): string {
  if (value === 'عاجل') return 'priority-urgent';
  if (!value) return '';
  return '';
}
