import type { AbortSignalLike } from '../shared/abort-signal'

/** One option in a field enum. `children` is for lazy trees. */
export interface EnumOption {
  label: string
  value: unknown
  disabled?: boolean
  color?: string
  children?: EnumOption[]
}

/** Passed to an async enum loader. Abort when a newer `with()` supersedes this load. */
export interface EnumLoadContext {
  signal: AbortSignalLike
}

export interface EnumConfig<P> {
  /** Cache key. Defaults to `JSON.stringify(params)`. */
  cacheKey?: (params: P) => string
  /** Wait this long after the latest `with()` before calling the loader. */
  debounce?: number
  /** Drop a cache entry older than this many milliseconds. Omit to keep it for the form's lifetime. */
  staleTime?: number
}

const ENUM_SOURCE = Symbol.for('shikiform.enumSource')
/** Upper bound on cached parameter entries per EnumSource (LRU eviction after pruning expired entries). */
const MAX_CACHE_ENTRIES = 500

/**
 * Static list or async loader.
 * `EnumSource.from(list)` and `EnumSource.from(async (params, ctx) => list, config)` are both valid.
 * `source.with(params)` is what a reaction assigns to `$enum`.
 */
export class EnumSource<P = unknown> {
  private cache = new Map<string, { at: number; options: EnumOption[] }>()
  private inflight = new Map<string, { controller: AbortController; consumers: number; promise: Promise<EnumOption[]> }>()

  constructor(
    private readonly source: readonly EnumOption[] | ((params: P, ctx: EnumLoadContext) => Promise<readonly EnumOption[]> | readonly EnumOption[]),
    private readonly config: EnumConfig<P> = {},
  ) {}

  /** `EnumSource.from(list)` or `EnumSource.from(async (params, ctx) => list, config)`. */
  static from<P>(
    source: readonly EnumOption[] | ((params: P, ctx: EnumLoadContext) => Promise<readonly EnumOption[]> | readonly EnumOption[]),
    config?: EnumConfig<P>,
  ): EnumSource<P> {
    return new EnumSource(source, config)
  }

  /** Bind loader params. Assign the result to `$enum`. */
  with(params: P): EnumBinding<P> {
    return { kind: 'enum', source: this, params }
  }

  /** Cache key for `params`. Uses `cacheKey` when set, otherwise `JSON.stringify`. */
  key(params: P): string {
    return this.config.cacheKey ? this.config.cacheKey(params) : JSON.stringify(params ?? null)
  }

  /** Debounce before {@link EnumSource.load}, in milliseconds. `0` loads immediately. */
  get debounce(): number {
    return this.config.debounce ?? 0
  }

  /** Cached options, or `undefined` when missing or past `staleTime`. */
  cached(params: P): EnumOption[] | undefined {
    const key = this.key(params)
    const hit = this.cache.get(key)
    if (!hit) return undefined
    if (this.config.staleTime != null && Date.now() - hit.at > this.config.staleTime) {
      this.cache.delete(key)
      return undefined
    }
    this.cache.delete(key)
    this.cache.set(key, hit)
    return hit.options
  }

  private writeCache(key: string, options: EnumOption[]): void {
    const now = Date.now()
    const staleTime = this.config.staleTime
    if (this.cache.has(key)) this.cache.delete(key)
    if (staleTime != null) {
      const sweepAll = this.cache.size >= MAX_CACHE_ENTRIES
      for (const [k, entry] of this.cache) {
        if (now - entry.at > staleTime) this.cache.delete(k)
        else if (!sweepAll) break
      }
    }
    this.cache.set(key, { at: now, options })
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined) break
      this.cache.delete(oldest)
    }
  }

  /** Load options. Concurrent calls for the same key share one request. */
  async load(params: P, signal: AbortSignalLike): Promise<EnumOption[]> {
    if (typeof this.source !== 'function') return this.source.slice()
    const key = this.key(params)
    const hit = this.cached(params)
    if (hit) return hit
    signal.throwIfAborted()
    let request = this.inflight.get(key)
    if (!request) {
      const controller = new AbortController()
      const promise = Promise.resolve(this.source(params, { signal: controller.signal })).then((options) => {
        controller.signal.throwIfAborted()
        const list = options.slice()
        this.writeCache(key, list)
        return list
      }).finally(() => {
        if (this.inflight.get(key)?.controller === controller) this.inflight.delete(key)
      })
      request = { controller, consumers: 0, promise }
      this.inflight.set(key, request)
    }
    const shared = request
    shared.consumers++
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (--shared.consumers === 0) {
          if (this.inflight.get(key) === shared) this.inflight.delete(key)
          shared.controller.abort()
        }
        reject(signal.reason)
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
      shared.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
    })
  }
}

Object.defineProperty(EnumSource.prototype, ENUM_SOURCE, { value: true })

/** What `$enum = source.with(params)` stores. Not a list of options — the engine loads those. */
export interface EnumBinding<P = unknown> {
  kind: 'enum'
  source: EnumSource<P>
  params: P
}

/** True when `value` is what `$enum = source.with(params)` stores. */
export function isEnumBinding(value: unknown): value is EnumBinding {
  return !!value && typeof value === 'object' && (value as EnumBinding).kind === 'enum'
}

/** True when `value` is an `EnumSource` instance (e.g. `EnumSource.from(async () => ...)`), including across dual package instances. */
export function isEnumSource(value: unknown): value is EnumSource<any> {
  return value instanceof EnumSource || (!!value && typeof value === 'object' && (value as Record<symbol, unknown>)[ENUM_SOURCE] === true)
}

/** Normalize an `EnumBinding` or a zero-arg `EnumSource` into an `EnumBinding`. */
export function toEnumBinding(value: unknown): EnumBinding | undefined {
  if (isEnumBinding(value)) return value
  if (isEnumSource(value)) return value.with(undefined)
  return undefined
}

/** Normalize a static list, a bare string list, or an enum binding's cached options. */
export function asOptions(value: unknown): EnumOption[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.map((item) => {
    if (item && typeof item === 'object' && 'value' in item) return item as EnumOption
    return { label: String(item), value: item }
  })
}
