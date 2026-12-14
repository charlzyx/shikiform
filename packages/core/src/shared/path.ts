import { ShikiUsageError } from '../errors'
import { arrayIndex, removeArrayIndex, writeArrayIndex } from './dense-array'
import { hasOwn } from './has-own'

const ORIGIN = new WeakMap<object, object>()

/** Underlying logical identity preserved across copy-on-write updates (`setAt`, `deleteAt`, `setIn`). */
export function originOf(value: unknown): object | undefined {
  if (value === null || typeof value !== 'object') return undefined
  return ORIGIN.get(value) ?? value
}

export function carryOrigin(from: unknown, to: unknown): void {
  if (from && to && typeof from === 'object' && typeof to === 'object' && from !== to) {
    ORIGIN.set(to, ORIGIN.get(from) ?? from)
  }
}

function formatPath(segments: readonly string[]): string {
  let out = ''
  for (const seg of segments) out = appendValueKey(out, seg)
  return out
}

/** Parent path, or `null` for a root field. */
export function parentPath(path: string): string | null {
  if (!path) return null
  if (!path.includes('[')) {
    const i = path.lastIndexOf('.')
    return i < 0 ? null : path.slice(0, i)
  }
  const parts = pathSegments(path)
  return parts.length <= 1 ? null : formatPath(parts.slice(0, -1))
}

/** `path`, each ancestor, then the root `''` (inherited flags: visible, disabled, readOnly, omit). */
export function selfAndAncestors(path: string): string[] {
  const out: string[] = []
  for (let cursor: string | null = path; cursor; cursor = parentPath(cursor)) out.push(cursor)
  out.push('')
  return out
}

export function joinPath(parent: string, key: string): string {
  if (!key) return parent
  if (!parent) return key
  return key.startsWith('[') ? `${parent}${key}` : `${parent}.${key}`
}

/** Keep a literal key intact until the writer can reject paths the dot index cannot represent. */
export function appendValueKey(parent: string, key: string): string {
  if (!key || /[.\[\]]/.test(key)) return parent + '[' + JSON.stringify(key) + ']'
  return parent ? parent + '.' + key : key
}

export function assertUnambiguousWritePath(path: string): void {
  if ((path.includes('[') || path.includes(']')) && hasAmbiguousBracketKey(path)) {
    throw new ShikiUsageError(
      `Cannot write ${JSON.stringify(path)}: field keys containing ".", "[" or "]" cannot be written by path. ` +
      'Replace the containing object to update that key.',
    )
  }
}

function hasAmbiguousBracketKey(path: string): boolean {
  // Quoted brackets containing ".", "[" or "]" are always ambiguous.
  // Unquoted brackets containing ".", "[" or "]" are also ambiguous, except unquoted numeric float indices
  // like `items[1.5]` which are reported as invalid array indices when targeting an array.
  let i = 0
  while (i < path.length) {
    const ch = path[i]!
    if (ch === ']') return true
    if (ch !== '[') {
      i += 1
      continue
    }
    let cursor = i + 1
    while (cursor < path.length && /\s/.test(path[cursor]!)) cursor += 1
    const quote = path[cursor]
    if (quote === "'" || quote === '"') {
      const parsed = readQuotedBracket(path, cursor, quote)
      if (parsed) {
        if (/[.\[\]]/.test(parsed.key)) return true
        i = parsed.next
        continue
      }
    }
    const end = path.indexOf(']', i + 1)
    if (end < 0) return true
    const inner = path.slice(i + 1, end).trim()
    if (/[.\[\]]/.test(inner) && !/^-?\d+\.\d+$/.test(inner)) return true
    i = end + 1
  }
  return false
}

function decodeEscape(path: string, slash: number): { char: string; next: number } {
  const esc = path[slash + 1]!
  switch (esc) {
    case 'n': return { char: '\n', next: slash + 2 }
    case 'r': return { char: '\r', next: slash + 2 }
    case 't': return { char: '\t', next: slash + 2 }
    case 'b': return { char: '\b', next: slash + 2 }
    case 'f': return { char: '\f', next: slash + 2 }
    case 'v': return { char: '\v', next: slash + 2 }
    case '0': return { char: '\0', next: slash + 2 }
    case '\\': return { char: '\\', next: slash + 2 }
    case '"': return { char: '"', next: slash + 2 }
    case "'": return { char: "'", next: slash + 2 }
    case '/': return { char: '/', next: slash + 2 }
    case 'x': {
      const hex = path.slice(slash + 2, slash + 4)
      if (/^[0-9a-fA-F]{2}$/.test(hex)) return { char: String.fromCharCode(parseInt(hex, 16)), next: slash + 4 }
      return { char: 'x', next: slash + 2 }
    }
    case 'u': {
      if (path[slash + 2] === '{') {
        const close = path.indexOf('}', slash + 3)
        if (close > slash + 3) {
          const hex = path.slice(slash + 3, close)
          if (/^[0-9a-fA-F]+$/.test(hex)) {
            const cp = parseInt(hex, 16)
            if (cp <= 0x10ffff) return { char: String.fromCodePoint(cp), next: close + 1 }
          }
        }
      }
      const hex = path.slice(slash + 2, slash + 6)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) return { char: String.fromCharCode(parseInt(hex, 16)), next: slash + 6 }
      return { char: 'u', next: slash + 2 }
    }
    default:
      return { char: esc, next: slash + 2 }
  }
}

function readQuotedBracket(path: string, quoteIdx: number, quote: string): { key: string; next: number } | undefined {
  let key = ''
  let j = quoteIdx + 1
  let closed = false
  while (j < path.length) {
    const c = path[j]!
    if (c === '\\' && j + 1 < path.length) {
      const decoded = decodeEscape(path, j)
      key += decoded.char
      j = decoded.next
      continue
    }
    if (c === quote) {
      closed = true
      j += 1
      break
    }
    key += c
    j += 1
  }
  if (!closed) return undefined
  while (j < path.length && /\s/.test(path[j]!)) j += 1
  if (path[j] !== ']') return undefined
  return { key, next: j + 1 }
}

/**
 * Lodash-style path segments. `a.b[0].c` and `a['b-c']` become `['a', 'b', '0', 'c']` / `['a', 'b-c']`.
 * A path with no brackets is split on `.` unchanged (including empty segments).
 */
export function pathSegments(path: string): string[] {
  if (!path) return []
  if (!path.includes('[')) return path.split('.')
  const out: string[] = []
  let i = 0
  let token = ''
  const push = () => {
    if (token) out.push(token)
    token = ''
  }
  while (i < path.length) {
    const ch = path[i]!
    if (ch === '.') {
      push()
      i += 1
      continue
    }
    if (ch === '[') {
      push()
      let cursor = i + 1
      while (cursor < path.length && /\s/.test(path[cursor]!)) cursor += 1
      const quote = path[cursor]
      if (quote === "'" || quote === '"') {
        const parsed = readQuotedBracket(path, cursor, quote)
        if (parsed) {
          out.push(parsed.key)
          i = parsed.next
          continue
        }
      }
      const end = path.indexOf(']', i + 1)
      if (end < 0) {
        token = path.slice(i)
        push()
        break
      }
      let inner = path.slice(i + 1, end).trim()
      if ((inner.startsWith("'") && inner.endsWith("'") && inner.length >= 2) || (inner.startsWith('"') && inner.endsWith('"') && inner.length >= 2)) {
        inner = inner.slice(1, -1)
      }
      out.push(inner)
      i = end + 1
      continue
    }
    token += ch
    i += 1
  }
  push()
  return out
}

/** `a.b[0].c` / `a['name']` → `a.b.0.c` / `a.name`. Keep literal keys that cannot be represented in dot notation. */
export function normalizePath(path: string): string {
  if (!path.includes('[')) return path
  return formatPath(pathSegments(path))
}

export function getAt(root: unknown, path: string): unknown {
  if (!path) return root
  let cur: unknown = root
  for (const part of pathSegments(path)) {
    if (cur == null || typeof cur !== 'object' || !hasOwn(cur, part)) return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return cur
}

function copyWithOwnKey(base: Record<string, unknown> | undefined, key: string, value: unknown): Record<string, unknown> {
  const copy: Record<string, unknown> = base ? { ...base } : {}
  Object.defineProperty(copy, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
  if (base) carryOrigin(base, copy)
  return copy
}

export function setAt<T>(root: T, path: string, value: unknown): T {
  const parts = pathSegments(path)
  if (!parts.length) return value as T
  const write = (node: unknown, index: number): unknown => {
    const key = parts[index]!
    const last = index === parts.length - 1
    const nextIsIndex = !last && arrayIndex(parts[index + 1] ?? '') !== undefined
    if (Array.isArray(node)) {
      const at = arrayIndex(key)
      if (at === undefined) return node
      const copy = node.slice()
      const current = hasOwn(copy, at) ? copy[at] : undefined
      const next = last ? value : write(current ?? (nextIsIndex ? [] : {}), index + 1)
      // `copy[at] = next` when `at > length` is a hole. Fill the gap with `undefined`.
      writeArrayIndex(copy, at, next)
      carryOrigin(node, copy)
      return copy
    }
    const obj = node && typeof node === 'object' ? (node as Record<string, unknown>) : undefined
    const current = obj && hasOwn(obj, key) ? obj[key] : undefined
    const next = last ? value : write(current ?? (nextIsIndex ? [] : {}), index + 1)
    return copyWithOwnKey(obj, key, next)
  }
  return write(root, 0) as T
}

export function deleteAt<T>(root: T, path: string, keepArrayIndex = false): T {
  const parts = pathSegments(path)
  if (!parts.length) return root
  const write = (node: unknown, index: number): unknown => {
    if (node == null || typeof node !== 'object') return node
    const key = parts[index]!
    // Omitting an absent field must not create an object key or array slot.
    if (!hasOwn(node, key)) return node
    if (index === parts.length - 1) {
      if (Array.isArray(node)) {
        const at = arrayIndex(key)
        if (at === undefined) return node
        const copy = node.slice()
        // Submit omit compacts an index: the tail shifts. The language `delete` operator
        // leaves a hole (`setIn` + `DELETE`); assigning `undefined` would keep an empty slot.
        // A picked descendant can require its original index. Leave a hole in that projection.
        if (!keepArrayIndex) removeArrayIndex(copy, at)
        else delete copy[at]
        carryOrigin(node, copy)
        return copy
      }
      const obj = { ...(node as Record<string, unknown>) }
      delete obj[key]
      carryOrigin(node, obj)
      return obj
    }
    if (Array.isArray(node)) {
      const at = arrayIndex(key)
      if (at === undefined) return node
      const copy = node.slice()
      copy[at] = write(copy[at], index + 1)
      carryOrigin(node, copy)
      return copy
    }
    const obj = node as Record<string, unknown>
    return copyWithOwnKey(obj, key, write(obj[key], index + 1))
  }
  return write(root, 0) as T
}
