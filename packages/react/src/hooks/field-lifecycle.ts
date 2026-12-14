import type { FormEngine } from '@shikiform/core/internal'
import type { FieldSpec } from '@shikiform/core/internal'

/** JSX flag props. Mount-scoped: unmount restores the declaration / inheritance. */
const FLAG_KEYS = ['visible', 'disabled', 'readOnly', 'omit'] as const
const JSX_LEASE = Symbol.for('shikiform.jsxLease')

export type JsxFieldSpec = Pick<FieldSpec, 'rules' | 'required' | 'visible' | 'disabled' | 'readOnly' | 'omit'>

let primaryFields: WeakMap<FormEngine, Map<string, { count: number; warned: boolean }>> | undefined

/** Development-only tracking for primary <Field> owners, scoped to one form and absolute path. */
export function claimPrimaryField(form: FormEngine, path: string): () => void {
  primaryFields ??= new WeakMap()
  let paths = primaryFields.get(form)
  if (!paths) primaryFields.set(form, paths = new Map())
  let owners = paths.get(path)
  if (!owners) paths.set(path, owners = { count: 0, warned: false })
  owners.count++
  if (owners.count > 1 && !owners.warned) {
    owners.warned = true
    console.warn(`[shikiform] Multiple <Field> components own "${path}" on the same form. Give the second <Field> a distinct \`ui\` name.`)
  }
  return () => {
    if (--owners.count === 0 && !owners.warned) paths.delete(path)
  }
}

export type JsxFieldLease = (() => void) & {
  form: FormEngine<any>
  lease: unknown
}

/** Live path of a leased FieldModel or lease token (tracks moves across array / tree reindexing). */
export function leasePath(fallback: string, lease: unknown): string {
  return lease && typeof lease === 'object' && typeof (lease as { path?: unknown }).path === 'string'
    ? (lease as { path: string }).path
    : fallback
}

/**
 * React's JSX validation and flag lease.
 * Updates an existing per-mount lease in place via `Symbol.for('shikiform.jsxLease')` while `(form, path)` stays
 * on the same target (including across row moves), and releases only on unmount, empty JSX spec, or target switch.
 */
export function applyJsxField(
  form: FormEngine<any>,
  path: string,
  spec: JsxFieldSpec,
  prev?: JsxFieldLease,
): JsxFieldLease | undefined {
  if (prev && (prev.form !== form || leasePath('', prev.lease) !== path)) {
    prev()
    prev = undefined
  }
  const validation = spec.rules !== undefined || spec.required !== undefined
  const hasFlags = FLAG_KEYS.some((key) => spec[key] !== undefined)
  if (!validation && !hasFlags) {
    prev?.()
    return undefined
  }

  const lease = prev
    ? form.mountJsxField(path, { ...spec, [JSX_LEASE]: prev.lease } as FieldSpec)
    : form.mountJsxField(path, spec)

  let released = false
  const release = () => {
    if (released) return
    released = true
    if (validation) form.releaseJsxField(leasePath(path, lease), lease)
    else form.releaseJsxFlags(leasePath(path, lease), lease)
  }
  return Object.assign(release, { form, lease })
}
