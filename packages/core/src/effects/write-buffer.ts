import { deepEqual } from '../shared/equal'
import { hasOwn } from '../shared/has-own'
import { getAt, parentPath } from '../shared/path'
import type { WriteOp } from '../types'

export function valueChangedAt(before: unknown, from: string, after: unknown, to: string): boolean {
  if (!deepEqual(getAt(before, from), getAt(after, to))) return true
  const has = (root: unknown, path: string) => {
    const parent = parentPath(path) ?? ''
    return hasOwn(getAt(root, parent) ?? {}, path.slice(parent ? parent.length + 1 : 0))
  }
  return !!to && has(before, from) !== has(after, to)
}

export interface WorkingValues {
  values: unknown
  hasStructure: boolean
}

export interface WriteBuffer {
  writes: WriteOp[]
  working?: WorkingValues
  /** State op key → index in `writes` since the last structural write. */
  stateIndex?: Map<string, number>
  /** Count of tombstoned slots left by re-ordered UI patch writes. */
  tombstones?: number
}

const TOMBSTONE: WriteOp = { key: '', apply: () => false }

type Recording = WriteBuffer & { recordWrites: boolean }
type PriorPath = (path: string) => string | undefined

/** An ordered journal. State and structure edits compose in the same order at commit time. */
export class WriteJournal {
  depth = 0
  private batch: WriteBuffer = { writes: [] }
  private readonly projections = new WeakMap<WriteOp, PriorPath>()

  constructor(private readonly stack: readonly Recording[]) {}

  private get active(): WriteBuffer | undefined {
    const tracker = this.stack[this.stack.length - 1]
    if (tracker) return tracker.recordWrites ? tracker : undefined
    return this.depth ? this.batch : undefined
  }

  get recording(): boolean { return this.active !== undefined }
  get pending(): readonly WriteOp[] { return this.active?.writes ?? [] }

  values<T>(committed: T): T {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const working = this.stack[i]?.working
      if (working) return working.values as T
    }
    return this.batch.working ? this.batch.working.values as T : committed
  }

  takeBatch(): WriteBuffer {
    const batch = this.batch
    this.batch = { writes: [] }
    return batch
  }

  batchLayer(fn: () => void): void {
    const tracker = this.stack[this.stack.length - 1]
    const source = tracker ?? this.batch
    const parent: WriteBuffer = {
      writes: source.writes,
      working: source.working,
      stateIndex: source.stateIndex,
      tombstones: source.tombstones,
    }
    const child: WriteBuffer = {
      writes: source.writes.slice(),
      working: source.working,
      stateIndex: source.stateIndex ? new Map(source.stateIndex) : undefined,
      tombstones: source.tombstones,
    }
    if (tracker) Object.assign(tracker, child)
    else this.batch = child
    this.depth++
    try {
      fn()
    } catch (error) {
      if (tracker) Object.assign(tracker, parent)
      else this.batch = parent
      throw error
    } finally {
      this.depth--
    }
  }

  stageValue(values: unknown, op: WriteOp, structure?: { previous?: WriteOp; priorPath: PriorPath }): boolean {
    const buffer = this.active
    if (!buffer) return false
    buffer.working = { values, hasStructure: !!structure || !!buffer.working?.hasStructure }
    if (structure) {
      this.projections.set(op, structure.priorPath)
      // A coordinate means the same row only within one side of a structural edit.
      buffer.stateIndex?.clear()
    }
    if (structure?.previous && buffer.writes[buffer.writes.length - 1] === structure.previous) buffer.writes.pop()
    buffer.writes.push(op)
    return true
  }

  stageState(op: WriteOp, patch: boolean): boolean {
    const buffer = this.active
    if (!buffer) return false
    const { writes } = buffer
    if (op.key) {
      const index = (buffer.stateIndex ??= new Map())
      const earlier = index.get(op.key)
      if (earlier !== undefined) {
        if (!patch || earlier === writes.length - 1) {
          writes[earlier] = op
          return true
        }
        writes[earlier] = TOMBSTONE
        buffer.tombstones = (buffer.tombstones ?? 0) + 1
      }
      index.set(op.key, writes.length)
      writes.push(op)
      if ((buffer.tombstones ?? 0) > 64 && buffer.tombstones! * 2 > writes.length) this.compact(buffer)
      return true
    }
    writes.push(op)
    return true
  }

  private compact(buffer: WriteBuffer): void {
    const { writes } = buffer
    let out = 0
    let lastBarrier = -1
    for (let i = 0; i < writes.length; i++) {
      const op = writes[i]!
      if (op === TOMBSTONE) continue
      if (this.projections.has(op)) lastBarrier = out
      writes[out++] = op
    }
    writes.length = out
    buffer.tombstones = 0
    const prev = buffer.stateIndex
    if (!prev) return
    const next = new Map<string, number>()
    for (let i = lastBarrier + 1; i < out; i++) {
      const key = writes[i]!.key
      if (key && prev.has(key)) next.set(key, i)
    }
    buffer.stateIndex = next
  }

  /** Actions apply in call order without claiming ownership of a derived state. */
  stageAction(apply: () => void): WriteOp | undefined {
    const buffer = this.active
    if (!buffer) return
    const op = { key: '', apply: () => {
      apply()
      return true
    } }
    buffer.writes.push(op)
    return op
  }

  /** Trace the current row/node back through the journal, visiting its coordinate at each write. */
  project(path: string, visit?: (op: WriteOp, at: string) => void): string | undefined {
    const ops = this.pending
    for (let i = ops.length - 1; i >= 0; i--) {
      const op = ops[i]
      const priorPath = this.projections.get(op)
      if (!priorPath) {
        visit?.(op, path)
        continue
      }
      const prior = priorPath(path)
      if (prior === undefined) return
      path = prior
    }
    return path
  }
}
