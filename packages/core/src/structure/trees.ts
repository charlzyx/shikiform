import { copyData } from '../draft/plain-clone'
import { peelReadonly } from '../draft/readonly'
import type { Scheduler } from '../effects/scheduler'
import { getAt, joinPath, normalizePath, parentPath, setAt } from '../shared/path'
import type { FieldStore } from '../state/field-store'
import type { MoveResult } from '../types'
import type { FormMessages } from '../validation/messages'
import type { Validator } from '../validation/validator'
import { clearAncestorExternal, movedFieldPaths, priorRowPath, reindexById, type RowTransition } from './migrate'
import { deleteNode, insertNode, listPositions, locateIds, moveTreeNode, posKey, posOf, pushNode, replaceNode, type Pos } from '../shared/tree-ops'

export interface TreeConfig {
  childrenKey: string
  rowKey: string
  canMove?: (args: any) => string | null | undefined
}

/** Registered tree roots, `pos` lookup, and `moveTree` with field-model migration. */
export class TreeOps {
  private trees = new Map<string, TreeConfig>()
  private ident = new WeakMap<object, string>()
  private identN = 0
  private validator?: Validator
  private sharedNodeId?: (node: object) => string
  private sharedCarryNode?: (from: object, to: object) => void
  private carryPath?: (path: string, before: unknown, after: unknown) => void

  constructor(
    private readonly store: FieldStore<any>,
    private readonly scheduler: Scheduler,
    private readonly messages?: Partial<FormMessages>,
  ) {}

  attach(
    validator: Validator,
    nodeId: (node: object) => string,
    carryNode: (from: object, to: object) => void,
    carryPath: (path: string, before: unknown, after: unknown) => void,
  ): void {
    this.validator = validator
    this.sharedNodeId = nodeId
    this.sharedCarryNode = carryNode
    this.carryPath = carryPath
  }

  private nodeFallbackId = (node: object): string => {
    if (this.sharedNodeId) return `\0${this.sharedNodeId(node)}`
    if ((typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production') node = peelReadonly(node)
    let id = this.ident.get(node)
    if (!id) {
      id = `treeObj${++this.identN}`
      this.ident.set(node, id)
    }
    return `\0${id}`
  }

  private carryNode = (from: object, to: object): void => {
    if (this.sharedCarryNode) {
      this.sharedCarryNode(from, to)
      return
    }
    if (from === to) return
    if ((typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production') {
      from = peelReadonly(from)
      to = peelReadonly(to)
    }
    if (!this.ident.has(to)) this.ident.set(to, this.nodeFallbackId(from).slice(1))
  }

  /** Registered trees, including roots from `options.trees`. */
  entries(): Record<string, { childrenKey: string; rowKey: string; canMove?: TreeConfig['canMove'] }> {
    const out: Record<string, { childrenKey: string; rowKey: string; canMove?: TreeConfig['canMove'] }> = {}
    for (const [path, cfg] of this.trees) {
      out[path] = {
        childrenKey: cfg.childrenKey,
        rowKey: cfg.rowKey,
        ...(cfg.canMove ? { canMove: cfg.canMove } : {}),
      }
    }
    return out
  }

  register(path: string, spec: { childrenKey?: string; rowKey?: string; canMove?: TreeConfig['canMove'] } = {}): void {
    path = normalizePath(path)
    const prev = this.trees.get(path)
    this.trees.set(path, {
      childrenKey: spec.childrenKey ?? prev?.childrenKey ?? 'children',
      rowKey: spec.rowKey ?? prev?.rowKey ?? 'id',
      canMove: spec.canMove ?? prev?.canMove,
    })
  }

  /** A tree root addressed before React mounts, or seen with this children key. */
  note(path: string, childrenKey: string): void {
    const prev = this.trees.get(path)
    this.trees.set(path, { childrenKey, rowKey: prev?.rowKey ?? 'id', canMove: prev?.canMove })
  }

  /** Longest registered root that contains `path`. */
  root(path: string): string | undefined {
    let best: string | undefined
    for (const root of this.trees.keys()) {
      if ((path === root || path.startsWith(root + '.')) && (!best || root.length > best.length)) best = root
    }
    return best
  }

  config(path: string): TreeConfig {
    return this.trees.get(path) ?? this.trees.get(this.root(path) ?? '') ?? { childrenKey: 'children', rowKey: 'id' }
  }

  childRowKey(path: string): string | undefined {
    const root = this.root(path)
    const parent = parentPath(path)
    if (root === undefined || parent === null) return
    const { childrenKey, rowKey } = this.config(root)
    if (path === joinPath(parent, childrenKey) && posOf(root, parent, childrenKey)?.length) return rowKey
  }

  /** The running `walk` instance's pos for its own node, else the pos inside the registered tree. */
  readPos(path: string): Pos | undefined {
    const stack = this.scheduler.stack
    for (let i = stack.length - 1; i >= 0; i--) {
      const tracker = stack[i]
      if (tracker?.nodePath && tracker.nodePath === path && tracker.pos) return tracker.pos
    }
    const root = this.root(path)
    if (!root) return undefined
    return posOf(root, path, this.config(root).childrenKey)
  }

  move(path: string, from: Pos, to: Pos): MoveResult {
    const cfg = this.config(path)
    const before = this.arrayForEdit(path)
    const result = moveTreeNode(before, from, to, cfg.childrenKey, cfg.canMove, this.messages, this.carryNode)
    if (!result.ok || !result.tree) return { ok: false, reason: result.reason }
    this.commit(path, before, result.tree)
    return { ok: true }
  }

  /** Append `node` at the root, or as the last child of `parentPos`. A missing children array is created. */
  push(path: string, node: unknown, parentPos?: Pos): void {
    const cfg = this.config(path)
    const before = this.arrayForEdit(path)
    const next = pushNode(before, copyData(node), parentPos, cfg.childrenKey, this.carryNode)
    if (next) this.commit(path, before, next)
  }

  /** Insert `node` so it sits at `pos`. Later siblings shift. A missing children array on an existing parent is created. */
  insert(path: string, pos: Pos, node: unknown): void {
    const cfg = this.config(path)
    const before = this.arrayForEdit(path)
    const next = insertNode(before, pos, copyData(node), cfg.childrenKey, this.carryNode)
    if (next) this.commit(path, before, next)
  }

  /** Remove the node at `pos`. Its field model is dropped. Later siblings follow their ids. */
  remove(path: string, pos: Pos): void {
    const cfg = this.config(path)
    const before = this.arrayForEdit(path)
    const next = deleteNode(before, pos, cfg.childrenKey, this.carryNode)
    if (next) this.commit(path, before, next)
  }

  /** Replace the node at `pos`. The previous node's field model is dropped. */
  replace(path: string, pos: Pos, node: unknown): void {
    const cfg = this.config(path)
    const before = this.arrayForEdit(path)
    const next = replaceNode(before, pos, copyData(node), cfg.childrenKey, this.carryNode)
    if (next) this.commit(path, before, next)
  }

  private arrayForEdit(path: string): any[] {
    const value = getAt(this.scheduler.writes.values(this.store.values), path)
    return Array.isArray(value) ? value : []
  }

  private commit(path: string, before: any[], next: any[]): void {
    const { store, scheduler } = this
    if (!scheduler.writes.recording) {
      this.apply(path, before, next)
      return
    }
    const root = scheduler.writes.values(store.values)
    const after = setAt(root, path, next)
    const transition = this.rowTransition(path, before, next)
    this.carryPath?.(path, root, after)
    scheduler.writes.stageValue(after, {
      key: `${path}:value`,
      apply: () => {
        this.apply(path, before, next, store.values === root ? after : undefined, transition)
        return true
      },
    }, { priorPath: priorRowPath(transition) })
  }

  private rowTransition(path: string, before: unknown[], next: unknown[]): RowTransition {
    const { childrenKey, rowKey } = this.config(path)
    let ids: ReturnType<RowTransition> | undefined
    return () => ids ??= [
      locateIds(before, path, childrenKey, rowKey, [], new Map(), this.nodeFallbackId),
      locateIds(next, path, childrenKey, rowKey, [], new Map(), this.nodeFallbackId),
    ]
  }

  /** Migrate field models by node id, then notify structure and value readers. */
  private apply(path: string, before: any[], next: any[], after?: any, transition = this.rowTransition(path, before, next)): void {
    const { store, scheduler } = this
    const cfg = this.config(path)
    const [oldIds, newIds] = transition()
    if (scheduler.valueCommit) scheduler.enqueueFromDirty()
    const reindexed = reindexById(store.fields, oldIds, newIds)
    for (const { model } of reindexed.moved) store.recordParents(model.path)
    const moved = movedFieldPaths(reindexed)
    store.onReindex?.(reindexed, oldIds, newIds)
    scheduler.reindexRows(oldIds, newIds)
    store.onReindexIds?.(oldIds, newIds)
    const previous = store.values
    store.values = after ?? setAt(previous, path, next)
    this.carryPath?.(path, previous, store.values)
    store.onRestructure?.()
    const commit = scheduler.valueCommit
    if (!commit?.structures.has(path)) {
      commit?.structures.add(path)
      const start = commit ? getAt(commit.before, path) : before
      const end = commit ? getAt(commit.after, path) : next
      const positions = (value: unknown) => new Map(listPositions(
        Array.isArray(value) ? value : [], path, cfg.childrenKey, cfg.rowKey, [], [], this.nodeFallbackId,
      ).map((node) => [posKey(node.pos), node.id]))
      const beforePos = positions(start)
      const afterPos = positions(end)
      const dirty = new Set<string>()
      for (const key of new Set([...beforePos.keys(), ...afterPos.keys()])) {
        if (beforePos.get(key) !== afterPos.get(key)) dirty.add(key)
      }
      scheduler.markDirtyPos(path, dirty)
    }
    scheduler.markStructure(path, previous, store.values)
    scheduler.markValueChanged(path, { before: previous, after: store.values, moved })
    if (this.validator) clearAncestorExternal(store, this.validator, path)
    const field = store.get(path) ?? (commit ? store.ensure(path) : undefined)
    scheduler.enqueueFromDirty()
    scheduler.flush()
    if (field && this.validator) this.validator.queueEdit(field, 'own')
  }
}
