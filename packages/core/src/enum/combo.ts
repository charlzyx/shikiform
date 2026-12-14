import { hasOwn } from '../shared/has-own'

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

/**
 * One legal combination. Dimensions are plain keys (`color`, `storage`, …).
 * The table is supplied by the caller. Core has no catalog of its own.
 */
export type ComboRow = Record<string, unknown>

/** One choice for a dimension. `disabled` is set when every matching row is unavailable. */
export interface ComboOption<V = unknown> {
  label: string
  value: V
  disabled?: boolean
}

/**
 * True when at least one row matches every selected dimension.
 * Empty / null selections are ignored.
 */
export function comboMatch(table: readonly ComboRow[], selection: Record<string, unknown>): boolean {
  return table.some((row) => matches(row, selection))
}

/**
 * Distinct values of `dim` among rows that match the other selected dimensions.
 * `disabledWhen` sees the rows that produced one value (sold-out when every row is unavailable).
 */
export function comboOptions<T extends ComboRow>(
  table: readonly T[],
  selection: Record<string, unknown>,
  dim: string,
  options?: { disabledWhen?: (rows: readonly T[]) => boolean },
): ComboOption[] {
  if (isUnsafeKey(dim)) return []
  const others: Record<string, unknown> = Object.create(null)
  for (const [key, value] of Object.entries(selection)) {
    if (key === dim || isUnsafeKey(key)) continue
    others[key] = value
  }
  const groups = new Map<unknown, T[]>()
  for (const row of table) {
    if (!matches(row, others)) continue
    const value = hasOwn(row, dim) ? row[dim] : undefined
    const list = groups.get(value)
    if (list) list.push(row)
    else groups.set(value, [row])
  }
  const out: ComboOption[] = []
  for (const [value, rows] of groups) {
    out.push({
      label: String(value),
      value,
      disabled: options?.disabledWhen?.(rows) ?? false,
    })
  }
  return out
}

function matches(row: ComboRow, selection: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(selection)) {
    if (isUnsafeKey(key) || value == null || value === '') continue
    if (!hasOwn(row, key) || row[key] !== value) return false
  }
  return true
}
