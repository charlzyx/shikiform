import type { Scheduler } from '../effects/scheduler'
import { selfAndAncestors } from '../shared/path'
import type { FlagName } from '../state/flags'
import type { FieldModel } from '../state/field-model'
import type { FieldStore } from '../state/field-store'
import type { Notifier } from '../state/notifier'

/** What {@link noteFlagChange} needs from the validator. Passed from the class so privates stay there. */
export interface InactiveHost {
  deps: { notifier: Notifier; scheduler: Scheduler; store: FieldStore<any> }
  schemaByPath: Map<string, string[]>
  discardInflight(field: FieldModel): void
  setErrors(path: string, messages: string[]): void
  setWarnings(path: string, messages: string[]): void
  afterErrorChange(path: string, flush?: boolean): void
}

function hasDescendants(store: FieldStore<any>, path: string): boolean {
  return !path || store.parents.has(path)
}

/** A flag changed: re-render descendants (all four flags inherit), wake readers, and clear errors that no longer apply. */
export function noteFlagChange(host: InactiveHost, path: string, names: readonly FlagName[]): void {
  const { notifier, scheduler, store } = host.deps
  notifier.bumpPath(path)
  // `omit` included: a parent's omit changes every descendant's effective value, so their bindings re-render.
  if (hasDescendants(store, path)) {
    const prefix = path ? path + '.' : ''
    for (const fieldPath of store.fields.keys()) {
      if (fieldPath && fieldPath !== path && fieldPath.startsWith(prefix)) notifier.bumpPath(fieldPath)
    }
  }
  for (const name of names) scheduler.markDirty(`${path}:${name}`)
  if (names.includes('omit')) {
    for (const cursor of selfAndAncestors(path)) scheduler.markDirty(`${cursor}:dirty`)
    const prefix = path ? path + '.' : ''
    const isDescendant = (p: string) => p !== path && (!path || p.startsWith(prefix))
    for (const dep of [...scheduler.depKeys(), ...notifier.depListenerKeys()]) {
      if (!dep.endsWith(':dirty')) continue
      const depPath = dep.slice(0, -':dirty'.length)
      if (isDescendant(depPath)) scheduler.markDirty(dep)
    }
    if (hasDescendants(store, path)) {
      for (const fieldPath of store.fields.keys()) {
        if (isDescendant(fieldPath)) scheduler.markDirty(`${fieldPath}:dirty`)
      }
    }
  }
  // `omit` still validates. Only the three gates clear errors.
  if (names.some((name) => name !== 'omit')) {
    store.validationVersion++
    clearInactiveErrors(host, path)
  }
}

function clearOne(host: InactiveHost, fieldPath: string): void {
  const { store } = host.deps
  const field = store.get(fieldPath)
  if (!field) return
  if (store.acceptsValidation(fieldPath)) {
    // External errors set while hidden/disabled/readOnly become active again on re-activation.
    if (field.externalErrors.length) host.afterErrorChange(fieldPath, false)
    return
  }
  host.discardInflight(field)
  const hadRuleErrors = field.errors.length > 0
  const hadOtherErrors = field.schemaErrors.length > 0 || field.externalErrors.length > 0 || host.schemaByPath.has(fieldPath)
  const hadWarnings = field.warnings.length > 0
  if (!hadRuleErrors && !hadOtherErrors && !hadWarnings) return
  if (hadOtherErrors) {
    field.schemaErrors = []
    if (field.externalErrors.length) store.setExternalErrors(field, [])
    host.schemaByPath.delete(fieldPath)
  }
  if (hadRuleErrors) host.setErrors(fieldPath, [])
  else if (hadOtherErrors) host.afterErrorChange(fieldPath, false)
  if (hadWarnings) host.setWarnings(fieldPath, [])
}

/** Drop messages on `path` and descendants that are hidden, disabled, or read-only. */
function clearInactiveErrors(host: InactiveHost, path: string): void {
  const store = host.deps.store
  if (path && !hasDescendants(store, path)) {
    clearOne(host, path)
    return
  }
  for (const [fieldPath] of store.fields) {
    const inScope = !path || fieldPath === path || fieldPath.startsWith(path + '.')
    if (inScope) clearOne(host, fieldPath)
  }
}
