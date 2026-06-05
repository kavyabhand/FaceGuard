export type SqlRows<T> =
  | T[]
  | {
      _array?: T[];
      length: number;
      item?: (idx: number) => T;
    }
  | null
  | undefined;

export function normalizeRows<T>(rows: SqlRows<T>): T[] {
  if (!rows) {
    return [];
  }

  if (Array.isArray(rows)) {
    return rows;
  }

  if (Array.isArray(rows._array)) {
    return rows._array;
  }

  if (typeof rows.item === 'function') {
    return Array.from({ length: rows.length }, (_, index) => rows.item!(index));
  }

  return [];
}
