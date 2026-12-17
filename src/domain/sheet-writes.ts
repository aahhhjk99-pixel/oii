export const FOLLOWUP_COLUMNS = {
  contactedAt: "K",
  connectionStatus: "L",
  dissatisfactionReason: "M",
  responsibleParty: "N",
  issueOngoing: "O",
  actionTaken: "P",
  postCallSatisfaction: "Q",
  traderStatus: "R",
  traderNotes: "S",
  followupStatus: "T",
  contactedBy: "U",
} as const;

export type FollowupField = keyof typeof FOLLOWUP_COLUMNS;
export type CellValue = string | number | boolean | null;
export type FollowupCellChanges = Partial<Record<FollowupField, CellValue | undefined>>;

export interface CellUpdate {
  field: FollowupField;
  column: (typeof FOLLOWUP_COLUMNS)[FollowupField];
  value: CellValue;
}

export interface PartialCellRange {
  startColumn: string;
  endColumn: string;
  /** One row of values spanning only these contiguous, explicitly changed cells. */
  values: CellValue[];
}

const ORDERED_FIELDS = Object.keys(FOLLOWUP_COLUMNS) as FollowupField[];

const compensationPromisePatterns = [
  /(?:أوعدك|أعدك|وعدك|وعدناك|نضمن\s*لك|أضمن\s*لك|نضمنلك)/iu,
  /(?:سنعوضك|سنتم\s*تعويضك|سيتم\s*تعويضك|حنعوضك|حنعوضلك|هنعوضك|نعوضك|نعوضلك|تعويض\s*(?:لك|إلك))/iu,
  /(?:سنخصم\s*لك|سنخصم\s*منك|حنخصملك|حنخصم\s*لك|هنخصملك|نخصم\s*لك|خصم\s*لك)/iu,
  /(?:سنعطيك|حنعطيك|هنعطيك)\s*(?:مبلغ|فلوس|مال)/iu,
  /\b(?:I promise|we promise|we will|we can|guarantee)\b.{0,45}\b(?:compensat\w*|refund\w*|discount\w*|pay you|money)\b/iu,
];

export function containsCompensationPromise(text: string): boolean {
  return compensationPromisePatterns.some((pattern) => pattern.test(text));
}

/** Build a minimal allow-listed patch; no ticket or row index is accepted as a write target here. */
export function buildCellUpdates(changes: Record<string, unknown>): CellUpdate[] {
  const allowed = new Set<string>(ORDERED_FIELDS);
  const unknownFields = Object.keys(changes).filter((field) => !allowed.has(field));
  if (unknownFields.length > 0) {
    throw new Error(`حقل متابعة غير مسموح: ${unknownFields.join(", ")}`);
  }

  const updates: CellUpdate[] = [];
  for (const field of ORDERED_FIELDS) {
    if (!Object.hasOwn(changes, field) || changes[field] === undefined) continue;
    const value = changes[field];
    if (value !== null && !["string", "number", "boolean"].includes(typeof value)) {
      throw new Error(`قيمة غير مدعومة للحقل ${field}`);
    }
    if (typeof value === "string" && containsCompensationPromise(value)) {
      throw new Error("يُمنع وعد التاجر بتعويض أو خصم أو مبلغ مالي");
    }
    updates.push({ field, column: FOLLOWUP_COLUMNS[field], value: value as CellValue });
  }
  if (updates.length === 0) throw new Error("لا توجد خلايا متابعة محددة للتحديث");
  return updates;
}

/** Merge adjacent changed columns only; gaps are never filled with values from a stale row. */
export function groupContiguousCellUpdates(updates: readonly CellUpdate[]): PartialCellRange[] {
  const order = new Map(ORDERED_FIELDS.map((field, index) => [FOLLOWUP_COLUMNS[field], index + 10]));
  const sorted = [...updates].sort((a, b) => (order.get(a.column) ?? 0) - (order.get(b.column) ?? 0));
  const seen = new Set<string>();
  for (const update of sorted) {
    if (!Object.hasOwn(FOLLOWUP_COLUMNS, update.field) || FOLLOWUP_COLUMNS[update.field] !== update.column) {
      throw new Error("نطاق خلية خارج أعمدة المتابعة K:U");
    }
    if (seen.has(update.column)) throw new Error(`تكرار تحديث العمود ${update.column}`);
    seen.add(update.column);
  }

  const ranges: PartialCellRange[] = [];
  let current: PartialCellRange | null = null;
  let previousIndex: number | null = null;

  for (const update of sorted) {
    const index = order.get(update.column)!;
    if (current === null || previousIndex === null || index !== previousIndex + 1) {
      current = { startColumn: update.column, endColumn: update.column, values: [update.value] };
      ranges.push(current);
    } else {
      current.endColumn = update.column;
      current.values.push(update.value);
    }
    previousIndex = index;
  }
  return ranges;
}
