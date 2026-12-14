import { useCallback, useEffect, useRef, useState } from '../compat/react-compat'

/** A cascader node. `isLeaf: false` without `children` means "load on expand". */
export interface CascaderOption {
  label: string
  value: string | number
  isLeaf?: boolean
  disabled?: boolean
  children?: CascaderOption[]
  /** Set while this node's children load. */
  loading?: boolean
}

/** Load the children of `path` (the selected values so far; `[]` is the root). */
export type CascaderLoader = (path: Array<string | number>) => Promise<readonly CascaderOption[]> | readonly CascaderOption[]

export interface UseLazyCascaderOptions {
  load: CascaderLoader
  /** Value paths to show on open (反显). Each path's ancestors are loaded so the labels resolve. */
  paths?: ReadonlyArray<ReadonlyArray<string | number>>
  /** Default true. `false` loads nothing (a read view whose value already carries its labels). */
  enabled?: boolean
}

export interface LazyCascaderApi {
  options: CascaderOption[]
  /** True while the root or an echo path loads. */
  loading: boolean
  /** Load the children of `path` unless they are loaded or the node is a leaf. */
  loadChildren: (path: Array<string | number>) => Promise<void>
  /** Load what is missing for each path (反显). */
  ensure: (paths: ReadonlyArray<ReadonlyArray<string | number>>) => Promise<void>
  /** Labels along a value path, as far as the tree is loaded. */
  labelsOf: (path: ReadonlyArray<string | number>) => string[]
}

interface CascaderRun {
  ready: Promise<void>
  pending: Map<string, { path: Array<string | number>; task: Promise<void> }>
  activeTasks: number
}

/**
 * Headless lazy cascader (Pro.formily `CascaderPlus`): root on mount, children on demand, a loader shared by
 * every level, and echo of an existing value by loading each ancestor level. A tree known up front is not this
 * hook's job: give it to `<Field enum>` and use `Cascader`. `CascaderPlus` in
 * `@shikiform/antd` renders it with Ant Design's Cascader and adds `multiple` / `labelInValue`.
 */
export function useLazyCascader(options: UseLazyCascaderOptions): LazyCascaderApi {
  const loadRef = useRef(options.load)
  loadRef.current = options.load
  const tree = useRef<CascaderOption[]>([])
  const active = useRef<CascaderRun | null>(null)
  const mountedRef = useRef(true)
  const [version, setVersion] = useState(0)
  const [loading, setLoading] = useState(false)
  const bump = () => {
    if (mountedRef.current) setVersion((v) => v + 1)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadChildren = useCallback(async (path: Array<string | number>) => {
    const run = active.current
    if (!run) return
    await run.ready
    if (active.current !== run) return

    const node = find(tree.current, path)
    if (!node || node.isLeaf || node.children) return
    const key = serializePath(path)
    const existing = run.pending.get(key)
    if (existing) return existing.task

    const targetPath = [...path]
    tree.current = updateNode(tree.current, targetPath, (n) => ({ ...n, loading: true }))
    bump()
    let loadedChildren: CascaderOption[] | undefined
    const task = Promise.resolve()
      .then(async () => {
        if (active.current !== run) return
        const children = await loadRef.current(targetPath)
        if (active.current !== run) return
        loadedChildren = children.map(clone)
      })
      .finally(() => {
        if (active.current !== run) return
        run.pending.delete(key)
        tree.current = updateNode(tree.current, targetPath, (n) => {
          if (loadedChildren !== undefined) {
            return {
              ...n,
              loading: false,
              children: loadedChildren,
              ...(loadedChildren.length ? {} : { isLeaf: true }),
            }
          }
          return { ...n, loading: false }
        })
        bump()
      })
    run.pending.set(key, { path: targetPath, task })
    return task
  }, [])

  const ensure = useCallback(
    async (paths: ReadonlyArray<ReadonlyArray<string | number>>) => {
      const run = active.current
      if (!run) return
      await run.ready
      await Promise.all(
        paths.map(async (path) => {
          for (let depth = 1; depth < path.length; depth++) {
            if (active.current !== run) return
            await loadChildren(path.slice(0, depth))
          }
        }),
      )
    },
    [loadChildren],
  )

  const pathsRef = useRef(options.paths)
  pathsRef.current = options.paths
  const pathsKey = serializePaths(options.paths)
  const lastEnsuredKeyRef = useRef('')
  const enabled = options.enabled !== false
  useEffect(() => {
    if (!enabled) {
      lastEnsuredKeyRef.current = ''
      setLoading(false)
      return
    }
    lastEnsuredKeyRef.current = pathsKey
    setLoading(true)
    const loadRoot = async () => loadRef.current([])
    const run: CascaderRun = {
      pending: new Map(),
      activeTasks: 1,
      ready: loadRoot().then((root) => {
        if (active.current !== run) return
        tree.current = root.map(clone)
        bump()
      }),
    }
    active.current = run
    const finish = () => {
      run.activeTasks = Math.max(0, run.activeTasks - 1)
      if (active.current === run && run.activeTasks === 0) setLoading(false)
    }
    void run.ready
      .then(() => {
        if (active.current !== run) return undefined
        const currentPaths = pathsRef.current
        lastEnsuredKeyRef.current = serializePaths(currentPaths)
        return currentPaths?.length ? ensure(currentPaths) : undefined
      })
      .then(finish, finish)
    return () => {
      active.current = null
      if (run.pending.size) {
        let nextTree = tree.current
        for (const { path: pendingPath } of run.pending.values()) {
          nextTree = updateNode(nextTree, pendingPath, (n) => (n.loading ? { ...n, loading: false } : n))
        }
        run.pending.clear()
        if (nextTree !== tree.current) {
          tree.current = nextTree
          bump()
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])

  useEffect(() => {
    if (!enabled) {
      lastEnsuredKeyRef.current = ''
      return
    }
    if (pathsKey === lastEnsuredKeyRef.current) return
    lastEnsuredKeyRef.current = pathsKey
    const currentPaths = pathsRef.current
    const run = active.current
    if (!run || !currentPaths?.length) return
    if (!needsEchoLoad(tree.current, currentPaths)) return
    run.activeTasks += 1
    setLoading(true)
    const finish = () => {
      run.activeTasks = Math.max(0, run.activeTasks - 1)
      if (active.current === run && run.activeTasks === 0) setLoading(false)
    }
    void ensure(currentPaths).then(finish, finish)
  }, [enabled, pathsKey, ensure])

  void version
  return {
    options: tree.current,
    loading: enabled && loading,
    loadChildren,
    ensure,
    labelsOf: (path) => {
      const labels: string[] = []
      let level: CascaderOption[] | undefined = tree.current
      for (const value of path) {
        const node: CascaderOption | undefined = level?.find((item) => Object.is(item.value, value))
        if (!node) break
        labels.push(node.label)
        level = node.children
      }
      return labels
    },
  }
}

function find(tree: CascaderOption[], path: ReadonlyArray<string | number>): CascaderOption | undefined {
  let level: CascaderOption[] | undefined = tree
  let node: CascaderOption | undefined
  for (const value of path) {
    node = level?.find((item) => Object.is(item.value, value))
    if (!node) return undefined
    level = node.children
  }
  return node
}

function updateNode(
  level: CascaderOption[],
  path: ReadonlyArray<string | number>,
  updater: (node: CascaderOption) => CascaderOption,
  depth = 0,
): CascaderOption[] {
  if (depth >= path.length) return level
  const target = path[depth]
  let changed = false
  const next = level.map((item) => {
    if (!Object.is(item.value, target)) return item
    if (depth === path.length - 1) {
      const updated = updater(item)
      if (updated !== item) changed = true
      return updated
    }
    if (!item.children) return item
    const nextChildren = updateNode(item.children, path, updater, depth + 1)
    if (nextChildren === item.children) return item
    changed = true
    return { ...item, children: nextChildren }
  })
  return changed ? next : level
}

function needsEchoLoad(
  tree: CascaderOption[],
  paths: ReadonlyArray<ReadonlyArray<string | number>>,
): boolean {
  if (!tree.length) return true
  for (const path of paths) {
    for (let depth = 1; depth < path.length; depth++) {
      const node = find(tree, path.slice(0, depth))
      if (!node) break
      if (!node.isLeaf && !node.children) return true
    }
  }
  return false
}

function serializePath(path: ReadonlyArray<string | number>): string {
  return JSON.stringify(path.map((v) => [typeof v, Object.is(v, -0) ? '-0' : v]))
}

function serializePaths(paths: ReadonlyArray<ReadonlyArray<string | number>> | undefined): string {
  if (!paths?.length) return ''
  return JSON.stringify(paths.map((p) => p.map((v) => [typeof v, Object.is(v, -0) ? '-0' : v])))
}

function clone(node: CascaderOption): CascaderOption {
  return { ...node, children: node.children?.map(clone) }
}

type Key = string | number

/**
 * The value paths a cascader field holds: one path, or (`multiple`) several. A `labelInValue` level
 * (`{ label, value }`) contributes its `value`.
 */
export function cascaderPaths(value: unknown, multiple?: boolean): Key[][] {
  if (!Array.isArray(value) || !value.length) return []
  const unwrap = (path: unknown[]): Key[] => path.map((item) => (item && typeof item === 'object' ? (item as { value: Key }).value : (item as Key)))
  return multiple ? (value as unknown[]).filter(Array.isArray).map((path) => unwrap(path as unknown[])) : [unwrap(value)]
}

export interface UseCascaderLabelsOptions {
  value: unknown
  multiple?: boolean
  /** The same loader the editable cascader uses. Without it, levels without a label show their value. */
  load?: CascaderLoader
}

export interface CascaderLabelsApi {
  /** One label list per path. A level shows its `labelInValue` label, else the loaded label, else its value. */
  labels: string[][]
  /** True while the tree loads the ancestors needed to resolve a bare value. */
  loading: boolean
}

/**
 * Labels for a cascader value, for `CascaderPlus`'s read view. Exported from `@shikiform/react/internal` only.
 * A `labelInValue` value already carries its labels and loads nothing. A bare value (`['zj', 'hz']`) is resolved by
 * loading each ancestor level through `load`, the same way {@link useLazyCascader} echoes a value into the editor.
 * A custom read view uses `useLazyCascader().labelsOf` for bare paths, or each level's `label` when the value is `labelInValue`.
 */
export function useCascaderLabels(options: UseCascaderLabelsOptions): CascaderLabelsApi {
  const list: unknown[][] = !Array.isArray(options.value) || !options.value.length
    ? []
    : options.multiple
      ? (options.value as unknown[]).filter(Array.isArray) as unknown[][]
      : [options.value as unknown[]]
  const labeled = (item: unknown) => !!item && typeof item === 'object' && typeof (item as { label?: unknown }).label === 'string'
  const needsTree = !!options.load && list.some((path) => path.some((item) => !labeled(item)))
  const paths = cascaderPaths(options.value, options.multiple)
  const tree = useLazyCascader({ load: options.load ?? (() => []), paths, enabled: needsTree })
  const labels = list.map((path, index) => {
    const loaded = needsTree ? tree.labelsOf(paths[index]!) : []
    return path.map((item, depth) => {
      if (labeled(item)) return (item as { label: string }).label
      return loaded[depth] ?? String(item && typeof item === 'object' ? (item as { value: unknown }).value : item)
    })
  })
  return { labels, loading: needsTree && tree.loading }
}
