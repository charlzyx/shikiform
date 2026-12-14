import { ShikiUsageError, showDraftPath } from '../errors'
import { hasOwn } from '../shared/has-own'
import { appendValueKey } from '../shared/path'

/**
 * Development guard for live store values.
 *
 * The engine replaces values immutably. Mutating an object returned by `$value`, `getValue`, `form.values`,
 * or a validator (`value`, `ctx.root`, `ctx.get()`) would change stored data with no dirty key and no subscriber.
 * In development those reads return a cached read-only view that throws with the fix. The cache is per underlying
 * object, so repeated reads are `Object.is`-stable (React deps, `useWatch`).
 * Writes call `unwrapReadonly`, so `setValue(getValue(…))`, `d.a.$value = d.b.$value`, or a `.filter(…)` result
 * stores plain data. Production never calls this module.
 *
 * `isGuardable` is independent of `isPatchable`. Patch drafts still wrap only plain objects and arrays.
 * `Map`, `Set`, and `Date` are guarded here; other class instances are returned as-is.
 * Frozen / sealed / non-extensible objects and arrays are proxied over a non-frozen shallow shell so frozen
 * properties still return their cached read-only child view (keeping `parent.child === getValue('parent.child')`
 * and blocking mutations on shallow-frozen children without violating Proxy invariants).
 * Views are not structured-cloneable. `toRaw(value)` is the stored object; `structuredClone(toRaw(value))` is a plain copy.
 */

const RAW_TARGET = Symbol.for('shikiform.readonly.target')
const VIEWS_CREATED = Symbol.for('shikiform.readonly.created')
const TARGETS = new WeakMap<object, object>()
const VIEWS = new WeakMap<object, object>()
let viewsCreated = false
let viewsAllocated = 0

function anyViewsCreated(): boolean {
  return viewsCreated || Boolean((globalThis as Record<symbol, unknown>)[VIEWS_CREATED])
}

function readRawTarget(value: object): object | undefined {
  const local = TARGETS.get(value)
  if (local) return local
  if (!anyViewsCreated()) return undefined
  const cross = (value as Record<symbol, unknown>)[RAW_TARGET]
  return cross && typeof cross === 'object' ? (cross as object) : undefined
}

/** How many read-only views have been created. Tests use this to check that repeated reads do not allocate. */
export function readonlyViewCount(): number {
  return viewsAllocated
}

const ARRAY_MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin'])
const MAP_MUTATORS = new Set(['set', 'delete', 'clear'])
const SET_MUTATORS = new Set(['add', 'delete', 'clear'])
const SET_RESULT_OPS = new Set(['union', 'intersection', 'difference', 'symmetricDifference'])
const SET_PREDICATE_OPS = new Set(['isSubsetOf', 'isSupersetOf', 'isDisjointFrom'])
const DATE_MUTATORS = new Set([
  'setTime',
  'setMilliseconds', 'setUTCMilliseconds',
  'setSeconds', 'setUTCSeconds',
  'setMinutes', 'setUTCMinutes',
  'setHours', 'setUTCHours',
  'setDate', 'setUTCDate',
  'setMonth', 'setUTCMonth',
  'setFullYear', 'setUTCFullYear',
  'setYear',
])

/** Plain data, arrays, `Map`, `Set`, and `Date`. Not React elements or other class instances. */
export function isGuardable(value: unknown): value is object {
  if (!value || typeof value !== 'object') return false
  if (value instanceof Map || value instanceof Set || value instanceof Date) return true
  if (Array.isArray(value)) return true
  if ('$$typeof' in value) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function childPath(path: string, prop: PropertyKey): string {
  if (typeof prop !== 'string') return path
  return appendValueKey(path, prop)
}

export function readonlyValue<V>(value: V, path: string): V {
  if (!isGuardable(value)) return value
  const cached = VIEWS.get(value)
  if (cached) return cached as V
  // A view handed back to a read (round trip that skipped unwrap, or from another @shikiform/core instance) is already guarded.
  if (readRawTarget(value)) return value
  const at = (prop: PropertyKey) => childPath(path, prop)
  const isCollection = value instanceof Map || value instanceof Set || value instanceof Date
  const isArray = Array.isArray(value)
  // One trio per array view, so `rows.indexOf` does not allocate on every read.
  const locate = isArray ? locateMethods(value) : undefined
  let arrayMutators: Map<string, () => never> | undefined
  let collectionMethods: Map<PropertyKey, { raw: unknown; fn: unknown }> | undefined
  // Non-frozen shallow shell for plain objects and arrays (whether extensible, non-extensible, or holding
  // non-configurable non-writable own properties) so locked properties still return cached child views without
  // violating Proxy invariants.
  const useShell = !isCollection
  const proxyTarget: object = useShell
    ? isArray
      ? []
      : Object.getPrototypeOf(value) === null
        ? Object.create(null)
        : {}
    : value
  // Assigned before any trap runs. The collection `forEach` reports this view as its collection.
  let view!: object
  const handler: ProxyHandler<object> = {
    get(_target, prop, receiver) {
      if (prop === RAW_TARGET) return value
      if ((prop === '__proto__' || prop === 'constructor') && !hasOwn(value, prop)) {
        return Reflect.get(value, prop, value)
      }
      if (isCollection) {
        collectionMethods ??= new Map()
        return readCollection(value as Map<unknown, unknown> | Set<unknown> | Date, prop, path, view, collectionMethods)
      }
      if (locate) {
        if (typeof prop === 'string' && ARRAY_MUTATORS.has(prop)) {
          arrayMutators ??= new Map()
          let thrower = arrayMutators.get(prop)
          if (!thrower) {
            thrower = () => { throw arrayMutation(path, prop) }
            arrayMutators.set(prop, thrower)
          }
          return thrower
        }
        if (prop === 'indexOf' || prop === 'includes' || prop === 'lastIndexOf') return locate[prop]
      }
      const raw = Reflect.get(value, prop, receiver)
      // Primitives and functions: no descriptor object, no view.
      if (!isGuardable(raw)) return raw
      return readonlyValue(raw, at(prop))
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (useShell && isArray && prop === 'length') {
        return { value: value.length, writable: true, enumerable: false, configurable: false }
      }
      const desc = Reflect.getOwnPropertyDescriptor(value, prop)
      if (!desc) return undefined
      if (!useShell) {
        if (!desc.configurable) {
          if ('value' in desc && desc.writable && isGuardable(desc.value)) {
            return { ...desc, value: readonlyValue(desc.value, at(prop)) }
          }
          return desc
        }
        if ('value' in desc && isGuardable(desc.value)) return { ...desc, value: readonlyValue(desc.value, at(prop)) }
        return desc
      }
      if ('value' in desc && isGuardable(desc.value)) {
        return { ...desc, value: readonlyValue(desc.value, at(prop)), configurable: true }
      }
      return desc.configurable ? desc : { ...desc, configurable: true }
    },
    set(_target, prop) {
      throw assignMutation(path, prop)
    },
    deleteProperty(_target, prop) {
      throw assignMutation(path, prop)
    },
    defineProperty(_target, prop) {
      throw assignMutation(path, prop)
    },
    preventExtensions() {
      const shown = `${showDraftPath(path)}.$value`
      throw new ShikiUsageError(
        `Object.freeze / Object.preventExtensions(${shown}) cannot mutate a read-only development view.${CLONE_HINT}`,
      )
    },
    setPrototypeOf() {
      const shown = `${showDraftPath(path)}.$value`
      throw new ShikiUsageError(
        `Object.setPrototypeOf(${shown}, …) would change the stored object without notifying anyone ` +
          `(no subscriber runs, dirty stays false). ` +
          `Replace the value: ${shown} = … in an effect, or form.setValue(${quote(path)}, …) / form.patchValues(…).`,
      )
    },
  }
  if (useShell) {
    handler.has = (_target, prop) => Reflect.has(value, prop)
    handler.ownKeys = () => Reflect.ownKeys(value)
    handler.getPrototypeOf = () => Reflect.getPrototypeOf(value)
  }
  view = new Proxy(proxyTarget, handler)
  viewsCreated = true
  ;(globalThis as Record<symbol, unknown>)[VIEWS_CREATED] = true
  viewsAllocated += 1
  TARGETS.set(view, value)
  VIEWS.set(value, view)
  return view as V
}

function peelSetArg(other: unknown): { arg: unknown; isView: boolean; peeledItems?: Set<unknown> } {
  if (other == null || (typeof other !== 'object' && typeof other !== 'function')) return { arg: other, isView: false }
  const raw = typeof other === 'object' ? readRawTarget(other) : undefined
  if (raw && (raw instanceof Set || raw instanceof Map)) return { arg: raw, isView: true }
  if (other instanceof Set || other instanceof Map) {
    let peeledItems: Set<unknown> | undefined
    const items: unknown[] = []
    const keys = other instanceof Map ? other.keys() : other
    for (const item of keys) {
      const peeled = peelReadonly(item)
      items.push(peeled)
      if (peeled !== item) {
        peeledItems ??= new Set()
        peeledItems.add(peeled)
      }
    }
    return { arg: peeledItems ? new Set(items) : other, isView: false, peeledItems }
  }
  const rawSize = (other as { size?: unknown }).size
  const numSize = Number(rawSize)
  if (Number.isNaN(numSize)) return { arg: { size: NaN }, isView: false }
  const intSize = Math.trunc(numSize)
  if (intSize < 0) return { arg: { size: intSize }, isView: false }
  const hasFn = (other as { has?: unknown }).has
  if (typeof hasFn !== 'function') return { arg: { size: numSize, has: hasFn }, isView: false }
  const keysFn = (other as { keys?: unknown }).keys
  if (typeof keysFn !== 'function') return { arg: { size: numSize, has: hasFn, keys: keysFn }, isView: false }
  const peeledItems = new Set<unknown>()
  const arg = {
    size: numSize,
    has(v: unknown) {
      const rawV = peelReadonly(v)
      if (Reflect.apply(hasFn, other, [rawV])) return true
      const viewV = rawV !== null && typeof rawV === 'object' ? VIEWS.get(rawV) : undefined
      return viewV !== undefined ? Boolean(Reflect.apply(hasFn, other, [viewV])) : false
    },
    keys() {
      const iter = Reflect.apply(keysFn, other, []) as Iterator<unknown> | null | undefined
      if (iter == null || (typeof iter !== 'object' && typeof iter !== 'function')) return iter
      const nextFn = iter.next
      if (typeof nextFn !== 'function') return iter
      return {
        next() {
          const step = Reflect.apply(nextFn, iter, []) as IteratorResult<unknown>
          if (!step || typeof step !== 'object' || step.done) return step
          const peeled = peelReadonly(step.value)
          if (peeled !== step.value) peeledItems.add(peeled)
          return { done: false, value: peeled }
        },
        return(val?: unknown) {
          return typeof iter.return === 'function' ? iter.return(val) : { done: true, value: undefined }
        },
        [Symbol.iterator]() {
          return this
        },
      }
    },
  }
  return { arg, isView: false, peeledItems }
}

function readCollection(
  target: Map<unknown, unknown> | Set<unknown> | Date,
  prop: PropertyKey,
  path: string,
  view: object,
  methods: Map<PropertyKey, { raw: unknown; fn: unknown }>,
): unknown {
  const ownDesc = Reflect.getOwnPropertyDescriptor(target, prop)
  if (ownDesc && !ownDesc.configurable) {
    if ('value' in ownDesc && !ownDesc.writable) return ownDesc.value
    if (!('value' in ownDesc) && ownDesc.get === undefined) return undefined
  }
  // Proxies have no Date/Map/Set internal slot, so Object.prototype.toString would say [object Object]
  // unless @@toStringTag is present. date-fns and similar accept either the tag or instanceof.
  if (prop === Symbol.toStringTag) return target instanceof Map ? 'Map' : target instanceof Set ? 'Set' : 'Date'
  const kind = target instanceof Map ? 'Map' : target instanceof Set ? 'Set' : 'Date'
  const mutators = target instanceof Map ? MAP_MUTATORS : target instanceof Set ? SET_MUTATORS : DATE_MUTATORS
  if (typeof prop === 'string' && mutators.has(prop)) {
    const hit = methods.get(prop)
    if (hit && hit.raw === undefined) return hit.fn
    const fn = () => { throw collectionMutation(path, prop, kind) }
    methods.set(prop, { raw: undefined, fn })
    return fn
  }
  const raw = Reflect.get(target, prop, target)
  if (typeof raw !== 'function') return isGuardable(raw) ? readonlyValue(raw, childPath(path, prop)) : raw
  const hit = methods.get(prop)
  if (hit && hit.raw === raw) return hit.fn
  const fn = wrapCollectionMethod(target, prop, raw, path, view)
  methods.set(prop, { raw, fn })
  return fn
}

function wrapCollectionMethod(
  target: Map<unknown, unknown> | Set<unknown> | Date,
  prop: PropertyKey,
  raw: (...args: any[]) => any,
  path: string,
  view: object,
): unknown {
  if (prop === 'has' && (target instanceof Map || target instanceof Set)) {
    return (key: unknown) => raw.call(target, peelReadonly(key))
  }
  if (prop === 'get' && target instanceof Map) {
    return (key: unknown) => guard(raw.call(target, peelReadonly(key)), path)
  }
  if (target instanceof Set && typeof prop === 'string') {
    if (SET_RESULT_OPS.has(prop)) {
      return (other: unknown) => {
        const { arg, isView, peeledItems } = peelSetArg(other)
        const result = raw.call(target, arg) as Set<unknown>
        const rawOther = isView && (arg instanceof Set || arg instanceof Map) ? arg : undefined
        const out = new Set<unknown>()
        for (const item of result) {
          const fromStore = target.has(item) || (rawOther !== undefined && rawOther.has(item)) || (peeledItems !== undefined && peeledItems.has(item))
          out.add(fromStore ? guard(item, path) : item)
        }
        return out
      }
    }
    if (SET_PREDICATE_OPS.has(prop)) {
      return (other: unknown) => raw.call(target, peelSetArg(other).arg)
    }
  }
  if (prop === 'forEach' && (target instanceof Map || target instanceof Set)) {
    return (callback: (value: unknown, key: unknown, collection: object) => void, thisArg?: unknown) => {
      raw.call(target, (item: unknown, key: unknown) => {
        callback.call(thisArg, guard(item, path), guard(key, path), view)
      })
    }
  }
  if (prop === Symbol.iterator) {
    const shape = target instanceof Map ? 'entry' : 'value'
    return () => guardIter(raw.call(target), path, shape)
  }
  if (prop === 'entries') return () => guardIter(raw.call(target), path, 'entry')
  if (prop === 'values') return () => guardIter(raw.call(target), path, 'value')
  if (prop === 'keys') return () => guardIter(raw.call(target), path, 'key')
  return raw.bind(target)
}

function locateMethods(array: unknown[]) {
  const at = (search: unknown) => peelReadonly(search)
  return {
    indexOf: (search: unknown, from?: number) => (from === undefined ? array.indexOf(at(search)) : array.indexOf(at(search), from)),
    includes: (search: unknown, from?: number) => (from === undefined ? array.includes(at(search)) : array.includes(at(search), from)),
    lastIndexOf: (search: unknown, from?: number) => (from === undefined ? array.lastIndexOf(at(search)) : array.lastIndexOf(at(search), from)),
  }
}

function guard(value: unknown, path: string): unknown {
  return isGuardable(value) ? readonlyValue(value, path) : value
}

function guardIter(iter: Iterator<unknown>, path: string, shape: 'value' | 'entry' | 'key'): IterableIterator<unknown> {
  return {
    next() {
      const step = iter.next()
      if (step.done) return step
      if (shape === 'entry') {
        const pair = step.value as [unknown, unknown]
        return { done: false, value: [guard(pair[0], path), guard(pair[1], path)] }
      }
      return { done: false, value: guard(step.value, path) }
    },
    return(value?: unknown) {
      iter.return?.(value)
      return { done: true, value: undefined }
    },
    [Symbol.iterator]() {
      return this
    },
  }
}

function quote(path: string): string {
  return JSON.stringify(path)
}

function assignMutation(path: string, prop: PropertyKey): ShikiUsageError {
  const key = String(prop)
  const shown = showDraftPath(path)
  const child = /^\d+$/.test(key) ? `${shown}[${key}]` : `${shown}.${key}`
  const childPath = path ? `${path}.${key}` : key
  return new ShikiUsageError(
    `${shown}.$value is read-only here: assigning ${key} would mutate the stored value without notifying anyone ` +
      `(no subscriber runs, dirty stays false). ` +
      `Inside reaction, watch, or batch, ${shown}.$value[${quote(key)}] = … is recorded as ${child}.$value = …. ` +
      `Outside an effect, form.setValue(${quote(childPath)}, …) or form.patchValues(…).${CLONE_HINT}`,
  )
}

function arrayMutation(path: string, prop: string): ShikiUsageError {
  const shown = `${showDraftPath(path)}.$value`
  return new ShikiUsageError(
    `${shown}.${prop}(…) is read-only here, so nothing would be notified ` +
      `(no subscriber runs, dirty stays false). ` +
      `Inside reaction, watch, or batch, ${shown}.${prop}(…) is recorded on a flat array field. ` +
      `Outside an effect, replace the array with form.setValue(${quote(path)}, nextArray). ` +
      `In a component, call useArrayField().push / useArrayField(name).push (remove and move are on the same handle). ` +
      `Do not hand this array to a control that sorts or pushes it.${CLONE_HINT}`,
  )
}

function collectionMutation(path: string, method: string, kind: string): ShikiUsageError {
  const shown = `${showDraftPath(path)}.$value`
  return new ShikiUsageError(
    `${shown}.${method}(…) mutates the stored ${kind}, so nothing is notified ` +
      `(no subscriber runs, dirty stays false). ` +
      `Replace it: ${shown} = … in an effect, or form.setValue(${quote(path)}, …) / form.patchValues(…).${CLONE_HINT}`,
  )
}

const CLONE_HINT =
  ' This view is not cloneable in development (structuredClone, postMessage, and IndexedDB throw). ' +
  'Copy it with snapshot(value) from @shikiform/core. getSubmitValues() is the submit payload. ' +
  'toRaw(value) is the live stored object; do not mutate it.'

/**
 * Stored object behind a development read-only view (`getValue`, `form.values`, `$value`, a validator `value`).
 * Returns `value` when it is not a view. The result is live store data: mutating it does not notify subscribers.
 * `structuredClone(toRaw(form.values))` is a plain copy (omitted fields included). `getSubmitValues()` is the
 * plain submit payload. In production no views are created, so this is the identity.
 */
export function toRaw<V>(value: V): V {
  return (typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production' ? peelReadonly(value) : value
}

/** The store object behind a read-only view, or `value` when it is not a view. Does not walk children. */
export function peelReadonly<V>(value: V): V {
  if (value == null || typeof value !== 'object') return value
  return (readRawTarget(value) as V) ?? value
}

const CYCLE_DETECTED = Symbol('shikiform.readonly.cycle')

/** Plain data for a value that may contain read-only views. Returns `value` itself when it holds none. */
export function unwrapReadonly<V>(value: V): V {
  if (!anyViewsCreated() || value == null || typeof value !== 'object') return value
  const state = new WeakMap<object, object | typeof CYCLE_DETECTED>()
  try {
    return unwrap(value, state) as V
  } catch (err) {
    if (err === CYCLE_DETECTED) return unwrapCyclic(value) as V
    throw err
  }
}

function unwrap(value: unknown, state: WeakMap<object, object | typeof CYCLE_DETECTED>): unknown {
  if (value == null || typeof value !== 'object') return value
  const target = readRawTarget(value)
  if (target) return unwrap(target, state)
  const visited = state.get(value)
  if (visited === CYCLE_DETECTED) throw CYCLE_DETECTED
  if (visited) return visited
  state.set(value, CYCLE_DETECTED)
  const raw = unwrapChildren(value, state)
  state.set(value, raw)
  return raw
}

function clonePlainShell(value: object): Record<PropertyKey, unknown> {
  const copy = Object.getPrototypeOf(value) === null ? Object.create(null) : {}
  for (const key of Reflect.ownKeys(value)) {
    const desc = Reflect.getOwnPropertyDescriptor(value, key)
    if (desc) Object.defineProperty(copy, key, desc)
  }
  return copy
}

function unwrapChildren(value: object, state: WeakMap<object, object | typeof CYCLE_DETECTED>): object {
  if (value instanceof Date) return value
  if (value instanceof Map) return unwrapMap(value, state)
  if (value instanceof Set) return unwrapSet(value, state)
  if (!Array.isArray(value) && !isPlainData(value)) return value
  let copy: any
  const isArr = Array.isArray(value)
  for (const key of Reflect.ownKeys(value)) {
    if (isArr && key === 'length') continue
    const desc = Reflect.getOwnPropertyDescriptor(value, key)
    if (!desc || !('value' in desc)) continue
    const item = desc.value
    const next = unwrap(item, state)
    if (next !== item) {
      copy ??= isArr ? (value as unknown[]).slice() : clonePlainShell(value)
      Object.defineProperty(copy, key, { ...desc, value: next })
    }
  }
  return copy ?? value
}

function isPlainData(value: object): boolean {
  if ('$$typeof' in value) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isUnwrappableContainer(value: object): boolean {
  return Array.isArray(value) || value instanceof Map || value instanceof Set || isPlainData(value)
}

function peelAllReadonly(value: unknown): { value: unknown; peeled: boolean } {
  let cur = value
  let peeled = false
  while (cur != null && typeof cur === 'object') {
    const raw = readRawTarget(cur)
    if (!raw) break
    cur = raw
    peeled = true
  }
  return { value: cur, peeled }
}

function unwrapCyclic(root: unknown): unknown {
  const rootPeeled = peelAllReadonly(root).value
  if (rootPeeled == null || typeof rootPeeled !== 'object' || !isUnwrappableContainer(rootPeeled)) return rootPeeled
  const visited = new WeakSet<object>([rootPeeled])
  const queue: object[] = [rootPeeled]
  const dirty = new Set<object>()
  const reverseEdges = new Map<object, Set<object>>()
  const inspect = (owner: object, child: unknown) => {
    const { value: inner, peeled } = peelAllReadonly(child)
    if (peeled) dirty.add(owner)
    if (inner != null && typeof inner === 'object' && isUnwrappableContainer(inner)) {
      let parents = reverseEdges.get(inner)
      if (!parents) reverseEdges.set(inner, (parents = new Set()))
      parents.add(owner)
      if (!visited.has(inner)) {
        visited.add(inner)
        queue.push(inner)
      }
    }
  }
  while (queue.length) {
    const node = queue.pop()!
    if (node instanceof Map) {
      for (const [k, v] of node) {
        inspect(node, k)
        inspect(node, v)
      }
    } else if (node instanceof Set) {
      for (const item of node) inspect(node, item)
    } else {
      const isArr = Array.isArray(node)
      for (const key of Reflect.ownKeys(node)) {
        if (isArr && key === 'length') continue
        const desc = Reflect.getOwnPropertyDescriptor(node, key)
        if (desc && 'value' in desc) inspect(node, desc.value)
      }
    }
  }
  if (!dirty.size) return rootPeeled
  const dirtyQueue = [...dirty]
  while (dirtyQueue.length) {
    const cur = dirtyQueue.pop()!
    for (const parent of reverseEdges.get(cur) ?? []) {
      if (!dirty.has(parent)) {
        dirty.add(parent)
        dirtyQueue.push(parent)
      }
    }
  }
  const copies = new Map<object, object>()
  for (const node of dirty) {
    const shell: object = Array.isArray(node)
      ? new Array(node.length)
      : node instanceof Map
        ? new Map()
        : node instanceof Set
          ? new Set()
          : Object.getPrototypeOf(node) === null
            ? Object.create(null)
            : {}
    copies.set(node, shell)
  }
  const resolve = (v: unknown): unknown => {
    const inner = peelAllReadonly(v).value
    return inner != null && typeof inner === 'object' ? (copies.get(inner) ?? inner) : inner
  }
  for (const [node, copy] of copies) {
    if (node instanceof Map) {
      for (const [k, v] of node) (copy as Map<unknown, unknown>).set(resolve(k), resolve(v))
    } else if (node instanceof Set) {
      for (const item of node) (copy as Set<unknown>).add(resolve(item))
    } else {
      const isArr = Array.isArray(node)
      for (const key of Reflect.ownKeys(node)) {
        if (isArr && key === 'length') continue
        const desc = Reflect.getOwnPropertyDescriptor(node, key)
        if (!desc) continue
        Object.defineProperty(copy, key, 'value' in desc ? { ...desc, value: resolve(desc.value) } : desc)
      }
    }
  }
  return resolve(root)
}

function unwrapMap(value: Map<unknown, unknown>, state: WeakMap<object, object | typeof CYCLE_DETECTED>): Map<unknown, unknown> {
  let copy: Map<unknown, unknown> | undefined
  for (const [key, item] of value) {
    const nextKey = unwrap(key, state)
    const next = unwrap(item, state)
    if (next === item && nextKey === key) continue
    copy ??= new Map(value)
    if (nextKey !== key) copy.delete(key)
    copy.set(nextKey, next)
  }
  return copy ?? value
}

function unwrapSet(value: Set<unknown>, state: WeakMap<object, object | typeof CYCLE_DETECTED>): Set<unknown> {
  let changed = false
  const nextItems: unknown[] = []
  for (const item of value) {
    const next = unwrap(item, state)
    nextItems.push(next)
    if (next !== item) changed = true
  }
  return changed ? new Set(nextItems) : value
}
