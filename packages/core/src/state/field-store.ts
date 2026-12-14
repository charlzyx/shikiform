import { copyData } from '../draft/plain-clone'
import type { EnumOption } from '../enum/enum-source'
import { appendValueKey, getAt, parentPath, pathSegments } from '../shared/path'
import { acceptsValidation as pathAcceptsValidation, effectiveFlag, FLAG_NAMES, ownFlag, type FlagName } from './flags'
import { createFieldModel, type FieldModel } from './field-model'

function safeParent(path: string): string | null {
  if (!path || !path.includes('[')) return parentPath(path)
  const segs = pathSegments(path)
  return segs.length <= 1 ? null : segs.slice(0, -1).reduce((a, s) => (s === '' ? a + '[""]' : appendValueKey(a, s)), '')
}

/** Compare the values accepted by optionIncludes. An absent list imposes no restriction. */
function sameEnumMembership(before: EnumOption[] | undefined, after: EnumOption[] | undefined): boolean {
  if (!before || !after) return before === after
  const enabled = new Set<unknown>()
  before.forEach(({ value, disabled }) => {
    if (!disabled && !Number.isNaN(value)) enabled.add(value)
  })
  const next = new Set<unknown>()
  after.forEach(({ value, disabled }) => {
    if (!disabled && !Number.isNaN(value)) next.add(value)
  })
  return enabled.size === next.size && [...next].every((value) => enabled.has(value))
}

/** Models an array / tree change dropped, and the ones it re-keyed (with their previous path). */
export interface ReindexResult {
  dropped: FieldModel[]
  moved: { from: string; model: FieldModel }[]
}

/**
 * The form's state: current values, form-level flags, and the field-model map.
 * Pure data plus inherited flag reads (`visible`, `disabled`, `readOnly`, `omit`). It does not notify or schedule.
 */
export class FieldStore<T = any> {
  values: T
  /** Baseline for `reset` and `dirty`. Replaced by `reset(values)` / `setInitialValues`. */
  initial: T
  /** Sticky form-level flag: a user edit happened since the last `reset`. `dirty` is derived (see `form-engine.ts`). */
  edited = false
  submitting = false
  submitCount = 0
  validating = false
  enumVersion = 0
  validationVersion = 0
  skipVersion = 0
  externalErrorCount = 0
  readonly fields = new Map<string, FieldModel>()
  /** Paths that have at least one descendant field. Used to skip a full scan when a leaf flag changes. */
  readonly parents = new Set<string>()
  /** Called once after a model is created. Declarations use it to revive a dormant declaration. */
  onCreate?: (path: string) => void
  private _onReindex?: (result: ReindexResult, oldIds: ReadonlyMap<string, string>, newIds: ReadonlyMap<string, string>) => void
  /** Called with the models an array / tree change dropped or moved, before the new value is written. */
  get onReindex(): ((result: ReindexResult, oldIds: ReadonlyMap<string, string>, newIds: ReadonlyMap<string, string>) => void) | undefined {
    return this._onReindex
  }
  set onReindex(fn: ((result: ReindexResult, oldIds: ReadonlyMap<string, string>, newIds: ReadonlyMap<string, string>) => void) | undefined) {
    this._onReindex = fn && ((result, oldIds, newIds) => {
      fn(result, oldIds, newIds)
      if (result.dropped.length && oldIds.size > newIds.size) {
        const live = new Set(newIds.values())
        const vacated = [...oldIds.values()].filter((p) => !live.has(p))
        if (vacated.length) {
          for (const model of result.dropped) {
            for (let cur = safeParent(model.path); cur; cur = safeParent(cur)) {
              if (vacated.some((v) => cur === v || cur!.startsWith(v + '.') || cur!.startsWith(v + '['))) this.parents.delete(cur)
              else break
            }
          }
        }
      }
      for (const { model } of result.moved) this.recordParents(model.path)
    })
  }
  /** Called with the row id → path maps of an array / tree change (named UI nodes follow their rows). */
  onReindexIds?: (oldIds: ReadonlyMap<string, string>, newIds: ReadonlyMap<string, string>) => void
  /** Called after an array / tree change wrote its new value. */
  onRestructure?: () => void

  constructor(initialValues: T) {
    this.initial = copyData(initialValues)
    this.values = copyData(this.initial)
  }

  get(path: string): FieldModel | undefined {
    return this.fields.get(path)
  }

  setRequired(field: FieldModel, required: boolean): boolean {
    if (field.required === required) return false
    field.required = required
    this.validationVersion++
    return true
  }

  setEnumOptions(field: FieldModel, options: EnumOption[] | undefined): void {
    const prev = field.enumOptions
    field.enumOptions = options
    if (!sameEnumMembership(prev, options)) this.enumVersion += 1
  }

  markComputed(path: string): void {
    const field = this.ensure(path)
    if (field.computed) return
    field.computed = true
    this.skipVersion += 1
  }

  setExternalErrors(field: FieldModel, messages: string[]): void {
    const had = field.externalErrors.length > 0
    field.externalErrors = messages
    if (had !== (messages.length > 0)) {
      this.externalErrorCount = Math.max(0, this.externalErrorCount + (had ? -1 : 1))
    }
  }

  drop(path: string, field: FieldModel): void {
    if (field.computed || this.own(path, 'omit') === true) this.skipVersion += 1
    if (field.externalErrors.length) this.externalErrorCount = Math.max(0, this.externalErrorCount - 1)
    this.setEnumOptions(field, undefined)
    this.fields.delete(path)
  }

  /** Record all ancestor paths of `path` so parent-level flag/replacement/dirty checks visit it. */
  recordParents(path: string): void {
    for (let cursor = safeParent(path); cursor; cursor = safeParent(cursor)) {
      this.parents.add(cursor)
    }
  }

  /** The model at `path`, created on first touch. */
  ensure(path: string): FieldModel {
    let field = this.fields.get(path)
    if (!field) {
      field = createFieldModel(path)
      this.fields.set(path, field)
      this.recordParents(path)
      this.onCreate?.(path)
    }
    return field
  }

  getValue(path: string): unknown {
    return getAt(this.values, path)
  }

  arrayOf(path: string): any[] {
    const value = getAt(this.values, path)
    return Array.isArray(value) ? value : []
  }

  /**
   * Effective flag. `visible` / `disabled` / `readOnly` inherit (OR, explicit `false` exits).
   * `omit` inherits too: any ancestor `true` wins, and a child `false` does not opt back in.
   */
  effective(path: string, name: FlagName): boolean {
    return effectiveFlag(this, path, name)
  }

  /** This node's own flag before inheritance. `undefined` means the node did not set it. */
  own(path: string, name: FlagName): boolean | undefined {
    return ownFlag(this.fields.get(path), name)
  }

  /** `visible && !disabled && !readOnly`. Anything else skips validation and its errors are cleared. */
  acceptsValidation(path: string): boolean {
    return pathAcceptsValidation(this, path)
  }

  /** Paths equal to `path` or below it. */
  isUnder(fieldPath: string, path: string): boolean {
    return !path || fieldPath === path || fieldPath.startsWith(path + '.') || fieldPath.startsWith(path + '[')
  }

  /**
   * Drop ephemeral field models under a deleted object key. Statically declared, mounted, templated,
   * effect-owned, or error-carrying models are retained. Returns paths whose version caches may be reclaimed.
   */
  pruneDropped(path: string): string[] {
    if (!path) return []
    const pruned: string[] = []
    const self = this.fields.get(path)
    let keptSelf = false
    if (!self) {
      pruned.push(path)
    } else if (isPrunableField(self)) {
      this.fields.delete(path)
      pruned.push(path)
    } else {
      keptSelf = true
    }
    if (!this.parents.has(path)) {
      if (keptSelf) this.recordParents(path)
      return pruned
    }
    const dot = path + '.'
    const bracket = path + '['
    const kept: string[] = []
    for (const [fieldPath, field] of [...this.fields]) {
      if (!fieldPath.startsWith(dot) && !fieldPath.startsWith(bracket)) continue
      if (isPrunableField(field)) {
        this.fields.delete(fieldPath)
        pruned.push(fieldPath)
      } else {
        kept.push(fieldPath)
      }
    }
    for (const p of [...this.parents]) {
      if (p === path || p.startsWith(dot) || p.startsWith(bracket)) this.parents.delete(p)
    }
    if (keptSelf) this.recordParents(path)
    for (const keptPath of kept) this.recordParents(keptPath)
    return pruned
  }
}

function isPrunableField(field: FieldModel): boolean {
  if (!field.path) return false
  if (
    field.declaration !== undefined ||
    field.declaredRules !== undefined ||
    field.declaredRequired !== undefined ||
    field.jsxActive ||
    field.jsxRules !== undefined ||
    field.jsxRequired !== undefined ||
    field.jsxEnum !== undefined ||
    field.templateApplied ||
    field.rulesFromEffect ||
    field.requiredFromEffect ||
    field.enumFromEffect ||
    field.computed ||
    field.uiDeclared !== undefined ||
    field.uiEffect !== undefined ||
    field.triggers !== undefined ||
    field.asyncDebounceMs !== undefined ||
    field.enumOptions !== undefined ||
    field.enumLoading ||
    field.validating ||
    field.warningValidating ||
    field.errors.length > 0 ||
    field.warnings.length > 0 ||
    field.schemaErrors.length > 0 ||
    field.externalErrors.length > 0
  ) return false
  for (const name of FLAG_NAMES) {
    const slot = field.flags[name]
    if (slot.declared !== undefined || slot.jsx !== undefined || slot.fromEffect) return false
  }
  return true
}

