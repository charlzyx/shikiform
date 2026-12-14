import { isPatchable } from '../draft/patch'
import { copyData } from '../draft/plain-clone'
import { peelReadonly } from '../draft/readonly'
import { hasOwn } from '../shared/has-own'
import { appendValueKey, getAt, joinPath, normalizePath, pathSegments, setAt } from '../shared/path'

/** Enough of the field store to tell an own `omit` from one inherited from an ancestor. */
interface OmitSource {
  fields: { keys(): Iterable<string> }
  own(path: string, name: 'omit'): boolean | undefined
}

interface OmitNode {
  omitSelf?: boolean
  children?: Map<string, OmitNode>
}

/** Build a path trie of own-omitted descendants under `root`. The requested root itself is retained. */
function buildOmitTrie(source: OmitSource, root: string): OmitNode | undefined {
  const rootSegs = root ? pathSegments(root) : undefined
  let trie: OmitNode | undefined
  for (const path of source.fields.keys()) {
    if (!path || source.own(path, 'omit') !== true) continue
    let segments: string[]
    if (!rootSegs) {
      segments = pathSegments(path)
    } else {
      const allSegs = pathSegments(path)
      if (allSegs.length <= rootSegs.length) continue
      let matches = true
      for (let i = 0; i < rootSegs.length; i++) {
        if (allSegs[i] !== rootSegs[i]) {
          matches = false
          break
        }
      }
      if (!matches) continue
      segments = allSegs.slice(rootSegs.length)
    }
    if (!segments.length) continue
    let node = (trie ??= {})
    for (const seg of segments) {
      let next = node.children?.get(seg)
      if (!next) {
        next = {}
        ;(node.children ??= new Map()).set(seg, next)
      }
      node = next
    }
    node.omitSelf = true
  }
  return trie
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return isPatchable(value) && !Array.isArray(value)
}

/** Single-pass clone that skips omitted subtrees and compacts omitted array slots in O(N). */
function stripCopy(
  node: unknown,
  omit: OmitNode | undefined,
  absPath: string,
  keepIndexesAt: ReadonlySet<string> | undefined,
  seen: WeakMap<object, unknown>,
  ancestors: Map<object, unknown>,
): unknown {
  if ((typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production') node = peelReadonly(node)
  if (node === null || typeof node !== 'object') return node
  if (ancestors.has(node)) return ancestors.get(node)
  const hasOmit = !!omit?.children
  if (!hasOmit) {
    const cached = seen.get(node)
    if (cached !== undefined) return cached
  }
  if (node instanceof Date) {
    const copy = new Date(node.getTime())
    if (!hasOmit) seen.set(node, copy)
    return copy
  }
  if (node instanceof Map) {
    const copy = new Map()
    if (!hasOmit) seen.set(node, copy)
    ancestors.set(node, copy)
    try {
      for (const [k, v] of node) {
        copy.set(
          stripCopy(k, undefined, '', keepIndexesAt, seen, ancestors),
          stripCopy(v, undefined, '', keepIndexesAt, seen, ancestors),
        )
      }
    } finally {
      ancestors.delete(node)
    }
    return copy
  }
  if (node instanceof Set) {
    const copy = new Set()
    if (!hasOmit) seen.set(node, copy)
    ancestors.set(node, copy)
    try {
      for (const item of node) copy.add(stripCopy(item, undefined, '', keepIndexesAt, seen, ancestors))
    } finally {
      ancestors.delete(node)
    }
    return copy
  }
  if (Array.isArray(node)) {
    if (!hasOmit) {
      const copy = new Array(node.length)
      seen.set(node, copy)
      ancestors.set(node, copy)
      try {
        for (let i = 0; i < node.length; i++) {
          if (hasOwn(node, i)) copy[i] = stripCopy(node[i], undefined, '', keepIndexesAt, seen, ancestors)
        }
      } finally {
        ancestors.delete(node)
      }
      return copy
    }
    const keepIndex = keepIndexesAt?.has(absPath) ?? false
    const copy: unknown[] = keepIndex ? new Array(node.length) : []
    const children = omit!.children!
    ancestors.set(node, copy)
    try {
      let outIdx = 0
      for (let i = 0; i < node.length; i++) {
        if (!hasOwn(node, i)) {
          if (!keepIndex) outIdx++
          continue
        }
        const key = String(i)
        const child = children.get(key)
        if (child?.omitSelf) continue
        const cloned = stripCopy(node[i], child, child ? joinPath(absPath, key) : '', keepIndexesAt, seen, ancestors)
        if (keepIndex) copy[i] = cloned
        else copy[outIdx++] = cloned
      }
      if (!keepIndex) copy.length = outIdx
    } finally {
      ancestors.delete(node)
    }
    return copy
  }
  if (!isPlainRecord(node)) {
    if (!hasOmit) return node
    let hasOmitKey = false
    for (const key of omit!.children!.keys()) {
      if (hasOwn(node, key)) {
        hasOmitKey = true
        break
      }
    }
    if (!hasOmitKey) return node
  }
  const copy: Record<string, unknown> = {}
  if (!hasOmit) seen.set(node, copy)
  ancestors.set(node, copy)
  try {
    const children = omit?.children
    for (const key of Object.keys(node)) {
      const child = children?.get(key)
      if (child?.omitSelf) continue
      const nextPath = child?.children ? appendValueKey(absPath, key) : ''
      Object.defineProperty(copy, key, {
        value: stripCopy((node as Record<string, unknown>)[key], child, nextPath, keepIndexesAt, seen, ancestors),
        enumerable: true,
        configurable: true,
        writable: true,
      })
    }
  } finally {
    ancestors.delete(node)
  }
  return copy
}

/**
 * Clone of the value at `path` (the whole value when `path` is `''`) with omitted descendants removed.
 * The path itself is kept.
 */
export function submitValueAt(values: unknown, source: OmitSource, path = '', keepIndexesAt?: ReadonlySet<string>): unknown {
  const root = normalizePath(path)
  if (!root && source.own('', 'omit') === true) return {}
  const target = root ? getAt(values, root) : values
  const omit = buildOmitTrie(source, root)
  if (!omit) return copyData(target)
  return stripCopy(target, omit, root, keepIndexesAt, new WeakMap(), new Map())
}

/** What `validate` resolves: the whole submit value, one path, or a nested pick. */
export function validateResult(values: unknown, source: OmitSource, path?: string | readonly string[]): unknown {
  if (path == null || path === '') return submitValueAt(values, source)
  if (typeof path === 'string') return submitValueAt(values, source, path)
  return pickSubmitValues(values, source, path)
}

/** Nested pick in original coordinates wherever an explicit descendant overlaps an array projection. */
function pickSubmitValues(values: unknown, source: OmitSource, paths: readonly string[]): unknown {
  const ordered = paths.map(normalizePath).sort((a, b) => a.length - b.length)
  const keepIndexesAt = new Set<string>()
  for (const key of ordered) {
    let parent = ''
    for (const segment of pathSegments(key)) {
      keepIndexesAt.add(parent)
      parent = appendValueKey(parent, segment)
    }
  }
  let out: unknown = {}
  for (const key of ordered) {
    const value = submitValueAt(values, source, key, keepIndexesAt)
    out = key ? setAt(out, key, value) : value
  }
  return out
}
