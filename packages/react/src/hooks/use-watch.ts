import { deepEqual, engineOf, ShikiUsageError } from '@shikiform/core/internal'
import type { Draft, FormInstance } from '@shikiform/core/internal'
import { useContext, useEffect, useMemo, useRef, useSyncExternalStore } from '../compat/react-compat'
import { FormContext } from '../context'

/**
 * Subscribe to the `$` reads inside `select`.
 * Reads the form from `<Form>` context, or takes `form` explicitly as the first argument (`useWatch(form, select)`)
 * so a component that holds `const form = useForm(...)` can subscribe above `<Form>`.
 * `typed(form).useWatch(select)` binds `form` automatically.
 */
export function useWatch<T>(): <S>(select: (d: Draft<T>) => S) => S
export function useWatch<T, S>(form: FormInstance<T, any>, select: (d: Draft<T>) => S): S
export function useWatch<T = any, S = unknown>(select: (d: Draft<T>) => S): S
export function useWatch<T = any, S = unknown>(
  first?: FormInstance<T, any> | ((d: Draft<T>) => S),
  second?: (d: Draft<T>) => S,
): S | (<U>(select: (d: Draft<T>) => U) => U) {
  if (arguments.length === 0) {
    return ((next: (d: Draft<T>) => S) => useWatch(next)) as <U>(select: (d: Draft<T>) => U) => U
  }
  if (first === undefined) {
    throw new ShikiUsageError(
      '[shikiform] useWatch(undefined) received undefined instead of a selector function ' +
        '(did you write useWatch(form.$value)? form has no $value — write useWatch((d) => d.$value) or useWatch(form, (d) => d.field.$value)).',
    )
  }
  const hasExplicitForm = typeof first !== 'function'
  if (hasExplicitForm) {
    if (first == null || typeof (first as { getValue?: unknown }).getValue !== 'function') {
      throw new ShikiUsageError(
        '[shikiform] useWatch() expected a selector function or (form, select) — write useWatch((d) => d.field.$value) or useWatch(form, (d) => d.field.$value).',
      )
    }
    if (typeof second !== 'function') {
      throw new ShikiUsageError(
        '[shikiform] useWatch(form, select) expected a selector function as its second argument — write useWatch(form, (d) => d.field.$value) or useWatch((d) => d.field.$value).',
      )
    }
  }
  const select = (hasExplicitForm ? second! : first) as (d: Draft<T>) => S
  const ctxForm = useContext(FormContext)
  const form = hasExplicitForm ? engineOf(first as FormInstance<T, any>) : ctxForm
  if (!form) {
    throw new Error(
      '[shikiform] useWatch() has no form. Render it inside <Form form={form}> (useForm / createForm), ' +
        'or pass the form explicitly: useWatch(form, select) / typed(form).useWatch(select).',
    )
  }
  const committed = useRef<{ value: S } | null>(null)
  const [subscribe, read] = useMemo(() => {
    // A suspended render must leave the committed selector and its snapshot cache alone.
    let cache: { value: S } | null = null
    const read = () => {
      const { value } = form.trackSelector(select)
      const previous = cache ?? committed.current
      if (previous && (Object.is(previous.value, value) || deepEqual(previous.value, value))) {
        cache = previous
        return previous.value
      }
      cache = { value }
      return value
    }
    const subscribe = (onStoreChange: () => void) => {
      let active = true
      const depStops = new Map<string, () => void>()
      let debugStop: (() => void) | undefined
      let lastDeps: string[] | undefined
      const notify = () => {
        if (!active) return
        try {
          listen()
        } catch {
          // A Zombie Child selector can throw before its parent unmounts it on the upcoming render;
          // still notify useSyncExternalStore so React schedules the top-down render cleanly.
        }
        onStoreChange()
      }
      const listen = () => {
        if (!active) return
        const { deps } = form.trackSelector(select)
        if (lastDeps?.length === deps.length && lastDeps.every((dep, index) => dep === deps[index])) return
        if (deps.length > 0) {
          debugStop?.()
          debugStop = undefined
          const nextSet = new Set(deps)
          for (const [dep, stop] of depStops) {
            if (!nextSet.has(dep)) {
              stop()
              depStops.delete(dep)
            }
          }
          for (const dep of nextSet) {
            if (!depStops.has(dep)) {
              depStops.set(dep, form.subscribeDep(dep, notify))
            }
          }
        } else {
          for (const stop of depStops.values()) stop()
          depStops.clear()
          debugStop ??= form.subscribeDebug(notify)
        }
        lastDeps = deps
      }
      try {
        listen()
      } catch {
        debugStop ??= form.subscribeDebug(notify)
      }
      return () => {
        active = false
        debugStop?.()
        debugStop = undefined
        for (const stop of depStops.values()) stop()
        depStops.clear()
      }
    }
    return [subscribe, read] as const
  }, [form, select])
  const value = useSyncExternalStore(subscribe, read, read)
  useEffect(() => { committed.current = { value } }, [value])
  return value
}
