/**
 * Structural equivalent of the WHATWG / Node `AbortSignal` interface.
 * Keeps `@shikiform/core` `.d.ts` free of global `DOM` / `@types/node` references
 * while remaining bidirectionally assignable to native `AbortSignal` (e.g. `fetch(url, { signal })`).
 */
export interface AbortSignalLike {
  readonly aborted: boolean
  readonly reason: any
  onabort: ((this: any, ev: any) => any) | null
  throwIfAborted(): void
  addEventListener(type: string, listener: any, options?: any): void
  removeEventListener(type: string, listener: any, options?: any): void
  dispatchEvent(event: any): boolean
}
