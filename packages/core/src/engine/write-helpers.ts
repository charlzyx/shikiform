import type { Declarations } from '../declarations/declarations'
import type { DraftHost } from '../draft/host'
import { isPatchable, unwrapDraft } from '../draft/patch'
import { copyData } from '../draft/plain-clone'
import { readonlyValue } from '../draft/readonly'
import type { Scheduler, WritePass } from '../effects/scheduler'
import { asOptions, isEnumBinding, type EnumBinding, type EnumOption } from '../enum/enum-source'
import { ShikiUsageError, showDraftPath } from '../errors'
import { arrayIndex } from '../shared/dense-array'
import { deepEqual } from '../shared/equal'
import { hasOwn } from '../shared/has-own'
import { appendValueKey, getAt, joinPath, parentPath, pathSegments, selfAndAncestors, setAt } from '../shared/path'
import { shownErrors, type FieldModel } from '../state/field-model'
import type { FieldStore } from '../state/field-store'
import type { Notifier } from '../state/notifier'
import type { FormOptions } from '../types-effects'
import type { Validator } from '../validation/validator'

export function splitLeaf(path: string): [parent: string, key: string] {
  if (!path) return ['', '']
  if (!path.includes('[')) {
    const i = path.lastIndexOf('.')
    return i < 0 ? ['', path] : [path.slice(0, i), path.slice(i + 1)]
  }
  const segs = pathSegments(path)
  if (!segs.length) return ['', '']
  const key = segs.pop()!
  return [segs.reduce((acc, s) => (s === '' ? acc + '[""]' : appendValueKey(acc, s)), ''), key]
}

export function safeParent(path: string): string | null {
  if (!path) return null
  if (!path.includes('[')) return parentPath(path)
  return splitLeaf(path)[0] || null
}

export function safeAncestors(path: string): string[] {
  if (!path.includes('[')) return selfAndAncestors(path)
  const out: string[] = []
  for (let cur: string | null = path; cur; cur = safeParent(cur)) out.push(cur)
  return (out.push(''), out)
}

export function isDescendantPath(child: string, anc: string): boolean {
  return Boolean(child) && child !== anc && (!anc || child.startsWith(anc + '.') || child.startsWith(anc + '['))
}

export function isAtOrUnderPath(target: string, anc: string): boolean {
  return !anc || target === anc || target.startsWith(anc + '.') || target.startsWith(anc + '[')
}

/** Synchronous options for `EnumSource.from(staticArray)` or a warm-cached `EnumSource.with(params)`. */
export function syncEnumOptions(binding: EnumBinding): EnumOption[] | undefined {
  const raw = (binding.source as unknown as { source?: unknown }).source
  if (Array.isArray(raw)) return asOptions(raw)
  return binding.source.cached(binding.params)
}

export interface ValueChange {
  before: unknown
  after: unknown
  old: unknown
  parent: string
  key: string
  missing: boolean
}

export function newValue(path: string, value: unknown, before: unknown): ValueChange | undefined {
  const [parent, key] = splitLeaf(path)
  const owner = getAt(before, parent)
  const old = getAt(before, path)
  const missing = !!path && (owner == null || !hasOwn(owner, key))
  const createsOwnKey = missing && owner && typeof owner === 'object' && (!Array.isArray(owner) || arrayIndex(key) !== undefined)
  if (deepEqual(old, value) && !createsOwnKey) return undefined
  return { before, after: setAt(before, path, value), old, parent, key, missing }
}

/** Same JSX enum: equal static lists, or the same source with equal params. */
export function sameJsxEnum(prev: EnumOption[] | EnumBinding | undefined, next: EnumOption[] | EnumBinding): boolean {
  if (prev === undefined) return false
  if (isEnumBinding(prev) || isEnumBinding(next)) {
    return isEnumBinding(prev) && isEnumBinding(next) && prev.source === next.source && deepEqual(prev.params, next.params)
  }
  return deepEqual(prev, next)
}

export function isPlainPatchObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isContainer(value: unknown): boolean {
  return Array.isArray(value) || isPlainPatchObject(value)
}

/** Collect every array path at or under `prefix` whose reference changed between `oldNode` and `newNode`. */
export function collectChangedArrays(
  oldNode: unknown,
  newNode: unknown,
  prefix: string,
  out: Set<string>,
  seenOld = new WeakSet<object>(),
  seenNew = new WeakSet<object>(),
): void {
  if (Object.is(oldNode, newNode)) return
  let addedOld = false
  let addedNew = false
  if (oldNode && typeof oldNode === 'object') {
    if (seenOld.has(oldNode)) return
    seenOld.add(oldNode)
    addedOld = true
  }
  if (newNode && typeof newNode === 'object') {
    if (seenNew.has(newNode)) return
    seenNew.add(newNode)
    addedNew = true
  }
  try {
    const oldArr = Array.isArray(oldNode)
    const newArr = Array.isArray(newNode)
    if (oldArr || newArr) {
      out.add(prefix)
      const max = Math.max(oldArr ? oldNode.length : 0, newArr ? newNode.length : 0)
      for (let i = 0; i < max; i++) {
        const o = oldArr && hasOwn(oldNode, i) ? oldNode[i] : undefined
        const n = newArr && hasOwn(newNode, i) ? newNode[i] : undefined
        if (isContainer(o) || isContainer(n)) {
          collectChangedArrays(o, n, joinPath(prefix, String(i)), out, seenOld, seenNew)
        }
      }
      return
    }
    const oldObj = isPlainPatchObject(oldNode)
    const newObj = isPlainPatchObject(newNode)
    if (!oldObj && !newObj) return
    const keys = new Set<string>([
      ...(oldObj ? Object.keys(oldNode) : []),
      ...(newObj ? Object.keys(newNode) : []),
    ])
    for (const key of keys) {
      const o = oldObj && hasOwn(oldNode, key) ? oldNode[key] : undefined
      const n = newObj && hasOwn(newNode, key) ? newNode[key] : undefined
      if (isContainer(o) || isContainer(n)) {
        collectChangedArrays(o, n, appendValueKey(prefix, key), out, seenOld, seenNew)
      }
    }
  } finally {
    if (addedOld) seenOld.delete(oldNode as object)
    if (addedNew) seenNew.delete(newNode as object)
  }
}

export function hasOwnAt(root: unknown, path: string): boolean {
  if (!path) return true
  const [parent, key] = splitLeaf(path)
  const owner = getAt(root, parent)
  return owner != null && typeof owner === 'object' && hasOwn(owner, key)
}

export function parentExistsAt(root: unknown, path: string): boolean {
  const parent = safeParent(path)
  if (!parent) return true
  const owner = getAt(root, parent)
  return owner != null && typeof owner === 'object'
}

export interface RecheckDeps {
  store: FieldStore<any>
  notifier: Notifier
  scheduler: Scheduler
  validator: Validator
  declarations: Declarations
  options: FormOptions<any>
}

export class ValueRecheckQueue {
  private edited = new Map<FieldModel, {
    before: unknown
    hadOwn: boolean
    parentExisted: boolean
    external: boolean
    seq: number
  }>()
  private scheduled = false

  constructor(private readonly deps: RecheckDeps) {}

  onReplacement(path: string, old: unknown, value: unknown, before: unknown, external: boolean): void {
    const { store, notifier, scheduler, declarations, validator } = this.deps
    const changedArrays = new Set<string>()
    collectChangedArrays(old, value, path, changedArrays)
    for (const structPath of notifier.structureKeys()) {
      if (isAtOrUnderPath(structPath, path) &&
          !Object.is(getAt(before, structPath), getAt(store.values, structPath))) {
        changedArrays.add(structPath)
      }
    }
    for (const arrPath of changedArrays) {
      scheduler.markDirtyRows(arrPath, 'all')
      scheduler.markStructure(arrPath, before, store.values)
    }
    const errorCarrying: { field: FieldModel; err: boolean; warn: boolean }[] = []
    if (!path || store.parents.has(path)) {
      for (const [fp, f] of store.fields) {
        if (!isDescendantPath(fp, path)) continue
        const err = shownErrors(f).length > 0
        const warn = f.warnings.length > 0
        if (err || warn) errorCarrying.push({ field: f, err, warn })
      }
    }
    declarations.applyItemTemplates()
    for (const { field: f, err, warn } of errorCarrying) {
      if (store.get(f.path) === f) continue
      for (let cur: string | null = f.path; cur; cur = safeParent(cur)) {
        if (err) scheduler.markDirty(`${cur}:errors`)
        if (warn) scheduler.markDirty(`${cur}:warnings`)
      }
      if (err) scheduler.markDirty(':errors')
      if (warn) scheduler.markDirty(':warnings')
    }
    if (!path || store.parents.has(path)) {
      for (const [fp, f] of store.fields) {
        if (!isDescendantPath(fp, path)) continue
        this.note(f, before, external)
      }
    }
    validator.noteReplacement(path, before)
  }

  pruneDisappeared(path: string): void {
    const { store, notifier } = this.deps
    if (path && !store.parents.has(path)) return
    for (const fp of [...store.fields.keys()]) {
      if (!isDescendantPath(fp, path)) continue
      if (!hasOwnAt(store.values, fp)) {
        for (const pruned of store.pruneDropped(fp)) notifier.prunePath(pruned)
      }
    }
  }

  note(field: FieldModel, beforeRoot: unknown, external: boolean): void {
    const path = field.path
    const existing = this.edited.get(field)
    if (existing) {
      if (external) existing.external = true
    } else {
      this.edited.set(field, {
        before: getAt(beforeRoot, path),
        hadOwn: hasOwnAt(beforeRoot, path),
        parentExisted: parentExistsAt(beforeRoot, path),
        external,
        seq: field.asyncSeq,
      })
    }
    if (this.scheduled) return
    this.scheduled = true
    this.deps.scheduler.afterBatch((settled) => {
      this.scheduled = false
      const entries = [...this.edited]
      this.edited.clear()
      if (!settled) return
      const { store, validator, options } = this.deps
      const immediate: FieldModel[] = []
      for (const [f, info] of entries) {
        if (store.get(f.path) !== f || f.asyncSeq !== info.seq) continue
        const changed = !deepEqual(info.before, getAt(store.values, f.path)) ||
          info.hadOwn !== hasOwnAt(store.values, f.path) ||
          info.parentExisted !== parentExistsAt(store.values, f.path)
        if (!changed) continue
        const ms = f.asyncDebounceMs ?? options.asyncDebounceMs ?? 0
        const hasAsync = f.rules.some((r) => Boolean(r.validator || r.schema))
        const onChange = validator.triggersFor(f.path).includes('onChange')
        const activeErrorOrPending = shownErrors(f).length > 0 || f.validating || f.warningValidating
        if (!activeErrorOrPending && !(info.external && onChange)) {
          // Only let AsyncAttempts reschedule if an existing debounce timer is pending on this field.
          if ((f.edited || f.touched) && ms > 0 && hasAsync) validator.queueEdit(f)
          continue
        }
        if (ms > 0 && hasAsync) {
          validator.queueEdit(f)
          continue
        }
        immediate.push(f)
      }
      if (immediate.length === 1) {
        validator.queueEdit(immediate[0]!)
      } else if (immediate.length > 1) {
        for (const f of immediate) {
          if (f.validating || f.warningValidating || f.abort) validator.discardInflight(f)
        }
        void validator.run(immediate.map((f) => f.path)).catch((err: unknown) => {
          console.error('[shikiform] validation pass failed', err)
        })
      }
    })
  }
}

export function collectPatchEntries(
  node: Record<string, unknown>,
  current: unknown,
  prefix: string,
  out: [string, unknown][],
  seen = new WeakSet<object>(),
): void {
  if (seen.has(node)) {
    if ((typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production') {
      throw new ShikiUsageError(
        `Cyclic object passed to form.patchValues() at "${prefix || '(root)'}". Pass acyclic patch data or use form.setValue() to assign a cyclic reference whole.`,
      )
    }
    return
  }
  seen.add(node)
  try {
    const keys = Object.keys(node)
    if (!keys.length) {
      if (prefix && !isPlainPatchObject(current)) out.push([prefix, {}])
      return
    }
    for (const key of keys) {
      const path = appendValueKey(prefix, key)
      const val = node[key]
      if (isPlainPatchObject(val)) collectPatchEntries(val, isPlainPatchObject(current) ? current[key] : undefined, path, out, seen)
      else out.push([path, val])
    }
  } finally {
    seen.delete(node)
  }
}

function assertHandlePassOpen(pass: WritePass, shown: string, path?: string): void {
  if (pass.open) return
  if ((typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production') {
    const fix = path !== undefined ? ` or form.setValue(${JSON.stringify(path)}, …)` : ''
    throw new ShikiUsageError(
      `${shown} was changed after the reaction, watch, or batch that received it returned. ` +
        `A draft is only writable inside that pass. After it returns, including after await, ` +
        `write with form.batch((d) => { … })${fix}.`,
    )
  }
}

/** Development: bind a draft handle tree to one `WritePass` so post-pass mutations throw `ShikiUsageError`. */
export function createScopedDraftHost(
  engine: DraftHost & { scopedHandle(pass: WritePass, path: string, watchRow?: boolean): any },
  pass: WritePass,
): DraftHost {
  return {
    draftScope: () => engine.draftScope?.(),
    peekValue: (path) => engine.peekValue?.(path),
    readState: (path, key) => {
      if (key === '$find') {
        const find = engine.readState(path, key) as (pred: (node: any, pos: any) => boolean) => any
        return (pred: (node: any, pos: any) => boolean) => {
          const found = find(pred)
          const foundPath = found?.$path
          return typeof foundPath === 'string' ? engine.scopedHandle(pass, foundPath) : found
        }
      }
      const val = engine.readState(path, key)
      if (pass.open) return val
      const raw = isPatchable(val) ? unwrapDraft(val) : val
      return (typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production'
        ? (key === '$value' ? readonlyValue(raw, path) : raw)
        : copyData(raw)
    },
    writeState: (path, key, value) => {
      assertHandlePassOpen(pass, `${showDraftPath(path)}.${key}`, path)
      engine.writeState(path, key, value)
    },
    readUi: (path, name, key) => {
      const val = engine.readUi!(path, name, key)
      if (pass.open) return val
      return isPatchable(val) ? unwrapDraft(val) : val
    },
    writeUi: (path, name, key, value) => {
      assertHandlePassOpen(pass, `${showDraftPath(path)}.$ui(${JSON.stringify(name)}).${key}`)
      engine.writeUi!(path, name, key, value)
    },
  }
}

let dollarGuardsInstalled = false

/** Development-only getters on `FormEngine.prototype` for `$` draft keys mistakenly read on `form`. */
export function installDevFormDollarGuards(proto: object): void {
  if ((typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production') {
    if (dollarGuardsInstalled) return
    dollarGuardsInstalled = true
    const keys = [
      '$value', '$errors', '$warnings', '$dirty', '$touched', '$edited', '$validating',
      '$canSubmit', '$submitting', '$submitCount', '$visible', '$disabled', '$readOnly',
      '$omit', '$required', '$enum', '$rules', '$ui', '$componentProps', '$decoratorProps',
    ]
    for (const key of keys) {
      const fail = () => {
        throw new ShikiUsageError(
          `form.${key} does not exist: form is a FormInstance, not a draft handle. ` +
            `Outside effects read form.values / form.getValue(path) / form.errors / form.canSubmit; ` +
            `in React subscribe with useWatch(form, (d) => d.<field>.$value) or typed(form).useWatch(...); ` +
            `inside defineEffects / form.batch use the draft parameter d.`,
        )
      }
      Object.defineProperty(proto, key, {
        configurable: true,
        enumerable: false,
        get() {
          if ((typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production') fail()
          return undefined
        },
        set() {
          if ((typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production') fail()
        },
      })
    }
  }
}
