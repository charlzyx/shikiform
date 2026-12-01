import { deepEqual, type FormEngine } from '@shikiform/core/internal'
import { useCallback, useRef, useSyncExternalStore } from '../compat/react-compat'

/** This array path's own messages. Descendant fields are not included — those render on the row fields. */
export interface ArrayErrors {
  errors: readonly string[]
  warnings: readonly string[]
}

const NO_MESSAGES: ArrayErrors = { errors: [], warnings: [] }
const NOOP = () => {}

export function useStructureVersion(form: FormEngine<any, any>, path: string | null): void {
  const subscribe = useCallback(
    (onStoreChange: () => void) => (path ? form.subscribeStructure(path, onStoreChange) : NOOP),
    [form, path],
  )
  const read = () => path ? form.getStructureVersion(path) : 0
  useSyncExternalStore(subscribe, read, read)
}

/** This path's own messages. Subscribes to that path only, so a descendant edit does not re-render. */
export function useOwnMessages(form: FormEngine<any, any>, path: string | null): ArrayErrors {
  const cache = useRef<ArrayErrors>(NO_MESSAGES)
  const subscribe = useCallback(
    (onStoreChange: () => void) => (path ? form.subscribePath(path, onStoreChange) : NOOP),
    [form, path],
  )
  const read = () => {
    if (!path) return NO_MESSAGES
    const binding = form.binding(path)
    const prev = cache.current
    if (deepEqual(prev.errors, binding.errors) && deepEqual(prev.warnings, binding.warnings)) return prev
    const next = { errors: binding.errors, warnings: binding.warnings }
    cache.current = next
    return next
  }
  return useSyncExternalStore(subscribe, read, read)
}
