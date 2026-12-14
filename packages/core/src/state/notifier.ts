/**
 * Versions and listeners for React (`useSyncExternalStore`) and other subscribers.
 * Writers bump versions and mark keys pending; {@link Notifier.emit} delivers them in one pass.
 */
export class Notifier {
  private pathListeners = new Map<string, Set<() => void>>()
  private structListeners = new Map<string, Set<() => void>>()
  private depListeners = new Map<string, Set<() => void>>()
  private debugListeners = new Set<() => void>()
  private metaListeners = new Set<() => void>()
  private failedListeners = new Set<(errors: readonly { path: string; messages: string[] }[]) => void>()
  private pathVersion = new Map<string, number>()
  private structVersion = new Map<string, number>()
  private depVersion = new Map<string, number>()
  private depsByPath = new Map<string, Set<string>>()
  private pendingPaths = new Set<string>()
  private pendingStruct = new Set<string>()
  private pendingDepNotify = new Set<string>()
  private pendingPrune = new Set<string>()
  private dirtyPaths = new Set<string>()
  private dirtyReset = false
  private prunedPathFloor = 0
  private prunedStructFloor = 0
  private prunedDepFloor = 0
  private debugVersion = 0
  private metaVersion = 0
  private pendingMeta = false

  subscribePath(path: string, listener: () => void): () => void {
    if (!this.pathVersion.has(path) && this.prunedPathFloor > 0) this.pathVersion.set(path, this.prunedPathFloor)
    return addListener(this.pathListeners, path, listener)
  }

  subscribeStructure(path: string, listener: () => void): () => void {
    if (!this.structVersion.has(path) && this.prunedStructFloor > 0) this.structVersion.set(path, this.prunedStructFloor)
    return addListener(this.structListeners, path, listener)
  }

  subscribeDep(dep: string, listener: () => void): () => void {
    if (!this.depVersion.has(dep) && this.prunedDepFloor > 0) {
      this.trackDepPath(dep)
      this.depVersion.set(dep, this.prunedDepFloor)
    }
    return addListener(this.depListeners, dep, listener)
  }

  subscribeMeta(listener: () => void): () => void {
    this.metaListeners.add(listener)
    return () => this.metaListeners.delete(listener)
  }

  /** Listeners of a `submit()` / `validate()` call that ended with errors (see `FormEngine.subscribeValidateFailed`). */
  subscribeValidateFailed(listener: (errors: readonly { path: string; messages: string[] }[]) => void): () => void {
    this.failedListeners.add(listener)
    return () => this.failedListeners.delete(listener)
  }

  validateFailed(errors: readonly { path: string; messages: string[] }[]): void {
    if (!errors.length) return
    for (const listener of [...this.failedListeners]) {
      try {
        listener(errors)
      } catch (error) {
        console.error('[shikiform] a validate-failed listener threw', error)
      }
    }
  }

  subscribeDebug(listener: () => void): () => void {
    this.debugListeners.add(listener)
    return () => this.debugListeners.delete(listener)
  }

  /** Dep keys some listener (`useWatch`, `<Watch>`) subscribes to right now. */
  depListenerKeys(): IterableIterator<string> {
    return this.depListeners.keys()
  }

  pathListenerKeys(): IterableIterator<string> {
    return this.pathListeners.keys()
  }

  /** Paths some structure listener (array / tree component) subscribes to right now. */
  structureKeys(): string[] {
    return [...this.structListeners.keys()]
  }

  getPathVersion(path: string): number {
    return this.pathVersion.get(path) ?? this.prunedPathFloor
  }

  getStructureVersion(path: string): number {
    return this.structVersion.get(path) ?? this.prunedStructFloor
  }

  getDepVersion(dep: string): number {
    return this.depVersion.get(dep) ?? this.prunedDepFloor
  }

  getMetaVersion(): number {
    return this.metaVersion
  }

  getDebugVersion(): number {
    return this.debugVersion
  }

  bumpPath(path: string): void {
    this.pathVersion.set(path, (this.pathVersion.get(path) ?? this.prunedPathFloor) + 1)
    this.pendingPaths.add(path)
    if (!path || this.dirtyPaths.size > 256) {
      this.dirtyReset = true
      this.dirtyPaths.clear()
    } else if (!this.dirtyReset) {
      this.dirtyPaths.add(path)
    }
  }

  /** Force a full dirty comparison on the next check (e.g. if an op threw after mutating values). */
  resetDirtyPaths(): void {
    this.dirtyReset = true
    this.dirtyPaths.clear()
  }

  /** Paths bumped since the last drain, or `null` when root or >256 paths changed (triggers full dirty scan). */
  takeDirtyPaths(): Set<string> | null {
    if (this.dirtyReset) {
      this.dirtyReset = false
      this.dirtyPaths.clear()
      return null
    }
    if (!this.dirtyPaths.size) return EMPTY_DIRTY_PATHS
    const out = this.dirtyPaths
    this.dirtyPaths = new Set()
    return out
  }

  bumpStructure(path: string): void {
    this.structVersion.set(path, (this.structVersion.get(path) ?? this.prunedStructFloor) + 1)
    this.pendingStruct.add(path)
  }

  private trackDepPath(dep: string): void {
    const at = dep.lastIndexOf(':')
    if (at > 0) {
      const path = dep.slice(0, at)
      let set = this.depsByPath.get(path)
      if (!set) this.depsByPath.set(path, (set = new Set()))
      set.add(dep)
    }
  }

  /** A tracked `$` key changed (`path:value`, `:meta`, …). */
  bumpDep(dep: string): void {
    const prev = this.depVersion.get(dep)
    if (prev === undefined) this.trackDepPath(dep)
    this.depVersion.set(dep, (prev ?? this.prunedDepFloor) + 1)
    this.pendingDepNotify.add(dep)
  }

  /** Reclaim unsubscribed version entries for a dropped path after pending notifications flush. */
  prunePath(path: string): void {
    if (path) this.pendingPrune.add(path)
  }

  bumpMeta(): void {
    this.metaVersion += 1
    this.pendingMeta = true
    this.bumpDep(':meta')
  }

  /** Deliver everything pending: paths, structures, meta, deps, then debug listeners. */
  emit(): void {
    this.debugVersion += 1
    const paths = [...this.pendingPaths]
    const structs = [...this.pendingStruct]
    const bumpedPaths = new Set(paths)
    const bumpedStructs = new Set(structs)
    this.pendingPaths.clear()
    this.pendingStruct.clear()
    for (const path of paths) {
      const list = this.pathListeners.get(path)
      if (list) for (const fn of [...list]) if (this.pathListeners.get(path)?.has(fn)) fn()
    }
    for (const path of structs) {
      const list = this.structListeners.get(path)
      if (list) for (const fn of [...list]) if (this.structListeners.get(path)?.has(fn)) fn()
    }
    if (this.pendingMeta) {
      this.pendingMeta = false
      for (const fn of [...this.metaListeners]) if (this.metaListeners.has(fn)) fn()
    }
    const deps = [...this.pendingDepNotify]
    const bumpedDeps = new Set(deps)
    this.pendingDepNotify.clear()
    for (const dep of deps) {
      const list = this.depListeners.get(dep)
      if (list) for (const fn of [...list]) if (this.depListeners.get(dep)?.has(fn)) fn()
    }
    for (const fn of [...this.debugListeners]) if (this.debugListeners.has(fn)) fn()
    if (this.pendingPrune.size) {
      const prune = [...this.pendingPrune]
      this.pendingPrune.clear()
      for (const path of prune) {
        if (!this.pathListeners.has(path)) {
          const old = this.pathVersion.get(path)
          if (old !== undefined) {
            this.prunedPathFloor = Math.max(this.prunedPathFloor, bumpedPaths.has(path) ? old : old + 1)
            this.pathVersion.delete(path)
          }
        }
        if (!this.structListeners.has(path)) {
          const old = this.structVersion.get(path)
          if (old !== undefined) {
            this.prunedStructFloor = Math.max(this.prunedStructFloor, bumpedStructs.has(path) ? old : old + 1)
            this.structVersion.delete(path)
          }
        }
        const pathDeps = this.depsByPath.get(path)
        if (pathDeps) {
          for (const dep of pathDeps) {
            if (!this.depListeners.has(dep)) {
              const old = this.depVersion.get(dep)
              if (old !== undefined) {
                this.prunedDepFloor = Math.max(this.prunedDepFloor, bumpedDeps.has(dep) ? old : old + 1)
                this.depVersion.delete(dep)
              }
              pathDeps.delete(dep)
            }
          }
          if (!pathDeps.size) this.depsByPath.delete(path)
        }
      }
    }
  }
}

const EMPTY_DIRTY_PATHS = new Set<string>()

function addListener(map: Map<string, Set<() => void>>, key: string, listener: () => void): () => void {
  let set = map.get(key)
  if (!set) map.set(key, (set = new Set()))
  set.add(listener)
  const listeners = set
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    listeners.delete(listener)
    if (!listeners.size && map.get(key) === listeners) map.delete(key)
  }
}
