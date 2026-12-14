import type { Declarations } from '../declarations/declarations'
import { copyData } from '../draft/plain-clone'
import { guardReactionAction, isWatchRunner, type Scheduler } from '../effects/scheduler'
import { deepEqual, differsExcept } from '../shared/equal'
import { arrayIndex } from '../shared/dense-array'
import { hasOwn } from '../shared/has-own'
import { deleteAt, getAt, joinPath, normalizePath, parentPath, selfAndAncestors, setAt } from '../shared/path'
import { resetRowIds } from '../shared/reset-row-paths'
import type { FieldStore } from '../state/field-store'
import type { Notifier } from '../state/notifier'
import type { ArrayOps } from '../structure/arrays'
import { priorRowPath, reindexById } from '../structure/migrate'
import type { TreeOps } from '../structure/trees'
import type { FieldError, WriteOp } from '../types'
import type { Validator } from '../validation/validator'

/**
 * The initial-values baseline: derived `dirty` (#39) and the notifications when values or the baseline are
 * replaced wholesale (`reset`, `reset(values)`, `setInitialValues`, #33).
 * `dirty` is never stored: it is values vs `initial`, deep compared, ignoring own `omit` and computed fields.
 * An omitted path is skipped whole, so descendants are ignored with it (they also read `$omit` as true).
 * A hidden field still counts.
 */
interface SkipIndex {
  version: number
  paths: string[]
  topExact: Set<string>
  byTop: Map<string, string[]>
  hasBracket: boolean
}

interface DirtyCache {
  values: unknown
  initial: unknown
  skipVersion: number
  dirtyKeys?: Set<string>
  dirty: boolean
}

export class Baseline {
  /** Last derived form-level `dirty`, with the inputs it was derived from (values / initial are replaced, never mutated). */
  private cache?: DirtyCache
  private skipCache?: SkipIndex
  private notified = false
  private readonly baselines = new WeakMap<WriteOp, { values: unknown }>()

  private readonly store: FieldStore<any>
  private readonly notifier: Notifier
  private readonly scheduler: Scheduler

  constructor(private readonly deps: {
    store: FieldStore<any>
    notifier: Notifier
    scheduler: Scheduler
    validator: Validator
    declarations: Declarations
    arrays: ArrayOps
    trees: TreeOps
  }) {
    this.store = deps.store
    this.notifier = deps.notifier
    this.scheduler = deps.scheduler
  }

  /** `form.reset()`, `reset(path)`, `reset(values)` (new baseline first). See `FormEngine.reset`. */
  reset(pathOrValues?: string | object): void {
    const { store, scheduler } = this.deps
    if (guardReactionAction(scheduler, 'reset')) return
    const path = typeof pathOrValues === 'string' ? normalizePath(pathOrValues) : undefined
    const baseline = pathOrValues && typeof pathOrValues === 'object' ? { values: copyData(pathOrValues) } : undefined
    if (scheduler.writes.recording) {
      const ops = scheduler.writes.pending
      let initial = baseline?.values ?? store.initial
      if (!baseline) {
        for (let i = ops.length - 1; i >= 0; i--) {
          const prior = this.baselines.get(ops[i])
          if (!prior) continue
          initial = prior.values
          break
        }
      }
      const before = scheduler.writes.values(store.values)
      const after = restoreAt(before, initial, path)
      const spliced = path ? detectSplicedElement(before, after, path) : undefined
      const op: WriteOp = {
        key: `${path ?? ''}:reset`,
        apply: () => {
          this.applyReset(path, baseline, store.values === before ? after : restoreAt(store.values, initial, path))
          return true
        },
      }
      if (baseline) this.baselines.set(op, baseline)
      scheduler.writes.stageValue(after, op, spliced ? { priorPath: priorRowPath(() => [spliced.oldIds, spliced.newIds]) } : undefined)
      return
    }
    const initial = baseline?.values ?? store.initial
    this.applyReset(path, baseline, restoreAt(store.values, initial, path))
  }

  private applyReset(path: string | undefined, baseline: { values: unknown } | undefined, values: unknown): void {
    const { store, notifier, scheduler, validator, declarations, arrays, trees } = this.deps
    if (baseline) store.initial = baseline.values
    const before = store.values
    const spliced = path ? detectSplicedElement(before, values, path) : undefined
    store.values = values
    this.cache = undefined
    if (spliced) {
      const { parent, oldIds, newIds, dirty } = spliced
      validator.reset(path, () => [new Map(), new Map()])
      let clearedErrors = false
      let clearedWarnings = false
      for (const field of store.fields.values()) {
        if (field.path !== path && !field.path.startsWith(path + '.')) continue
        if (field.errors.length || field.schemaErrors.length || field.externalErrors.length) {
          clearedErrors = true
          notifier.bumpDep(`${field.path}:errors`)
          scheduler.markDirty(`${field.path}:errors`)
        }
        if (field.warnings.length) {
          clearedWarnings = true
          notifier.bumpDep(`${field.path}:warnings`)
          scheduler.markDirty(`${field.path}:warnings`)
        }
        if (field.touched) { notifier.bumpDep(`${field.path}:touched`); scheduler.markDirty(`${field.path}:touched`) }
        if (field.edited) { notifier.bumpDep(`${field.path}:edited`); scheduler.markDirty(`${field.path}:edited`) }
        if (field.validating) { notifier.bumpDep(`${field.path}:validating`); scheduler.markDirty(`${field.path}:validating`) }
        notifier.bumpPath(field.path)
      }
      const reindexed = reindexById(store.fields, oldIds, newIds)
      for (const { model } of reindexed.moved) store.recordParents(model.path)
      store.onReindex?.(reindexed, oldIds, newIds)
      scheduler.reindexRows(oldIds, newIds)
      store.onReindexIds?.(oldIds, newIds)
      for (const { from, model } of reindexed.moved) {
        notifier.bumpPath(from)
        notifier.bumpPath(model.path)
        if (model.errors.length || model.schemaErrors.length || model.externalErrors.length) {
          clearedErrors = true
          scheduler.markDirty(`${from}:errors`)
          scheduler.markDirty(`${model.path}:errors`)
        }
        if (model.warnings.length) {
          clearedWarnings = true
          scheduler.markDirty(`${from}:warnings`)
          scheduler.markDirty(`${model.path}:warnings`)
        }
        if (model.touched) { scheduler.markDirty(`${from}:touched`); scheduler.markDirty(`${model.path}:touched`) }
        if (model.edited) { scheduler.markDirty(`${from}:edited`); scheduler.markDirty(`${model.path}:edited`) }
        if (model.validating) { scheduler.markDirty(`${from}:validating`); scheduler.markDirty(`${model.path}:validating`) }
      }
      if (clearedErrors) {
        for (let cur: string | null = parent; cur; cur = parentPath(cur)) scheduler.markDirty(`${cur}:errors`)
        scheduler.markDirty(':errors')
        notifier.bumpDep(':errors')
      }
      if (clearedWarnings) {
        for (let cur: string | null = parent; cur; cur = parentPath(cur)) scheduler.markDirty(`${cur}:warnings`)
        scheduler.markDirty(':warnings')
        notifier.bumpDep(':warnings')
      }
      arrays.carryIdentity(parent, before, values)
      scheduler.markDirtyRows(parent, dirty)
      scheduler.markStructure(parent, before, values)
      const treeRoot = trees.root(parent)
      if (treeRoot) {
        scheduler.markDirtyPos(treeRoot, 'all')
        if (treeRoot !== parent) scheduler.markStructure(treeRoot, before, values)
      }
      this.notifyValueReaders(parent, true)
      for (const listenerPath of notifier.pathListenerKeys()) {
        if (!parent || listenerPath === parent || listenerPath.startsWith(parent + '.')) notifier.bumpPath(listenerPath)
      }
      scheduler.enqueueFromDirty()
      declarations.applyItemTemplates()
      scheduler.bumpMeta()
      for (const rec of scheduler.eachRecs.values()) rec.first = true
      for (const id of scheduler.runners.keys()) {
        if (isWatchRunner(id)) continue
        scheduler.queue(id)
      }
      scheduler.flush()
      scheduler.retrackWatches()
      return
    }
    validator.reset(path, () => resetRowIds(path ?? '', before, values, {
      treeRoot: trees.root(path ?? ''),
      rowKey: (p) => trees.childRowKey(p) ?? arrays.rowKey(p),
      treeAt: (p) => trees.root(p) === p ? trees.config(p) : undefined,
    }))
    if (!path) store.edited = false
    let clearedErrors = false
    let clearedWarnings = false
    for (const field of store.fields.values()) {
      if (path && field.path !== path && !field.path.startsWith(path + '.')) continue
      if (field.errors.length || field.schemaErrors.length || field.externalErrors.length) {
        clearedErrors = true
        notifier.bumpDep(`${field.path}:errors`)
      }
      if (field.warnings.length) {
        clearedWarnings = true
        notifier.bumpDep(`${field.path}:warnings`)
      }
      if (field.touched) notifier.bumpDep(`${field.path}:touched`)
      if (field.edited) notifier.bumpDep(`${field.path}:edited`)
      if (field.validating) notifier.bumpDep(`${field.path}:validating`)
      field.errors = []
      field.schemaErrors = []
      field.externalErrors = []
      field.warnings = []
      field.touched = false
      field.edited = false
      field.validating = false
      field.warningValidating = false
      field.asyncSeq++
      field.abort?.abort()
      notifier.bumpPath(field.path)
    }
    if (clearedErrors) notifier.bumpDep(':errors')
    if (clearedWarnings) notifier.bumpDep(':warnings')
    this.notifyValueReaders(path ?? '', true)
    scheduler.enqueueFromDirty()
    declarations.applyItemTemplates()
    scheduler.bumpMeta()
    for (const rec of scheduler.eachRecs.values()) rec.first = true
    for (const id of scheduler.runners.keys()) {
      if (isWatchRunner(id)) continue
      scheduler.queue(id)
    }
    if (!path) {
      scheduler.settleReset(() => declarations.applyItemTemplates())
    } else {
      scheduler.flush()
      scheduler.retrackWatches()
    }
  }

  /** `form.setInitialValues(values)`: replace the baseline, keep the values. */
  setInitial(values: unknown): void {
    const baseline = { values: copyData(values) }
    const op = this.scheduler.writes.stageAction(() => this.applyInitial(baseline.values))
    if (op) this.baselines.set(op, baseline)
    else this.applyInitial(baseline.values)
  }

  private applyInitial(values: unknown): void {
    const { store, scheduler } = this
    store.initial = values
    this.notifyValueReaders('')
    scheduler.bumpMeta()
    scheduler.enqueueFromDirty()
    scheduler.flush()
  }


  /**
   * Exact paths whose values never count as a change: own `omit` and computed fields. Cached by `store.skipVersion`.
   * Descendants are not listed: {@link differsExcept} skips an omitted path's whole subtree, which is the
   * inherited-`omit` set. Listing every descendant would walk ancestors once per field on every compare.
   */
  private getSkipIndex(): SkipIndex {
    const version = this.store.skipVersion
    if (this.skipCache?.version === version) return this.skipCache
    const paths: string[] = []
    const topExact = new Set<string>()
    const byTop = new Map<string, string[]>()
    let hasBracket = false
    for (const [path, field] of this.store.fields) {
      if (!path) continue
      if (!field.computed && this.store.own(path, 'omit') !== true) continue
      paths.push(path)
      if (path.includes('[')) { hasBracket = true; continue }
      const dot = path.indexOf('.')
      if (dot < 0) {
        topExact.add(path)
      } else {
        const top = path.slice(0, dot)
        let list = byTop.get(top)
        if (!list) byTop.set(top, (list = []))
        list.push(path)
      }
    }
    paths.sort()
    return (this.skipCache = { version, paths, topExact, byTop, hasBracket })
  }

  private topKeyDiffers(
    values: Record<string, unknown>,
    initial: Record<string, unknown>,
    key: string,
    skip: SkipIndex,
  ): boolean {
    if (skip.topExact.has(key)) return false
    const inValues = hasOwn(values, key)
    const inInitial = hasOwn(initial, key)
    if (inValues !== inInitial) return true
    if (!inValues) return false
    const sub = skip.byTop.get(key)
    if (!sub) return !deepEqual(values[key], initial[key])
    return differsExcept(values[key], initial[key], key, sub)
  }

  formDirty(): boolean {
    if (this.store.own('', 'omit') === true) return false
    const { values, initial, skipVersion } = this.store
    const cached = this.cache
    if (cached && cached.values === values && cached.initial === initial && cached.skipVersion === skipVersion) {
      this.notifier.takeDirtyPaths()
      return cached.dirty
    }
    const skip = this.getSkipIndex()
    if (
      !skip.hasBracket &&
      cached?.dirtyKeys &&
      cached.initial === initial &&
      cached.skipVersion === skipVersion &&
      isPlainObject(values) &&
      isPlainObject(initial)
    ) {
      const changed = this.notifier.takeDirtyPaths()
      if (changed && changed.size > 0) {
        let fallback = false
        const touchedTops = new Set<string>()
        for (const p of changed) {
          if (p.includes('#')) continue
          if (p.includes('[')) { fallback = true; break }
          const dot = p.indexOf('.')
          touchedTops.add(dot < 0 ? p : p.slice(0, dot))
        }
        if (!fallback) {
          const left = values as Record<string, unknown>
          const right = initial as Record<string, unknown>
          for (const key of touchedTops) {
            if (left[key] === values || right[key] === initial) { fallback = true; break }
            if (this.topKeyDiffers(left, right, key, skip)) cached.dirtyKeys.add(key)
            else cached.dirtyKeys.delete(key)
          }
          if (!fallback) {
            const dirty = cached.dirtyKeys.size > 0
            this.cache = { values, initial, skipVersion, dirtyKeys: cached.dirtyKeys, dirty }
            return dirty
          }
        }
      }
    }
    this.notifier.takeDirtyPaths()
    if (!skip.hasBracket && isPlainObject(values) && isPlainObject(initial)) {
      const left = values as Record<string, unknown>
      const right = initial as Record<string, unknown>
      const dirtyKeys = new Set<string>()
      let hasCycle = false
      const keys = new Set([...Object.keys(left), ...Object.keys(right)])
      for (const key of keys) {
        if (left[key] === values || right[key] === initial) { hasCycle = true; break }
        if (this.topKeyDiffers(left, right, key, skip)) dirtyKeys.add(key)
      }
      if (!hasCycle) {
        const dirty = dirtyKeys.size > 0
        this.cache = { values, initial, skipVersion, dirtyKeys, dirty }
        return dirty
      }
    }
    const dirty = differsExcept(values, initial, '', skip.paths)
    this.cache = { values, initial, skipVersion, dirty }
    return dirty
  }

  /**
   * The value at `path` differs from its initial value, ignoring own-`omit` / computed descendants.
   * A descendant of an omitted field is not dirty. This node's own `omit` does not short-circuit,
   * so the field can be dirty while {@link Baseline.formDirty} skips the path and its subtree.
   * Walking ancestors is O(depth); the form-level compare still uses {@link getSkipIndex}.
   */
  fieldDirty(path: string, values: unknown = this.store.values, project?: (at: string) => string | undefined): boolean {
    if (this.inheritedOmit(path, project)) return false
    const current = getAt(values, path)
    const initial = getAt(this.store.initial, path)
    const source = project ? project(path) : path
    if (!source || !this.store.parents.has(source)) return !deepEqual(current, initial)
    if (source === path) return differsExcept(current, initial, path, this.getSkipIndex().paths)
    const prefix = source + '.'
    const remapped = this.getSkipIndex().paths
      .filter((p) => p.startsWith(prefix))
      .map((p) => path + p.slice(source.length))
    return differsExcept(current, initial, path, remapped)
  }

  /** Some ancestor's own `omit` is set. This node's own `omit` does not count. */
  private inheritedOmit(path: string, project?: (at: string) => string | undefined): boolean {
    const chain = selfAndAncestors(path)
    for (let i = 1; i < chain.length; i++) {
      const at = project ? project(chain[i]!) : chain[i]!
      if (at !== undefined && this.store.own(at, 'omit') === true) return true
    }
    return false
  }

  /** After a flush: tell meta subscribers (`useFormState`, `subscribeMeta`) when form-level `dirty` flipped. */
  sync(): void {
    const dirty = this.formDirty()
    if (dirty === this.notified) return
    this.notified = dirty
    this.notifier.bumpMeta()
  }

  /**
   * `reset` / `setInitialValues` replace values or the baseline wholesale: wake `$value` / `$dirty` readers
   * (reactions and `useWatch`) on `path`, its ancestors and descendants, and re-render array / tree structure.
   * Watch effects are not queued; `reset` decides which runners run again.
   */
  notifyValueReaders(path: string, reset = false): void {
    const { notifier, scheduler } = this
    const related = (depPath: string) => !path || !depPath || depPath === path || depPath.startsWith(path + '.') || path.startsWith(depPath + '.')
    const states = reset ? RESET_DEP_STATES : BASELINE_DEP_STATES
    for (const dep of [...notifier.depListenerKeys()]) {
      const at = dep.lastIndexOf(':')
      const state = dep.slice(at + 1)
      if (states.has(state) && related(dep.slice(0, at))) notifier.bumpDep(dep)
    }
    // Runners reading `$dirty` re-run (the baseline may have moved); `$value` watches are not woken by this.
    for (const dep of [...scheduler.depKeys()]) {
      const at = dep.lastIndexOf(':')
      if (dep.slice(at + 1) === 'dirty' && related(dep.slice(0, at))) scheduler.markDirty(dep)
    }
    for (const structPath of notifier.structureKeys()) {
      if (related(structPath)) notifier.bumpStructure(structPath)
    }
    for (const fieldPath of this.store.fields.keys()) if (related(fieldPath)) notifier.bumpPath(fieldPath)
  }
}

const BASELINE_DEP_STATES = new Set(['value', 'structure', 'dirty'])
const RESET_DEP_STATES = new Set(['value', 'structure', 'dirty', 'errors', 'warnings', 'touched', 'edited', 'validating'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Restore `path` from `initial`; delete keys absent in `initial` so `dirty` clears instead of leaving `undefined`. */
function restoreAt(current: unknown, initial: unknown, path: string | undefined): unknown {
  if (!path) return copyData(initial)
  const parent = parentPath(path) ?? ''
  const key = path.slice(parent ? parent.length + 1 : 0)
  const owner = parent ? getAt(initial, parent) : initial
  if (owner != null && typeof owner === 'object' && hasOwn(owner, key)) {
    return setAt(current, path, copyData((owner as Record<string, unknown>)[key]))
  }
  const keepHole = Array.isArray(owner) && /^\d+$/.test(key) && Number(key) < owner.length
  return deleteAt(current, path, keepHole)
}

/** Detect when a scoped `reset('rows.0')` spliced an absent array index out, shifting later rows down. */
function detectSplicedElement(before: unknown, after: unknown, path: string): {
  parent: string
  index: number
  oldIds: Map<string, string>
  newIds: Map<string, string>
  dirty: Set<number>
} | undefined {
  const parent = parentPath(path) ?? ''
  const key = path.slice(parent ? parent.length + 1 : 0)
  const index = arrayIndex(key)
  if (index === undefined) return undefined
  const beforeArr = getAt(before, parent)
  const afterArr = getAt(after, parent)
  if (!Array.isArray(beforeArr) || !Array.isArray(afterArr) || afterArr.length !== beforeArr.length - 1) return undefined
  const oldIds = new Map<string, string>()
  const newIds = new Map<string, string>()
  for (let i = 0; i < beforeArr.length; i++) {
    const id = `slot:${i}`
    oldIds.set(id, joinPath(parent, String(i)))
    if (i < index) newIds.set(id, joinPath(parent, String(i)))
    else if (i > index) newIds.set(id, joinPath(parent, String(i - 1)))
  }
  const dirty = new Set<number>()
  for (let i = index; i < afterArr.length; i++) dirty.add(i)
  return { parent, index, oldIds, newIds, dirty }
}

/** `setErrors` input as `[path, messages]` pairs. A `null` / empty entry clears that path. */
export function errorEntries(errors: Record<string, string | string[] | null | undefined> | FieldError[]): [string, string[]][] {
  if (Array.isArray(errors)) return errors.map((e) => [e.path, e.messages.filter(Boolean)])
  return Object.entries(errors).map(([path, m]) => [path, (m == null ? [] : Array.isArray(m) ? m : [m]).filter(Boolean)])
}

