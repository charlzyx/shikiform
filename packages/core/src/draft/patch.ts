/**
 * One writable draft for every plain object or array read off `$` state inside a recording effect
 * (`reaction`, `watch`, `batch`). The proxy is the same for every key. The caller decides how `write` commits:
 * a sparse UI patch, a whole-list `$enum` / `$rules` replace, a `$value` path write, or an array-field op.
 *
 * Reads return real values: a plain object or array comes back wrapped so writes into it are seen; a primitive,
 * `undefined`, a function, a class instance, or a React element is returned as-is, so a read behaves like plain JS
 * (`d.x.$componentProps.style` is `undefined` when there is no `style`, and `.style.color` throws just like JS would).
 * Assigning at any depth reports `(keys, value, 'set')` to `write`; the caller copies the stored object immutably.
 * Missing intermediates are not created: write `style ??= {}` first, or assign `style = { color }`.
 *
 * Array mutators (`push`, `splice`, `sort`, …) never touch the stored array. They `slice` a copy, run
 * `Array.prototype` on that copy, and `write` the copy back once (`kind: 'mutate'`). `delete draft[i]` follows
 * JavaScript: it reports `DELETE` for that index, which leaves a hole and does not change `length`. An index at
 * or past `length`, or one that is already a hole, is a no-op. Later indexes in the same pass stay where they
 * were. Removing an element so the tail shifts is `splice` (or a form row's `remove`), not `delete`. Other array
 * methods run with the proxy as `this`, so callbacks and returned elements are drafts and assigning them calls
 * `write`. Setting `length` truncates, or extends the copy with explicit `undefined` slots (not holes). An index
 * write past `length` (`setIn`) fills that gap the same way. `Date` / `Map` / `Set` / class instances are returned
 * raw. For UI props the reaction layer stays a sparse patch, so a JSX layer merged only at render time is
 * preserved — a full `produce` of the value read here would replace it.
 */

export type DraftWriteKind = 'set' | 'mutate' | 'delete'

import { arrayIndex, hasArrayIndex, writeArrayIndex } from '../shared/dense-array'
import { hasOwn } from '../shared/has-own'
import { carryOrigin, originOf } from '../shared/path'
import { isDraftActive, type DraftScope } from './host'
import { peelReadonly } from './readonly'

/** Methods that edit an array in place. `bind`ing them to the stored array would skip `write`. */
const ARRAY_MUTATORS = new Set(['copyWithin', 'fill', 'pop', 'push', 'reverse', 'shift', 'sort', 'splice', 'unshift'])
/** Lookup methods compare by identity; unwrap draft/readonly proxies so stored objects match. */
const ARRAY_LOCATORS = new Set(['indexOf', 'includes', 'lastIndexOf'])
/** These return the array itself. Hand back the proxy so a chain (`sort().push(1)`) stays write-tracked. */
const RETURNS_PROXY = new Set(['copyWithin', 'fill', 'reverse', 'sort'])

/** Draft proxy → latest raw value (pending writes included). Used to keep proxies out of stored state. */
const draftRaw = new WeakMap<object, () => unknown>()

/** Sentinel value reported for `delete draft.key`. An array index becomes a hole; `length` stays the same. */
export const DELETE = Symbol('shikiform.delete')

/** Peel one patch draft proxy to its current raw value without walking children. */
export function peelDraft<V>(value: V): V {
  if (value === null || typeof value !== 'object') return value
  const read = draftRaw.get(value)
  return read ? (read() as V) : value
}

/** Plain object or array: the only values wrapped for nested writes. */
export function isPatchable(value: unknown): value is Record<string, unknown> | unknown[] {
  if (!value || typeof value !== 'object') return false
  if (value === Object.prototype || value === Array.prototype) return false
  if (Array.isArray(value)) return true
  if ('$$typeof' in (value as object)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Immutable `root` with `value` at `keys`. Returns `root` itself when nothing changed. */
export function setIn(root: unknown, keys: readonly string[], value: unknown): unknown {
  if (!keys.length) return value
  const [key, ...rest] = keys as [string, ...string[]]
  if (root == null || typeof root !== 'object') {
    throw new TypeError(`Cannot set properties of ${root === undefined ? 'undefined' : String(root)} (setting '${key}')`)
  }
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') return root
  const node = root as Record<string, unknown>
  const prev = hasOwn(node, key) ? node[key] : undefined
  const next = rest.length ? setIn(prev, rest, value) : value
  if (next === DELETE) {
    if (Array.isArray(root)) {
      const index = arrayIndex(key)
      if (index !== undefined) {
        // Native `delete arr[i]`. `splice` would shift the tail and shrink `length`.
        if (!hasArrayIndex(root, index)) return root
        const copy = root.slice()
        delete copy[index]
        carryOrigin(root, copy)
        return copy
      }
      if (!hasOwn(node, key)) return root
      const copy = root.slice()
      delete (copy as unknown as Record<string, unknown>)[key]
      carryOrigin(root, copy)
      return copy
    }
    if (!hasOwn(node, key)) return root
    const { [key]: _drop, ...others } = node
    carryOrigin(root, others)
    return others
  }
  if (Object.is(prev, next) && hasOwn(node, key)) return root
  if (Array.isArray(root)) {
    const index = arrayIndex(key)
    if (index === undefined) return root
    const copy = root.slice()
    writeArrayIndex(copy, index, next)
    carryOrigin(root, copy)
    return copy
  }
  const copy = { ...node, [key]: next }
  carryOrigin(root, copy)
  return copy
}

const DRAFT_CYCLE = Symbol('shikiform.draft.cycle')

/**
 * Replace draft proxies in `value` with their raw data so stored state never holds a proxy.
 * Plain objects and arrays are copied only when a nested proxy is found; anything else is kept.
 */
export function unwrapDraft(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  const state = new WeakMap<object, object | typeof DRAFT_CYCLE>()
  try {
    return unwrapDraftFast(value, state)
  } catch (err) {
    if (err === DRAFT_CYCLE) return unwrapDraftCyclic(value)
    throw err
  }
}

function clonePlainObjectShell(value: object): Record<PropertyKey, unknown> {
  const copy = Object.getPrototypeOf(value) === null ? Object.create(null) : {}
  for (const key of Reflect.ownKeys(value)) {
    const desc = Reflect.getOwnPropertyDescriptor(value, key)
    if (desc) Object.defineProperty(copy, key, desc)
  }
  return copy
}

function unwrapDraftFast(value: unknown, state: WeakMap<object, object | typeof DRAFT_CYCLE>): unknown {
  if (value === null || typeof value !== 'object') return value
  const read = draftRaw.get(value)
  if (read) return unwrapDraftFast(read(), state)
  if (!isPatchable(value)) return value
  const visited = state.get(value)
  if (visited === DRAFT_CYCLE) throw DRAFT_CYCLE
  if (visited) return visited
  state.set(value, DRAFT_CYCLE)
  const isArr = Array.isArray(value)
  let copy: any
  for (const key of Reflect.ownKeys(value)) {
    if (isArr && key === 'length') continue
    const desc = Reflect.getOwnPropertyDescriptor(value, key)
    if (!desc || !('value' in desc)) continue
    const next = unwrapDraftFast(desc.value, state)
    if (!Object.is(next, desc.value)) {
      copy ??= isArr ? (value as unknown[]).slice() : clonePlainObjectShell(value)
      Object.defineProperty(copy, key, { ...desc, value: next })
    }
  }
  const result = copy ?? value
  state.set(value, result)
  return result
}

function peelAllDrafts(value: unknown): { value: unknown; peeled: boolean } {
  let cur = value
  let peeled = false
  while (cur !== null && typeof cur === 'object') {
    const read = draftRaw.get(cur)
    if (!read) break
    cur = read()
    peeled = true
  }
  return { value: cur, peeled }
}

function unwrapDraftCyclic(root: unknown): unknown {
  const rootPeeled = peelAllDrafts(root).value
  if (rootPeeled === null || typeof rootPeeled !== 'object' || !isPatchable(rootPeeled)) return rootPeeled
  const visited = new WeakSet<object>([rootPeeled])
  const queue: object[] = [rootPeeled]
  const dirty = new Set<object>()
  const reverseEdges = new Map<object, Set<object>>()
  while (queue.length) {
    const node = queue.pop()!
    const isArr = Array.isArray(node)
    for (const key of Reflect.ownKeys(node)) {
      if (isArr && key === 'length') continue
      const desc = Reflect.getOwnPropertyDescriptor(node, key)
      if (!desc || !('value' in desc)) continue
      const { value: inner, peeled } = peelAllDrafts(desc.value)
      if (peeled) dirty.add(node)
      if (inner !== null && typeof inner === 'object' && isPatchable(inner)) {
        let parents = reverseEdges.get(inner)
        if (!parents) reverseEdges.set(inner, (parents = new Set()))
        parents.add(node)
        if (!visited.has(inner)) {
          visited.add(inner)
          queue.push(inner)
        }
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
    copies.set(
      node,
      Array.isArray(node)
        ? new Array(node.length)
        : Object.getPrototypeOf(node) === null
          ? Object.create(null)
          : {},
    )
  }
  const resolve = (v: unknown): unknown => {
    const inner = peelAllDrafts(v).value
    return inner !== null && typeof inner === 'object' ? (copies.get(inner) ?? inner) : inner
  }
  for (const [node, copy] of copies) {
    const isArr = Array.isArray(node)
    for (const key of Reflect.ownKeys(node)) {
      if (isArr && key === 'length') continue
      const desc = Reflect.getOwnPropertyDescriptor(node, key)
      if (!desc) continue
      Object.defineProperty(copy, key, 'value' in desc ? { ...desc, value: resolve(desc.value) } : desc)
    }
  }
  return resolve(root)
}

interface ElementSlot {
  origin: object
  lastArr: unknown[]
  index: number | undefined
  lastNode: unknown
  overwritten: boolean
}

interface DraftStep {
  resolve(): { keys: string[] | undefined; node: unknown }
  afterChildWrite?(): void
  afterSelfArrayMutate?(): void
  childSlots?: Set<ElementSlot>
}

function findByOrigin(arr: readonly unknown[], origin: object): number | undefined {
  for (let i = 0; i < arr.length; i++) {
    if (hasOwn(arr, i) && originOf(arr[i]) === origin) return i
  }
  return undefined
}

/**
 * Wrap `value` so assignments at any depth are reported to `write(keys, next)`.
 * `read` returns the latest value (pending writes included), so `draft.style ??= {}; draft.style.color = 'red'` works.
 */
export function createPatchDraft(
  read: () => unknown,
  write: (keys: string[], value: unknown, kind: DraftWriteKind) => void,
  scope?: DraftScope,
  keys: string[] = [],
  internalStep?: DraftStep,
  initialHint?: unknown,
): any {
  const step: DraftStep = internalStep ?? {
    resolve() {
      let node: any = read()
      for (const key of keys) {
        node = node != null && typeof node === 'object' && hasOwn(node, key) ? node[key] : undefined
      }
      return { keys, node }
    },
  }
  const current = (): any => step.resolve().node
  const initial = initialHint !== undefined ? initialHint : current()
  const target: object = Array.isArray(initial) ? [] : {}

  const syncSlotsBeforeArrayMutate = (live: unknown[]) => {
    if (!step.childSlots || step.resolve().node === live) return
    for (const slot of step.childSlots) {
      if (!slot.overwritten && slot.index !== undefined && slot.index < live.length && hasOwn(live, slot.index)) {
        const elem = live[slot.index]
        if (isPatchable(elem)) carryOrigin(slot.origin, elem)
      }
    }
  }

  const noteSlotOverwrite = (idx: number, rawNext: unknown) => {
    if (!step.childSlots) return
    const nextOrigin = originOf(rawNext)
    for (const slot of step.childSlots) {
      if (slot.index === idx && nextOrigin !== slot.origin) {
        slot.overwritten = true
        slot.index = undefined
      }
    }
  }

  const proxy = new Proxy(target, {
    get(_t, prop) {
      const node = current()
      // `for…of` calls `arr[Symbol.iterator]()` with the proxy as `this`, so elements come back as drafts.
      if (typeof prop === 'symbol') {
        if (Array.isArray(node) && prop === Symbol.iterator) return Array.prototype[Symbol.iterator]
        return node?.[prop]
      }
      if ((prop === '__proto__' || prop === 'constructor' || prop === 'prototype') && (!node || !hasOwn(node, prop))) {
        return undefined
      }
      const value = node?.[prop]
      if (Array.isArray(node) && typeof prop === 'string' && typeof value === 'function') {
        if (ARRAY_MUTATORS.has(prop)) {
          return (...args: unknown[]) => {
            if (!isDraftActive(scope)) return RETURNS_PROXY.has(prop) ? proxy : undefined
            // Re-read at call time so `push(a); push(b)` and a saved method both see earlier writes this pass.
            const resolved = step.resolve()
            const live = resolved.node
            const method = (Array.prototype as unknown as Record<string, (this: unknown, ...a: unknown[]) => unknown>)[prop]!
            const unwrappedArgs = args.map((arg) => unwrapDraft(arg))
            if (!Array.isArray(live)) return method.apply(live, unwrappedArgs)
            if (!resolved.keys) return RETURNS_PROXY.has(prop) ? proxy : undefined
            syncSlotsBeforeArrayMutate(live)
            const copy = live.slice()
            const ret = method.apply(copy, unwrappedArgs)
            write(resolved.keys, copy, 'mutate')
            step.afterSelfArrayMutate?.()
            step.afterChildWrite?.()
            return RETURNS_PROXY.has(prop) ? proxy : ret
          }
        }
        if (ARRAY_LOCATORS.has(prop)) {
          return (search: unknown, ...rest: unknown[]) => {
            const live = current()
            const raw = peelLookupTarget(search)
            const method = (Array.prototype as unknown as Record<string, (this: unknown, ...a: unknown[]) => unknown>)[prop]!
            return Reflect.apply(method, live, [raw, ...rest])
          }
        }
        const method = (Array.prototype as unknown as Record<string, (this: unknown, ...a: unknown[]) => unknown>)[prop]
        // `this` is the proxy: `forEach` / `map` / `at` / `filter` read elements through `get`.
        if (typeof method === 'function') return (...args: unknown[]) => Reflect.apply(method, proxy, args)
        return value.bind(node)
      }
      if (!isPatchable(value)) return value
      const idx = Array.isArray(node) ? arrayIndex(prop) : undefined
      if (idx !== undefined && Array.isArray(node)) {
        const slot: ElementSlot = {
          origin: originOf(value)!,
          lastArr: node,
          index: idx,
          lastNode: value,
          overwritten: false,
        }
        ;(step.childSlots ??= new Set()).add(slot)
        const elemStep: DraftStep = {
          resolve() {
            const parent = step.resolve()
            if (!parent.keys || !Array.isArray(parent.node)) return { keys: undefined, node: slot.lastNode }
            const liveArr = parent.node
            let at = slot.index
            const matchesAt = (i: number | undefined) =>
              i !== undefined && i < liveArr.length && hasOwn(liveArr, i) && originOf(liveArr[i]) === slot.origin
            if (!matchesAt(at)) {
              const found = findByOrigin(liveArr, slot.origin)
              if (found !== undefined) {
                at = found
                slot.overwritten = false
              } else if (
                !slot.overwritten &&
                at !== undefined &&
                at < liveArr.length &&
                hasOwn(liveArr, at) &&
                isPatchable(liveArr[at]) &&
                step.resolve().node !== liveArr
              ) {
                // Sparse UI PatchTree synthesizes a fresh array on each read when no array mutator has replaced it.
              } else {
                at = undefined
              }
              slot.index = at
            }
            slot.lastArr = liveArr
            if (at === undefined) return { keys: undefined, node: slot.lastNode }
            const liveElem = liveArr[at]
            slot.lastNode = liveElem
            return { keys: [...parent.keys, String(at)], node: liveElem }
          },
          afterChildWrite() {
            const parent = step.resolve()
            if (Array.isArray(parent.node) && slot.index !== undefined && slot.index < parent.node.length && hasOwn(parent.node, slot.index)) {
              slot.lastNode = parent.node[slot.index]
              slot.lastArr = parent.node
            }
            step.afterChildWrite?.()
          },
          afterSelfArrayMutate() {
            const parent = step.resolve()
            if (Array.isArray(parent.node) && slot.index !== undefined && slot.index < parent.node.length && hasOwn(parent.node, slot.index)) {
              const updated = parent.node[slot.index]
              if (isPatchable(updated)) carryOrigin(slot.origin, updated)
              slot.lastNode = updated
              slot.lastArr = parent.node
            }
          },
        }
        return createPatchDraft(read, write, scope, [], elemStep, value)
      }
      const propStep: DraftStep = {
        resolve() {
          const parent = step.resolve()
          const pNode = parent.node
          const child = pNode != null && typeof pNode === 'object' && hasOwn(pNode, prop) ? (pNode as Record<string, unknown>)[prop] : undefined
          return { keys: parent.keys ? [...parent.keys, prop] : undefined, node: child }
        },
        afterChildWrite() {
          step.afterChildWrite?.()
        },
      }
      return createPatchDraft(read, write, scope, [], propStep, value)
    },
    set(_t, prop, value) {
      if (!isDraftActive(scope)) return true
      const resolved = step.resolve()
      if (!resolved.keys) return true
      const node = resolved.node
      // `arr.length = 0` must store a shorter array, not a patch object that merely has a `length` key.
      if (Array.isArray(node) && prop === 'length') {
        syncSlotsBeforeArrayMutate(node)
        const copy = node.slice()
        const prev = copy.length
        copy.length = value as number
        // Growing `length` leaves holes. Own `undefined` slots keep the copy dense.
        for (let i = prev; i < copy.length; i++) copy[i] = undefined
        write(resolved.keys, unwrapDraft(copy), 'mutate')
        step.afterSelfArrayMutate?.()
        step.afterChildWrite?.()
        return true
      }
      const unwrapped = unwrapDraft(value)
      const idx = Array.isArray(node) && typeof prop === 'string' ? arrayIndex(prop) : undefined
      if (idx !== undefined) noteSlotOverwrite(idx, unwrapped)
      write([...resolved.keys, String(prop)], unwrapped, 'set')
      step.afterChildWrite?.()
      return true
    },
    deleteProperty(_t, prop) {
      if (!isDraftActive(scope)) return true
      const resolved = step.resolve()
      if (!resolved.keys) return true
      if (typeof prop === 'string') {
        const index = arrayIndex(prop)
        if (index !== undefined) {
          const node = resolved.node
          if (Array.isArray(node)) {
            // Native `delete arr[i]`: one hole, same `length`, later indexes stay put.
            // At or past `length`, or on a hole, JavaScript changes nothing.
            if (hasArrayIndex(node, index)) {
              noteSlotOverwrite(index, DELETE)
              write([...resolved.keys, prop], DELETE, 'delete')
              step.afterChildWrite?.()
            }
            return true
          }
        }
      }
      write([...resolved.keys, String(prop)], DELETE, 'delete')
      step.afterChildWrite?.()
      return true
    },
    has(_t, prop) {
      const node = current()
      return node != null && prop in node
    },
    ownKeys() {
      const node = current()
      const own = node == null ? [] : Reflect.ownKeys(node)
      // A proxy over an array target must report `length` (non-configurable on the target).
      return Array.isArray(target) && !own.includes('length') ? [...own, 'length'] : own
    },
    getOwnPropertyDescriptor(_t, prop) {
      const node = current()
      if (Array.isArray(target) && prop === 'length') {
        return { value: Array.isArray(node) ? node.length : 0, writable: true, enumerable: false, configurable: false }
      }
      if (node == null) return undefined
      const desc = Reflect.getOwnPropertyDescriptor(node, prop)
      if (!desc) return undefined
      return { configurable: true, enumerable: !!desc.enumerable, writable: true, value: (this as any).get(_t, prop) }
    },
  })
  draftRaw.set(proxy, current)
  return proxy
}

function peelLookupTarget(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  const read = draftRaw.get(value)
  const raw = read ? read() : value
  return (typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production' ? peelReadonly(raw) : raw
}
