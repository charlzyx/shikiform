import React from 'react'
import type { ComponentType, ReactNode } from 'react'
import { createContext, useContext, useMemo, useRef } from './compat/react-compat'
import { deepEqual, nearestName, ShikiUsageError } from '@shikiform/core/internal'

/**
 * Register the controls your app passes to `<Field component="Input">` (module augmentation):
 *
 * ```ts
 * declare module '@shikiform/react' { interface FieldComponents { Input: typeof Input; Select: typeof Select } }
 * ```
 *
 * Without it any string is accepted. The runtime map is {@link FieldKit} / `<Form kit>`.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-interface
export interface FieldComponents {}

/**
 * Register the decorators your app passes to `<Field decorator="FormItem">`.
 * Same rule as {@link FieldComponents}: an empty interface means any string.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-interface
export interface FieldDecorators {}

/** A component, `[Component, props]`, or a name registered in `decorators`. */
export type FieldKitDecorator =
  | ComponentType<any>
  | readonly [ComponentType<any> | string, Record<string, any>?]
  | string

/**
 * One registration of controls and decorators. Pass it to `<FieldKit>` (several forms) or `<Form kit>` (this form).
 * A field that omits `decorator` uses `decorator` here. `decorator={false}` on the field opts out.
 * String `component` / `decorator` names look up `components` / `decorators`; a component reference does not need
 * to be in the map — it still gets the default decorator.
 */
export interface FieldKitSpec {
  /** Name → control. `<Field component="Input" />` and `<Field component={["Input", props]} />`. */
  components?: Record<string, ComponentType<any>>
  /** Name → decorator. `<Field decorator="FormItem" />`. */
  decorators?: Record<string, ComponentType<any>>
  /** Used when a `<Field>` omits `decorator`. A string looks up `decorators`. */
  decorator?: FieldKitDecorator
}

interface ResolvedKit {
  components: Record<string, ComponentType<any>>
  decorators: Record<string, ComponentType<any>>
  decorator?: ComponentType<any>
  decoratorProps?: Record<string, any>
}

const FieldKitContext = createContext<ResolvedKit | null>(null)

function isComponent(value: unknown): value is ComponentType<any> {
  return typeof value === 'function' || (!!value && typeof value === 'object' && !Array.isArray(value))
}

function lookup(table: Record<string, ComponentType<any>>, name: string, kind: 'component' | 'decorator'): ComponentType<any> {
  const found = table[name]
  if (found) return found
  const names = Object.keys(table)
  const near = nearestName(name, names)
  const slot = kind === 'component' ? 'components' : 'decorators'
  throw new ShikiUsageError(
    `[shikiform] Unknown ${kind} "${name}".` +
      (near ? ` Did you mean "${near}"?` : '') +
      (names.length ? ` Registered: ${names.join(', ')}.` : ' None are registered.') +
      ` Add it to <Form kit={{ ${slot}: { ${near ?? name} } }} /> or <FieldKit>, or pass the component instead of a string.`,
  )
}

function compileDecorator(spec: FieldKitDecorator, decorators: Record<string, ComponentType<any>>): { component: ComponentType<any>; props?: Record<string, any> } {
  if (typeof spec === 'string') return { component: lookup(decorators, spec, 'decorator') }
  if (Array.isArray(spec)) {
    const head = spec[0]
    const component = typeof head === 'string' ? lookup(decorators, head, 'decorator') : head
    if (!isComponent(component)) {
      throw new ShikiUsageError('[shikiform] FieldKit `decorator` tuple has no component. Pass a component or a registered name.')
    }
    return { component, props: spec[1] }
  }
  return { component: spec as ComponentType<any> }
}

function mergeKit(parent: ResolvedKit | null, spec: FieldKitSpec): ResolvedKit {
  const components = { ...parent?.components, ...spec.components }
  const decorators = { ...parent?.decorators, ...spec.decorators }
  let decorator = parent?.decorator
  let decoratorProps = parent?.decoratorProps
  if (spec.decorator !== undefined) {
    const resolved = compileDecorator(spec.decorator, decorators)
    decorator = resolved.component
    decoratorProps = resolved.props
  }
  return { components, decorators, decorator, decoratorProps }
}

/**
 * Register controls and a default decorator for every `<Field>` inside.
 * `<Form kit>` does the same for one form. Names are the `component` / `decorator` strings; the components you
 * already `connect()`ed are passed by reference (`component={Input}` or `component={[Input, props]}`) and still
 * pick up the default decorator. There is no second Field component.
 *
 * ```tsx
 * <FieldKit components={{ Input, Select }} decorator={FormItem}>
 *   <Form form={form}>
 *     <Field name="email" title="邮箱" component="Input" />
 *     <Field name="city" component={[Select, { allowClear: true }]} />
 *     <Field name="qty" component={[InputNumber]} decorator={false} />
 *   </Form>
 * </FieldKit>
 * ```
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if (value === Object.prototype || '$$typeof' in (value as object)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isUnsafeKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype'
}

function mergePlainProps(
  lower: unknown,
  upper: unknown,
  seenLower = new WeakSet<object>(),
  seenUpper = new WeakSet<object>(),
): unknown {
  if (upper === undefined) return lower
  if (!isPlainObject(lower) || !isPlainObject(upper)) return upper
  if (seenLower.has(lower) || seenUpper.has(upper)) {
    if ((typeof process === 'undefined' ? 'production' : process.env.NODE_ENV) !== 'production') {
      throw new ShikiUsageError('Cyclic object in UI props ($componentProps / $decoratorProps). Keep UI props acyclic.')
    }
    return upper
  }
  seenLower.add(lower)
  seenUpper.add(upper)
  try {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(lower)) {
      if (!isUnsafeKey(key)) out[key] = lower[key]
    }
    for (const key of Object.keys(upper)) {
      if (isUnsafeKey(key)) continue
      out[key] = Object.prototype.hasOwnProperty.call(out, key)
        ? mergePlainProps(out[key], upper[key], seenLower, seenUpper)
        : upper[key]
    }
    return out
  } finally {
    seenLower.delete(lower)
    seenUpper.delete(upper)
  }
}

function shallowSameMap(
  left: Record<string, ComponentType<any>>,
  right: Record<string, ComponentType<any>>,
): boolean {
  if (left === right) return true
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(right, key) || left[key] !== right[key]) return false
  }
  return true
}

function sameResolvedKit(left: ResolvedKit | null, right: ResolvedKit): boolean {
  if (!left) return false
  return (
    left.decorator === right.decorator &&
    shallowSameMap(left.components, right.components) &&
    shallowSameMap(left.decorators, right.decorators) &&
    (left.decoratorProps === right.decoratorProps || deepEqual(left.decoratorProps, right.decoratorProps))
  )
}

export function FieldKit({ children, components, decorators, decorator }: FieldKitSpec & { children?: ReactNode }): React.ReactElement {
  const parent = useContext(FieldKitContext)
  const prevRef = useRef<ResolvedKit | null>(null)
  const value = useMemo(() => {
    const next = mergeKit(parent, { components, decorators, decorator })
    if (sameResolvedKit(prevRef.current, next)) return prevRef.current!
    prevRef.current = next
    return next
  }, [parent, components, decorators, decorator])
  return <FieldKitContext.Provider value={value}>{children}</FieldKitContext.Provider>
}

/** The kit around this component, or `null` outside `<FieldKit>` / `<Form kit>`. */
export function useFieldKit(): ResolvedKit | null {
  return useContext(FieldKitContext)
}

function resolveSlot(slot: unknown, table: Record<string, ComponentType<any>> | undefined, kind: 'component' | 'decorator'): ComponentType<any> | undefined {
  if (slot == null || slot === false) return undefined
  if (typeof slot === 'string') return lookup(table ?? {}, slot, kind)
  if (isComponent(slot)) return slot
  throw new ShikiUsageError(
    `[shikiform] ${kind} must be a component, a [component, props] tuple, or a registered name. Received ${String(slot)}.`,
  )
}

/**
 * Replace string `component` / `decorator` with the registered components.
 * `defaults` (a `<Field>`, not a named UI or `<UI>`) fills a missing decorator from the kit.
 * `decorator: false` is an explicit opt-out and stays empty.
 */
export function withResolvedSlots<T extends { component?: unknown; decorator?: unknown; decoratorProps?: Record<string, any> }>(
  field: T,
  kit: ResolvedKit | null,
  defaults: boolean,
): T {
  const component = resolveSlot(field.component, kit?.components, 'component')
  let decorator: ComponentType<any> | undefined
  let decoratorProps = field.decoratorProps
  if (field.decorator === false) decorator = undefined
  else if (field.decorator != null) decorator = resolveSlot(field.decorator, kit?.decorators, 'decorator')
  else if (defaults && kit?.decorator) {
    decorator = kit.decorator
    decoratorProps = kit.decoratorProps
      ? (mergePlainProps(kit.decoratorProps, field.decoratorProps) as Record<string, any>)
      : field.decoratorProps
  }
  if (component === field.component && decorator === field.decorator && decoratorProps === field.decoratorProps) return field
  return { ...field, component, decorator, decoratorProps }
}
