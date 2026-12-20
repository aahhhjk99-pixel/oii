export const WRITABLE_SHEET_COLUMNS = [
  'A', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J',
  'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U',
] as const;

export type WritableSheetColumn = (typeof WRITABLE_SHEET_COLUMNS)[number];

/** Source columns editable through a dedicated cell editor; follow-up K:U has its own workflow. */
export const GENERAL_CELL_COLUMNS = ['A', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;
export type GeneralCellColumn = (typeof GENERAL_CELL_COLUMNS)[number];

export const SHEET_COLUMN_LABELS: Record<WritableSheetColumn, string> = {
  A: 'تاريخ الإغلاق',
  C: 'كود الطلبية',
  D: 'المتجر',
  E: 'التصنيف',
  F: 'موضوع التذكرة',
  G: 'موظف الدعم اللي قفلها',
  H: 'التقييم (نجوم)',
  I: 'تقييمات سيئة للمتجر خلال 30 يوم',
  J: 'الاتصال قبل',
  K: 'تاريخ ووقت الاتصال',
  L: 'حالة الاتصال',
  M: 'سبب عدم الرضا',
  N: 'الجهة المسؤولة',
  O: 'المشكلة قائمة؟',
  P: 'الإجراء المتخذ',
  Q: 'الرضا بعد الاتصال',
  R: 'وضع التاجر',
  S: 'ملاحظات التاجر (بكلامه)',
  T: 'الحالة',
  U: 'الموظف اللي اتصل',
};

const writableSet = new Set<string>(WRITABLE_SHEET_COLUMNS);
const generalSet = new Set<string>(GENERAL_CELL_COLUMNS);

export function isValidIsoUtcDateTime(value: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return false;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return false;
  const normalizedMilliseconds = match[3] ? (match[3] + '00').slice(0, 3) : '000';
  const roundTrip = new Date(timestamp).toISOString();
  return roundTrip.slice(0, 19) === `${match[1]}T${match[2]}`
    && roundTrip.slice(20, 23) === normalizedMilliseconds;
}

export function isWritableSheetColumn(value: string): value is WritableSheetColumn {
  return writableSet.has(value);
}

export function isGeneralCellColumn(value: string): value is GeneralCellColumn {
  return generalSet.has(value);
}

/** The server supplies role and grants from trusted database state; formula cells are always removed. */
export function effectiveWritableColumns(
  role: string,
  grantedColumns: readonly string[],
  formulaColumns: readonly string[] = [],
): WritableSheetColumn[] {
  const grants = new Set(grantedColumns);
  const formulas = new Set(formulaColumns);
  return WRITABLE_SHEET_COLUMNS.filter((column) =>
    !formulas.has(column) && (role === 'system_admin' || grants.has(column)));
}

export function validateGeneralCellChanges(
  changes: Record<string, unknown>,
): Array<{ column: GeneralCellColumn; value: string | number | null }> {
  const keys = Object.keys(changes);
  if (keys.length === 0 || keys.some((column) => !generalSet.has(column))) {
    throw new Error('يُسمح هنا بتعديل الأعمدة الأصلية A وC:J فقط.');
  }
  return keys.sort((left, right) => GENERAL_CELL_COLUMNS.indexOf(left as GeneralCellColumn)
    - GENERAL_CELL_COLUMNS.indexOf(right as GeneralCellColumn))
    .map((column) => {
      const value = changes[column];
      if (value !== null && typeof value !== 'string' && typeof value !== 'number') {
        throw new Error(`قيمة العمود ${column} غير صالحة.`);
      }
      if (typeof value === 'string' && value.length > 3000) {
        throw new Error(`قيمة العمود ${column} تتجاوز الحد المسموح.`);
      }
      if (typeof value === 'string' && /^\s*=/.test(value)) {
        throw new Error(`قيمة العمود ${column} لا تقبل صيغة.`);
      }
      if ((column === 'A' || column === 'J') && value !== null && value !== '') {
        const validDate = typeof value === 'string' && isValidIsoUtcDateTime(value);
        if (!validDate) throw new Error(`العمود ${column} يتطلب تاريخاً صالحاً بصيغة UTC.`);
      }
      if (typeof value === 'number' && column !== 'H' && column !== 'I') {
        throw new Error(`العمود ${column} لا يقبل قيمة رقمية مباشرة.`);
      }
      if (column === 'H' || column === 'I') {
        if (value === null || value === '') return { column: column as GeneralCellColumn, value: null };
        const number = typeof value === 'number' ? value : Number(value);
        const valid = column === 'H'
          ? Number.isInteger(number) && number >= 1 && number <= 5
          : Number.isInteger(number) && number >= 0 && number <= 1_000_000_000;
        if (!valid) throw new Error(column === 'H' ? 'التقييم يجب أن يكون عدداً صحيحاً من 1 إلى 5.' : 'عدد التقييمات يجب أن يكون عدداً صحيحاً غير سالب.');
        return { column: column as GeneralCellColumn, value: number };
      }
      return { column: column as GeneralCellColumn, value: value === '' ? null : value as string | null };
    });
}
