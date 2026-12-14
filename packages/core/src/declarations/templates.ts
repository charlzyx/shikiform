import type { EnumBinding, EnumOption } from '../enum/enum-source'
import { arrayIndex } from '../shared/dense-array'
import { hasOwn } from '../shared/has-own'
import { FLAG_NAMES, type FlagName } from '../state/flags'
import type { FieldModel, UiKey } from '../state/field-model'
import type { FieldSpec } from '../types'
import { normalizeRules, type Rule, type RulesInput } from '../validation/rules'

export const JSX_LEASE = Symbol.for('shikiform.jsxLease')

export interface JsxLeaseToken {
  readonly path: string
}

export interface JsxLease extends JsxLeaseToken {
  readonly [JSX_LEASE]: true
  readonly field: FieldModel
  rules?: Rule[]
  required?: boolean
  flags: Partial<Record<FlagName, boolean>>
}

export function createJsxLease(field: FieldModel): JsxLease {
  return { [JSX_LEASE]: true, field, get path() { return field.path }, flags: {} }
}

export function isJsxLease(value: unknown): value is JsxLease {
  return !!value && typeof value === 'object' && (value as JsxLease)[JSX_LEASE] === true
}

export function leaseHasState(lease: JsxLease): boolean {
  if (lease.rules !== undefined || lease.required !== undefined) return true
  for (const name of FLAG_NAMES) if (lease.flags[name] !== undefined) return true
  return false
}

export function reduceJsxLeases(list: readonly JsxLease[]): {
  rules?: Rule[]
  required?: boolean
  flags: Record<FlagName, boolean | undefined>
} {
  let rules: Rule[] | undefined
  let required: boolean | undefined
  for (let i = list.length - 1; i >= 0; i--) {
    if (rules === undefined && list[i]!.rules !== undefined) rules = list[i]!.rules
    if (required === undefined && list[i]!.required !== undefined) required = list[i]!.required
    if (rules !== undefined && required !== undefined) break
  }
  const flags = {} as Record<FlagName, boolean | undefined>
  for (const name of FLAG_NAMES) {
    let val: boolean | undefined
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]!.flags[name] !== undefined) {
        val = list[i]!.flags[name]
        break
      }
    }
    flags[name] = val
  }
  return { rules, required, flags }
}

export interface TemplateEntry {
  pattern: string
  spec: FieldSpec
  wildcards: number
  order: number
  /** Single `*` with no numeric literal prefix segments → incremental O(Δ) length tracking. */
  single?: { prefixParts: string[]; prefix: string; suffix: string; lastLen: number }
  /** Multi-wildcard or indexed-prefix templates track their live expanded paths. */
  livePaths?: Set<string>
  initialized: boolean
  /** Models that already received this template entry. */
  applied: WeakSet<FieldModel>
  /** Cached normalized rules / UI / enum for this template spec. */
  rules?: Rule[]
  ui?: Partial<Record<UiKey, unknown>>
  uiKeys?: UiKey[]
  enumReady?: boolean
  enumBinding?: EnumBinding
  enumOptions?: EnumOption[]
}

/** `rows.*.name` has a `*` segment. */
export function isTemplatePath(path: string): boolean {
  return path.split('.').some((segment) => segment === '*')
}

/** `rows.*.name` matches `rows.3.name` (a `*` matches one numeric segment). */
export function templateMatches(pattern: string, path: string): boolean {
  const expected = pattern.split('.')
  const actual = path.split('.')
  if (expected.length !== actual.length) return false
  for (let i = 0; i < expected.length; i++) {
    if (expected[i] === '*') {
      if (!/^\d+$/.test(actual[i] ?? '')) return false
    } else if (expected[i] !== actual[i]) return false
  }
  return true
}

function stepSegment(node: unknown, seg: string): unknown {
  if (node == null || typeof node !== 'object') return undefined
  if (Array.isArray(node) && arrayIndex(seg) === undefined) return undefined
  return hasOwn(node, seg) ? (node as Record<string, unknown>)[seg] : undefined
}

/** Expand `rows.*.name` against the current values. Missing arrays produce no paths. */
export function expandTemplate(pattern: string, root: unknown): string[] {
  const parts = pattern.split('.')
  const out: string[] = []
  const walk = (node: unknown, index: number, acc: string[]) => {
    if (index === parts.length) {
      out.push(acc.join('.'))
      return
    }
    const segment = parts[index]!
    if (segment === '*') {
      if (!Array.isArray(node)) return
      for (let i = 0; i < node.length; i++) walk(node[i], index + 1, [...acc, String(i)])
      return
    }
    walk(stepSegment(node, segment), index + 1, [...acc, segment])
  }
  walk(root, 0, [])
  return out
}

export function createTemplateEntry(pattern: string, spec: FieldSpec, order: number, prev?: TemplateEntry): TemplateEntry {
  const parts = pattern.split('.')
  let starIndex = -1
  let starCount = 0
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '*') {
      starIndex = i
      starCount++
    }
  }
  const prefixParts = starCount === 1 ? parts.slice(0, starIndex) : []
  const hasNumericPrefix = prefixParts.some((seg) => /^\d+$/.test(seg))
  const single =
    starCount === 1 && !hasNumericPrefix
      ? {
          prefixParts,
          prefix: prefixParts.join('.'),
          suffix: parts.slice(starIndex + 1).join('.'),
          lastLen: prev?.single?.lastLen ?? 0,
        }
      : undefined
  return {
    pattern,
    spec,
    wildcards: starCount,
    order,
    single,
    livePaths: single ? undefined : (prev?.livePaths ?? new Set()),
    initialized: false,
    applied: new WeakSet(),
  }
}

/** Least-specific first (more `*`, shorter pattern, earlier registration) so more-specific templates win on top. */
export function compareTemplateSpecificity(a: TemplateEntry, b: TemplateEntry): number {
  if (a.wildcards !== b.wildcards) return b.wildcards - a.wildcards
  if (a.pattern.length !== b.pattern.length) return a.pattern.length - b.pattern.length
  return a.order - b.order
}

export function arrayLengthAt(root: unknown, parts: readonly string[]): number {
  let node: unknown = root
  for (const seg of parts) {
    node = stepSegment(node, seg)
    if (node === undefined) return 0
  }
  return Array.isArray(node) ? node.length : 0
}

export function singlePath(single: NonNullable<TemplateEntry['single']>, index: number): string {
  const head = single.prefix ? `${single.prefix}.${index}` : String(index)
  return single.suffix ? `${head}.${single.suffix}` : head
}

export function shallowSame(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const ak = Object.keys(a)
  return ak.length === Object.keys(b).length && ak.every((k) => Object.is((a as any)[k], (b as any)[k]))
}

/** Rules a declaration contributes, or `undefined` when it names none. `validator` / `warning` append. */
export function rulesFromSpec(
  spec: { rules?: RulesInput; validator?: Rule['validator']; warning?: Rule['validator'] },
  existing: Rule[],
  where?: string,
): Rule[] | undefined {
  if (spec.rules === undefined && !spec.validator && !spec.warning) return undefined
  const rules = spec.rules !== undefined ? normalizeRules(spec.rules, where) : existing.filter((rule) => !rule.validator)
  if (spec.validator) rules.push({ validator: spec.validator })
  if (spec.warning) rules.push({ validator: spec.warning, level: 'warning' })
  return rules
}
