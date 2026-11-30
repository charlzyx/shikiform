import { copyData } from '../draft/plain-clone'
import { arrayIndex } from '../shared/dense-array'
import { appendValueKey, deleteAt, getAt, joinPath, normalizePath, parentPath, pathSegments, setAt } from '../shared/path'

/** Enough of the field store to tell an own `omit` from one inherited from an ancestor. */
interface OmitSource {
  fields: { keys(): Iterable<string> }
  own(path: string, name: 'omit'): boolean | undefined
}

/** Removing an own-omitted path removes its entire subtree. The requested root itself is retained. */
function pathsToStrip(source: OmitSource, root: string): string[] {
  const prefix = root ? root + '.' : ''
  const out: string[] = []
  for (const path of source.fields.keys()) {
    if (path && path.startsWith(prefix) && source.own(path, 'omit') === true) out.push(path.slice(prefix.length))
  }
  // A child before its parent. Array indexes at one depth go high to low: `deleteAt` splices an
  // index, so a later lower index still names the element it did before that splice.
  return out.sort(compareStripPaths)
}

function compareStripPaths(a: string, b: string): number {
  const as = a.split('.')
  const bs = b.split('.')
  const shared = Math.min(as.length, bs.length)
  for (let i = 0; i < shared; i++) {
    if (as[i] === bs[i]) continue
    const ai = arrayIndex(as[i]!)
    const bi = arrayIndex(bs[i]!)
    // Group indexes together so a non-index key cannot break descending index order.
    if (ai !== undefined) return bi === undefined ? -1 : bi - ai
    if (bi !== undefined) return 1
    return as[i]! < bs[i]! ? -1 : 1
  }
  return bs.length - as.length
}

/**
 * Clone of the value at `path` (the whole value when `path` is `''`) with omitted descendants removed.
 * The path itself is kept. Deeper paths are removed first.
 */
export function submitValueAt(values: unknown, source: OmitSource, path = '', keepIndexesAt?: ReadonlySet<string>): unknown {
  const root = normalizePath(path)
  if (!root && source.own('', 'omit') === true) return {}
  let out = copyData(root ? getAt(values, root) : values)
  for (const rel of pathsToStrip(source, root)) {
    out = deleteAt(out, rel, keepIndexesAt?.has(joinPath(root, parentPath(rel) ?? '')))
  }
  return out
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
