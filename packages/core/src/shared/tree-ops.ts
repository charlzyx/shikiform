import { copyData } from '../draft/plain-clone'
import { formatMessage, type FormMessages } from '../validation/messages'
import { getAt, normalizePath } from './path'

/** Index path of a tree node. Depth is `pos.length`. The last entry is the sibling index. */
export type Pos = readonly number[]

/** Stable string for a `pos`, used as a React key when a node has no id. `posKey([0, 2])` is `'0.2'`. */
export function posKey(pos: Pos): string {
  return pos.join('.')
}

/** True when both index paths are the same length and the same indexes. */
export function samePos(a: Pos, b: Pos): boolean {
  return a.length === b.length && a.every((n, i) => n === b[i])
}

/** True when `pos` is `prefix` or a node inside that subtree. */
export function isPosPrefix(prefix: Pos, pos: Pos): boolean {
  if (prefix.length > pos.length) return false
  for (let i = 0; i < prefix.length; i++) if (prefix[i] !== pos[i]) return false
  return true
}

/**
 * Data path of a node.
 * `pathOf('menus', [0, 2, 1])` → `menus.0.children.2.children.1`.
 */
export function pathOf(root: string, pos: Pos, childrenKey = 'children'): string {
  let path = normalizePath(root)
  for (let i = 0; i < pos.length; i++) {
    path += `.${pos[i]}`
    if (i < pos.length - 1) path += `.${childrenKey}`
  }
  return path
}

/** Inverse of {@link pathOf}. Returns `undefined` when `path` is not under `root`. */
export function posOf(root: string, path: string, childrenKey = 'children'): Pos | undefined {
  root = normalizePath(root)
  path = normalizePath(path)
  if (path === root) return []
  if (!path.startsWith(root + '.')) return undefined
  const parts = path.slice(root.length + 1).split('.')
  const pos: number[] = []
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) {
      if (!/^\d+$/.test(parts[i]!)) return undefined
      pos.push(Number(parts[i]))
    } else if (parts[i] !== childrenKey) {
      return undefined
    }
  }
  return pos
}

/**
 * First `pos` whose node matches `pred`, walking depth-first.
 * `childrenKey` defaults to `'children'`. Returns `undefined` when nothing matches.
 */
export function findPos(
  nodes: unknown,
  pred: (node: any, pos: Pos) => boolean,
  childrenKey = 'children',
  prefix: number[] = [],
): Pos | undefined {
  if (!Array.isArray(nodes)) return undefined
  for (let i = 0; i < nodes.length; i++) {
    const pos = [...prefix, i]
    const node = nodes[i]
    if (pred(node, pos)) return pos
    const children = node && typeof node === 'object' ? (node as Record<string, unknown>)[childrenKey] : undefined
    const nested = findPos(children, pred, childrenKey, pos)
    if (nested) return nested
  }
  return undefined
}

/** Node at `pos`, or `undefined` when the path walks off the tree. The node is untyped. */
export function getNode(nodes: unknown, pos: Pos, childrenKey = 'children'): any {
  let list = nodes as any[]
  let node: any
  for (let d = 0; d < pos.length; d++) {
    if (!Array.isArray(list)) return undefined
    node = list[pos[d]!]
    if (d < pos.length - 1) list = node?.[childrenKey]
  }
  return node
}

/** Result of {@link moveNode}. `tree` is a new array when `ok`. The input is not mutated. */
export interface TreeMoveResult {
  ok: boolean
  /** Next tree when `ok`. The input tree is not mutated. */
  tree?: any[]
  reason?: string
}

export interface CanMoveArgs {
  from: Pos
  to: Pos
  node: any
  toParent: any
}

/**
 * Move `from` to target coordinate `to` (both in the current tree's coordinate space).
 * - Moving a node into itself or its descendant (`isPosPrefix(from, to)`) is refused (`treeIntoSelf`).
 * - `to.slice(0, -1)` names the target parent in `nodes`; if removing `from` shifts an ancestor of that parent,
 *   the parent coordinate is adjusted automatically so moving `[..., i]` into its next sibling `[..., i + 1, 0]` works.
 * - Within the same parent, `to[to.length - 1]` is the final sibling index; across parents, it is the insertion index
 *   in the target parent's children list. A missing children array on an existing target parent is created.
 * Refusal reasons come from `messages` (`treeIntoSelf` …), then the app defaults.
 */
export function moveNode(
  nodes: any[],
  from: Pos,
  to: Pos,
  childrenKey = 'children',
  canMove?: (args: CanMoveArgs) => string | null | undefined,
  messages?: Partial<FormMessages>,
): TreeMoveResult {
  const result = moveTreeNode(nodes, from, to, childrenKey, canMove, messages)
  if (result.tree) result.tree = copyData(result.tree)
  return result
}

/** Adjust a pre-removal parent coordinate after removing `from`. */
function adjustParentPos(from: Pos, parentPos: Pos): Pos {
  const depth = from.length - 1
  if (parentPos.length < from.length) return parentPos
  for (let i = 0; i < depth; i++) {
    if (parentPos[i] !== from[i]) return parentPos
  }
  if (parentPos[depth]! <= from[depth]!) return parentPos
  const adjusted = parentPos.slice()
  adjusted[depth] = adjusted[depth]! - 1
  return adjusted
}

export function moveTreeNode(
  nodes: any[],
  from: Pos,
  to: Pos,
  childrenKey: string,
  canMove?: (args: CanMoveArgs) => string | null | undefined,
  messages?: Partial<FormMessages>,
  onCopy?: (from: object, to: object) => void,
): TreeMoveResult {
  const refuse = (key: 'treeEmptyPos' | 'treeIntoSelf' | 'treeSourceMissing' | 'treeTargetMissing'): TreeMoveResult => ({
    ok: false,
    reason: formatMessage(messages, key, { from, to }),
  })
  if (!from.length || !to.length) return refuse('treeEmptyPos')
  if (isPosPrefix(from, to)) return refuse('treeIntoSelf')
  const node = getNode(nodes, from, childrenKey)
  if (node == null) return refuse('treeSourceMissing')
  const parentPos = to.slice(0, -1)
  if (parentPos.length && isPosPrefix(from, parentPos)) return refuse('treeIntoSelf')
  const removed = deleteNode(nodes, from, childrenKey, onCopy)
  if (!removed) return refuse('treeSourceMissing')
  const targetParent = adjustParentPos(from, parentPos)
  if (canMove) {
    const toParent = targetParent.length ? getNode(removed, targetParent, childrenKey) : null
    if (targetParent.length && toParent == null) return refuse('treeTargetMissing')
    const reason = canMove({ from, to, node, toParent })
    if (reason) return { ok: false, reason }
  }
  const tree = editSiblings(removed, targetParent, childrenKey, (siblings) => {
    const index = Math.min(Math.max(to[to.length - 1]!, 0), siblings.length)
    siblings.splice(index, 0, node)
  }, true, 0, onCopy)
  return tree ? { ok: true, tree } : refuse('treeTargetMissing')
}

/** Insert `node` at `pos`. Creates a missing children array on an existing parent. */
export function insertNode(
  nodes: any[], pos: Pos, node: unknown, childrenKey: string, onCopy?: (from: object, to: object) => void,
): any[] | undefined {
  if (!pos.length) return undefined
  return editSiblings(nodes, pos.slice(0, -1), childrenKey, (siblings) => {
    const index = Math.min(Math.max(pos[pos.length - 1]!, 0), siblings.length)
    siblings.splice(index, 0, node)
  }, true, 0, onCopy)
}

/** Append `node` at the root or to the children of `parentPos`. */
export function pushNode(
  nodes: any[], node: unknown, parentPos: Pos | undefined, childrenKey: string, onCopy?: (from: object, to: object) => void,
): any[] | undefined {
  return editSiblings(nodes, parentPos ?? [], childrenKey, (siblings) => { siblings.push(node) }, true, 0, onCopy)
}

/** Remove the node at `pos`. Returns `undefined` when `pos` is empty or missing. */
export function deleteNode(
  nodes: any[], pos: Pos, childrenKey: string, onCopy?: (from: object, to: object) => void,
): any[] | undefined {
  return editNode(nodes, pos, childrenKey, (siblings, index) => { siblings.splice(index, 1) }, onCopy)
}

/** Replace the node at `pos`. Returns `undefined` when `pos` is empty or missing. */
export function replaceNode(
  nodes: any[], pos: Pos, node: unknown, childrenKey: string, onCopy?: (from: object, to: object) => void,
): any[] | undefined {
  return editNode(nodes, pos, childrenKey, (siblings, index) => { siblings[index] = node }, onCopy)
}

function editNode(
  nodes: any[], pos: Pos, childrenKey: string, edit: (siblings: any[], index: number) => void,
  onCopy?: (from: object, to: object) => void,
): any[] | undefined {
  if (!pos.length) return undefined
  const index = pos[pos.length - 1]!
  return editSiblings(nodes, pos.slice(0, -1), childrenKey, (siblings) => {
    if (index < 0 || index >= siblings.length) return false
    edit(siblings, index)
  }, false, 0, onCopy)
}

/** Copy only the ancestor nodes and child arrays on the way to the edited list. */
function editSiblings(
  nodes: any[], parent: Pos, childrenKey: string,
  edit: (siblings: any[]) => void | false, create = false, depth = 0,
  onCopy?: (from: object, to: object) => void,
): any[] | undefined {
  if (depth === parent.length) {
    const next = nodes.slice()
    return edit(next) === false ? undefined : next
  }
  const index = parent[depth]!
  const node = nodes[index]
  if (!node || typeof node !== 'object') return undefined
  const children = node[childrenKey]
  const list = Array.isArray(children) ? children : create && children == null ? [] : undefined
  if (!list) return undefined
  const nextChildren = editSiblings(list, parent, childrenKey, edit, create, depth + 1, onCopy)
  if (!nextChildren) return undefined
  const next = nodes.slice()
  const copied = { ...node, [childrenKey]: nextChildren }
  onCopy?.(node, copied)
  next[index] = copied
  return next
}

/** Where each row id sits, using `rowKey` (default `id`), or `fallbackId` for id-less object nodes. */
export function locateIds(
  nodes: unknown,
  root: string,
  childrenKey: string,
  rowKey: string,
  prefix: number[] = [],
  out = new Map<string, string>(),
  fallbackId?: (node: object, pos: Pos) => string | undefined,
): Map<string, string> {
  if (!Array.isArray(nodes)) return out
  nodes.forEach((node, i) => {
    const pos = [...prefix, i]
    const path = pathOf(root, pos, childrenKey)
    const obj = node && typeof node === 'object' ? (node as Record<string, unknown>) : undefined
    const raw = obj?.[rowKey]
    const id = raw != null ? String(raw) : obj ? fallbackId?.(obj, pos) : undefined
    if (id != null) out.set(id, path)
    const children = obj?.[childrenKey]
    if (Array.isArray(children)) locateIds(children, root, childrenKey, rowKey, pos, out, fallbackId)
  })
  return out
}

/**
 * Every node as `{ id, pos, path }`.
 * `id` is `rowKey` when the node has one, otherwise `fallbackId` or {@link posKey}.
 * `path` is the index path from {@link pathOf}.
 */
export function listPositions(
  nodes: unknown,
  root: string,
  childrenKey: string,
  rowKey: string,
  prefix: number[] = [],
  out: { id: string; pos: number[]; path: string }[] = [],
  fallbackId?: (node: object, pos: Pos) => string | undefined,
): { id: string; pos: number[]; path: string }[] {
  if (!Array.isArray(nodes)) return out
  nodes.forEach((node, i) => {
    const pos = [...prefix, i]
    const path = pathOf(root, pos, childrenKey)
    const obj = node && typeof node === 'object' ? (node as Record<string, unknown>) : undefined
    const raw = obj?.[rowKey]
    const id = raw != null ? String(raw) : (obj ? fallbackId?.(obj, pos) : undefined) ?? posKey(pos)
    out.push({ id, pos, path })
    const children = obj?.[childrenKey]
    if (Array.isArray(children)) listPositions(children, root, childrenKey, rowKey, pos, out, fallbackId)
  })
  return out
}

/** Final index of each old index after `move(from, to)` with final-index semantics. */
export function mapMoveIndex(index: number, from: number, to: number): number {
  if (index === from) return to
  if (from < to && index > from && index <= to) return index - 1
  if (from > to && index >= to && index < from) return index + 1
  return index
}

export function readRowId(row: unknown, index: number, rowKey?: string): string {
  if (row && typeof row === 'object') {
    const rec = row as Record<string, unknown>
    if (rowKey && rec[rowKey] != null) return String(rec[rowKey])
    if (rec.id != null) return String(rec.id)
  }
  return `#${index}`
}

export function scopeOf(path: string): {
  recordPath: string
  arrayPath: string
  index: number
  parentPath: string
} {
  const parts = path ? path.split('.') : []
  for (let i = parts.length - 1; i >= 0; i--) {
    if (!/^\d+$/.test(parts[i]!)) continue
    const index = Number(parts[i])
    const arrayPath = parts.slice(0, i).join('.')
    const recordPath = parts.slice(0, i + 1).join('.')
    let parent = ''
    for (let j = i - 1; j >= 0; j--) {
      if (/^\d+$/.test(parts[j]!)) {
        parent = parts.slice(0, j + 1).join('.')
        break
      }
    }
    if (!parent) {
      const dot = arrayPath.lastIndexOf('.')
      parent = dot >= 0 ? arrayPath.slice(0, dot) : ''
    }
    return { recordPath, arrayPath, index, parentPath: parent }
  }
  const dot = path.lastIndexOf('.')
  return { recordPath: dot >= 0 ? path.slice(0, dot) : '', arrayPath: '', index: -1, parentPath: '' }
}

export function valueAt(root: unknown, path: string): unknown {
  return getAt(root, path)
}
