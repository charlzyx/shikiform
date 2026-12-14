// @vitest-environment happy-dom

import React, { StrictMode, Suspense, startTransition, useEffect, useLayoutEffect, useState } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ArrayField,
  connect,
  createForm,
  defineEffects,
  Field,
  FieldKit,
  Form,
  mapProps,
  ObjectField,
  Reset,
  ShikiUsageError,
  Submit,
  TreeField,
  typed,
  useField,
  useForm,
  useWatch,
  Watch,
  type Draft,
  type Rule,
} from '@shikiform/react'
import { applyJsxField } from '../packages/react/src/hooks/field-lifecycle'
import { FieldGroup, useFieldGroup } from '../packages/react/src/field-group'
import { useFieldKit } from '../packages/react/src/field-kit'
import { useIsomorphicLayoutEffect } from '../packages/react/src/compat/react-compat'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

const ConnectedTextInput = connect(
  ({
    value,
    onChange,
    onBlur,
    disabled,
    id,
    ...rest
  }: {
    value?: string
    onChange?: (event: React.ChangeEvent<HTMLInputElement>) => void
    onBlur?: () => void
    disabled?: boolean
    id?: string
    'aria-label'?: string
  }) => <input {...rest} id={id} disabled={disabled} value={value ?? ''} onChange={onChange} onBlur={onBlur} />,
)

describe('1. useWatch Zombie Child safety, empty-deps upgrade, and invalid argument guards', () => {
  it('survives Zombie Child selector throws during synchronous store notification without aborting sibling listeners', () => {
    type Values = { user: { name: string } | null; status: string }
    const form = createForm<Values>({
      initialValues: { user: { name: 'Ada' }, status: 'online' },
    })

    const selectHasUser = (d: Draft<Values>) => d.user.$value !== null
    // Stable selector reference reading nested property on nullable `user`
    const selectUserName = (d: Draft<Values>) => d.user.$value!.name

    function ZombieChild() {
      const name = useWatch(selectUserName)
      return <span data-testid="child-name">{name}</span>
    }

    function LateSibling() {
      const status = useWatch<Values, string>((d) => d.status.$value)
      const hasUser = useWatch(selectHasUser)
      return <span data-testid="sibling">{`${status}:${String(hasUser)}`}</span>
    }

    function Parent() {
      const hasUser = useWatch(form, selectHasUser)
      const [showSibling, setShowSibling] = useState(false)
      useEffect(() => {
        // Mount sibling after ZombieChild so ZombieChild's dep listener runs BEFORE LateSibling's in Notifier.emit()
        setShowSibling(true)
      }, [])
      return (
        <Form form={form}>
          {hasUser && <ZombieChild />}
          {showSibling && <LateSibling />}
        </Form>
      )
    }

    const view = render(<Parent />)
    expect(view.getByTestId('child-name').textContent).toBe('Ada')
    expect(view.getByTestId('sibling').textContent).toBe('online:true')

    act(() => {
      expect(() => {
        form.batch((d) => {
          d.user.$value = null
          d.status.$value = 'signed-out'
        })
      }).not.toThrow()
    })

    expect(view.queryByTestId('child-name')).toBeNull()
    expect(view.getByTestId('sibling').textContent).toBe('signed-out:false')
  })

  it('upgrades an initially empty-deps selector from global subscribeDebug to targeted subscribeDep', () => {
    type Values = { target: string; unrelated: number }
    const form = createForm<Values>({ initialValues: { target: 'init', unrelated: 0 } })
    const gate = { open: false }
    let selectorRuns = 0

    const selectGated = (d: Draft<Values>) => {
      selectorRuns += 1
      if (!gate.open) return 'closed'
      return d.target.$value
    }

    let renders = 0
    function Reader() {
      renders += 1
      const val = useWatch(selectGated)
      return <span data-testid="val">{val}</span>
    }

    const view = render(
      <Form form={form}>
        <Reader />
      </Form>,
    )
    expect(view.getByTestId('val').textContent).toBe('closed')

    // Open the gate and trigger one store flush so subscribeDebug re-tracks deps -> ['target:value']
    gate.open = true
    act(() => form.setValue('target', 'v1'))
    expect(view.getByTestId('val').textContent).toBe('v1')

    const runsAfterUpgrade = selectorRuns
    const rendersAfterUpgrade = renders

    // Unrelated writes must NO LONGER invoke the selector or re-render Reader
    act(() => {
      form.setValue('unrelated', 1)
      form.setValue('unrelated', 2)
      form.setValue('unrelated', 3)
    })
    expect(selectorRuns).toBe(runsAfterUpgrade)
    expect(renders).toBe(rendersAfterUpgrade)

    // Targeted dependency still updates
    act(() => form.setValue('target', 'v2'))
    expect(view.getByTestId('val').textContent).toBe('v2')
  })

  it('distinguishes zero-arg curried useWatch<T>() from explicit undefined / non-selector arguments (#12)', () => {
    type Values = { city: string }
    const form = createForm<Values>({ initialValues: { city: 'Shanghai' } })
    const F = typed(form)

    // Zero-arg curried form works
    function ValidCurried() {
      const city = useWatch<Values>()((d) => d.city.$value)
      return <span data-testid="curried">{city}</span>
    }
    const ok = render(
      <Form form={form}>
        <ValidCurried />
      </Form>,
    )
    expect(ok.getByTestId('curried').textContent).toBe('Shanghai')
    ok.unmount()

    function expectUsageError(node: React.ReactElement, pattern: RegExp) {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(() => render(<Form form={form}>{node}</Form>)).toThrow(ShikiUsageError)
        expect(() => render(<Form form={form}>{node}</Form>)).toThrow(pattern)
      } finally {
        spy.mockRestore()
      }
    }

    function UndefinedArg() {
      const bad = useWatch(undefined as any)
      return <span>{String(bad)}</span>
    }
    expectUsageError(<UndefinedArg />, /useWatch\(undefined\).*form\.\$value/i)

    function UndefinedCurriedArg() {
      const bad = useWatch<Values>()(undefined as any)
      return <span>{String(bad)}</span>
    }
    expectUsageError(<UndefinedCurriedArg />, /useWatch\(undefined\)/i)

    function NonFormFirstArg() {
      const bad = useWatch(form.values as any)
      return <span>{String(bad)}</span>
    }
    expectUsageError(<NonFormFirstArg />, /expected a selector function or \(form, select\)/i)

    function MissingSecondArg() {
      const bad = (useWatch as any)(form)
      return <span>{String(bad)}</span>
    }
    expectUsageError(<MissingSecondArg />, /useWatch\(form, select\) expected a selector function/i)

    function TypedUndefinedArg() {
      const bad = F.useWatch(undefined as any)
      return <span>{String(bad)}</span>
    }
    expectUsageError(<TypedUndefinedArg />, /useWatch\(form, select\) expected a selector function/i)

    expectUsageError(<Watch select={undefined as any}>{() => null}</Watch>, /useWatch\(undefined\)/i)

    // In production (where dev-only FormEngine.prototype.$value getter returns undefined / is DCE'd),
    // `useWatch((form as any).$value)` still throws ShikiUsageError pointing to `form.$value`.
    vi.stubEnv('NODE_ENV', 'production')
    function ProdFormDollarValue() {
      const bad = useWatch((form as any).$value)
      return <span>{String(bad)}</span>
    }
    expect(() =>
      renderToString(
        <Form form={form}>
          <ProdFormDollarValue />
        </Form>,
      ),
    ).toThrow(/useWatch\(undefined\).*form\.\$value/i)
    vi.unstubAllEnvs()
  })
})

describe('2. Partial JSX prop removal in useField / ObjectField and SSR UI hydration consistency', () => {
  it('clears individual removed JSX props in place without resetting required, firing spurious watches, or aborting async checks', async () => {
    const requiredWatchSpy = vi.fn()
    const omitWatchSpy = vi.fn()
    let resolveAsync!: (msg?: string) => void
    let aborted = false

    const asyncRule: Rule<string> = {
      validator: (_value, ctx) =>
        new Promise<string | undefined>((resolve) => {
          const sig = ctx.signal as AbortSignal | undefined
          sig?.addEventListener('abort', () => {
            aborted = true
          })
          resolveAsync = resolve
        }),
    }

    type Values = { email: string; addr: { city: string } }
    const form = createForm<Values>({
      initialValues: { email: 'taken@example.com', addr: { city: 'SH' } },
      effects: [
        defineEffects<Values>(({ watch }) => {
          watch(
            (d) => d.email.$required,
            () => requiredWatchSpy(),
          )
          watch(
            (d) => d.email.$omit,
            () => omitWatchSpy(),
          )
        }),
      ],
    })

    function Page({ locked, omitted, addrLocked }: { locked: boolean; omitted: boolean; addrLocked: boolean }) {
      return (
        <Form form={form}>
          <Field
            name="email"
            required
            rules={[asyncRule]}
            omit={omitted ? true : undefined}
            disabled={locked ? true : undefined}
            component={ConnectedTextInput}
          />
          <ObjectField name="addr" omit disabled={addrLocked ? true : undefined}>
            <Field name="city" component={ConnectedTextInput} />
          </ObjectField>
        </Form>
      )
    }

    // 1. Start locked=true, omitted=true, addrLocked=true; then drop `disabled` to undefined
    const view = render(<Page locked={true} omitted={true} addrLocked={true} />)
    requiredWatchSpy.mockClear()
    omitWatchSpy.mockClear()

    view.rerender(<Page locked={false} omitted={true} addrLocked={false} />)
    expect(requiredWatchSpy).not.toHaveBeenCalled()
    expect(omitWatchSpy).not.toHaveBeenCalled()
    expect((view.getAllByRole('textbox')[0] as HTMLInputElement).disabled).toBe(false)
    expect((view.getAllByRole('textbox')[1] as HTMLInputElement).disabled).toBe(false)
    expect(form.getSubmitValues()).toEqual({})

    // 2. Start async validation while omitted=true; remove `omit` (true -> undefined) mid-flight!
    let pending!: Promise<unknown>
    act(() => {
      pending = form.validate('email').catch((err) => err)
    })
    expect(aborted).toBe(false)

    view.rerender(<Page locked={false} omitted={false} addrLocked={false} />)
    expect(aborted).toBe(false)
    expect(requiredWatchSpy).not.toHaveBeenCalled()
    expect(omitWatchSpy).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveAsync('Email already registered')
      const errs = await pending
      expect(errs).toEqual([{ path: 'email', messages: ['Email already registered'] }])
    })
    expect(form.errors).toEqual([{ path: 'email', messages: ['Email already registered'] }])
  })

  it('passes Symbol.for("shikiform.jsxLease") on in-place updates when core returns per-mount lease tokens', () => {
    const JSX_LEASE = Symbol.for('shikiform.jsxLease')
    const token = { path: 'email', id: 1 }
    const calls: Array<{ kind: string; path: string; spec?: any; lease?: unknown }> = []
    const mockEngine = {
      mountJsxField(path: string, spec: any) {
        calls.push({ kind: 'mount', path, spec, lease: spec?.[JSX_LEASE] })
        return token
      },
      releaseJsxField(path: string, lease: unknown) {
        calls.push({ kind: 'releaseField', path, lease })
      },
      releaseJsxFlags(path: string, lease: unknown) {
        calls.push({ kind: 'releaseFlags', path, lease })
      },
    } as any

    const lease1 = applyJsxField(mockEngine, 'email', { required: true, disabled: true })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.lease).toBeUndefined()

    const lease2 = applyJsxField(mockEngine, 'email', { required: true, disabled: undefined }, lease1)
    expect(calls).toHaveLength(2)
    expect(calls[1]!.lease).toBe(token)
    expect(calls[1]!.spec).toMatchObject({ required: true, disabled: undefined })

    // Row reindex updates token.path in place; applyJsxField follows token.path without releasing
    token.path = 'rows.1.email'
    const lease3 = applyJsxField(mockEngine, 'rows.1.email', { required: true }, lease2)
    expect(calls).toHaveLength(3)
    expect(calls[2]!.lease).toBe(token)

    lease3?.()
    lease3?.() // idempotent
    expect(calls).toHaveLength(4)
    expect(calls[3]).toEqual({ kind: 'releaseField', path: 'rows.1.email', lease: token })
  })

  it('hydrates <Field name="x" disabled required enum={opts} /> alongside <Field name="x" ui="echo" /> without hydration mismatch', () => {
    const opts = [
      { label: 'Alpha', value: 'a' },
      { label: 'Beta', value: 'b' },
    ]
    const Echo = () => {
      const f = useField<string>()
      return (
        <output data-testid="echo" data-disabled={String(f.disabled)} data-options={f.options.length}>
          {f.value}
        </output>
      )
    }
    function SsrApp() {
      const form = useForm({ initialValues: { x: 'a' } })
      return (
        <Form form={form} id="ssr-ui-form">
          <Field name="x" disabled required enum={opts} component={ConnectedTextInput} />
          <Field name="x" ui="echo" component={Echo} />
        </Form>
      )
    }

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const html = renderToString(<SsrApp />)
    const host = document.createElement('div')
    host.innerHTML = html
    document.body.appendChild(host)

    let root!: ReturnType<typeof hydrateRoot>
    try {
      act(() => {
        root = hydrateRoot(host, <SsrApp />)
      })
      expect(consoleError).not.toHaveBeenCalled()
      const echo = host.querySelector('[data-testid="echo"]')!
      expect(echo.getAttribute('data-disabled')).toBe('true')
      expect(echo.getAttribute('data-options')).toBe('2')
    } finally {
      act(() => root?.unmount())
      host.remove()
      consoleError.mockRestore()
    }
  })
})

describe('3. connect() concurrent render-phase ref isolation & render-phase onChange/onBlur guards', () => {
  it('does not overwrite committed event handlers during an uncommitted Suspense transition render', async () => {
    const form = createForm({ initialValues: { first: 'one', second: 'two' } })
    let resolveSuspense!: () => void
    let pendingPromise: Promise<void> | null = null
    let gateResolved = false

    function Gate({ suspend }: { suspend: boolean }) {
      if (suspend && !gateResolved) {
        pendingPromise ??= new Promise<void>((resolve) => {
          resolveSuspense = () => {
            gateResolved = true
            resolve()
          }
        })
        throw pendingPromise
      }
      return <span data-testid="gate-ready">ready</span>
    }

    function Harness() {
      const [fieldName, setFieldName] = useState<'first' | 'second'>('first')
      const [suspend, setSuspend] = useState(false)
      return (
        <Form form={form}>
          <button
            type="button"
            onClick={() => {
              startTransition(() => {
                setFieldName('second')
                setSuspend(true)
              })
            }}
          >
            Switch
          </button>
          <Suspense fallback={<span>loading</span>}>
            <ConnectedTextInput name={fieldName} aria-label="active-input" />
            <Gate suspend={suspend} />
          </Suspense>
        </Form>
      )
    }

    const view = render(<Harness />)
    const input = view.getByLabelText('active-input') as HTMLInputElement
    expect(input.value).toBe('one')

    // Trigger suspended transition to `second`: ConnectedTextInput renders with `name="second"` before Gate suspends!
    act(() => {
      fireEvent.click(view.getByRole('button', { name: 'Switch' }))
    })
    // Committed DOM still displays `first` while transition is suspended
    expect(input.value).toBe('one')

    // Typing into the committed DOM input MUST write to `first`, NOT uncommitted `second`!
    act(() => {
      fireEvent.change(input, { target: { value: 'edited-first' } })
    })
    expect(form.getValue('first')).toBe('edited-first')
    expect(form.getValue('second')).toBe('two')

    // Once Suspense resolves and commits `second`, typing writes to `second`
    await act(async () => {
      resolveSuspense()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(input.value).toBe('two')
    act(() => {
      fireEvent.change(input, { target: { value: 'edited-second' } })
    })
    expect(form.getValue('second')).toBe('edited-second')
    expect(form.getValue('first')).toBe('edited-first')
  })

  it.each(['development', 'production'] as const)(
    'guards useField().onChange during client render in %s while allowing useLayoutEffect, useEffect, and events in StrictMode',
    (environment) => {
      vi.stubEnv('NODE_ENV', environment)
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const form = createForm({ initialValues: { code: 'original', layout: '', passive: '' } })
      const abandoned = new Error('client render abort')

      function BadFieldControl(): React.ReactNode {
        const field = useField<string>()
        field.onChange('bad-render-write')
        throw abandoned
      }

      let caught: unknown
      try {
        render(
          <StrictMode>
            <Form form={form}>
              <Field name="code" component={BadFieldControl} />
            </Form>
          </StrictMode>,
        )
      } catch (err) {
        caught = err
      }

      expect(form.getValue('code')).toBe('original')
      if (environment === 'development') {
        expect(caught).toMatchObject({
          name: 'ShikiUsageError',
          message: expect.stringMatching(/render.*(event|effect)/i),
        })
      } else {
        expect(caught).toBe(abandoned)
      }

      // Verify legitimate writes in useLayoutEffect, useEffect, and DOM events succeed under StrictMode
      function LifecycleEffects() {
        const layoutField = useField('layout')
        const passiveField = useField('passive')
        useLayoutEffect(() => {
          layoutField.onChange('from-layout')
        }, [layoutField.onChange])
        useEffect(() => {
          passiveField.onChange('from-effect')
        }, [passiveField.onChange])
        return <ConnectedTextInput name="code" aria-label="good-code" />
      }

      const good = render(
        <StrictMode>
          <Form form={form}>
            <LifecycleEffects />
          </Form>
        </StrictMode>,
      )
      expect(form.getValue('layout')).toBe('from-layout')
      expect(form.getValue('passive')).toBe('from-effect')
      fireEvent.change(good.getByLabelText('good-code'), { target: { value: 'from-event' } })
      expect(form.getValue('code')).toBe('from-event')

      // Verify render-phase onBlur / blurOn on connected controls is also guarded
      const BlurOnRender = connect(
        ({ onOpenChange }: { onOpenChange?: (open: boolean) => void }): React.ReactNode => {
          onOpenChange?.(false)
          throw abandoned
        },
        mapProps({ blurOn: 'onOpenChange' }),
      )
      let blurCaught: unknown
      try {
        renderToString(
          <Form form={form}>
            <Field name="code" component={BlurOnRender} />
          </Form>,
        )
      } catch (err) {
        blurCaught = err
      }
      if (environment === 'development') {
        expect(blurCaught).toMatchObject({
          name: 'ShikiUsageError',
          message: expect.stringMatching(/render.*(event|effect)/i),
        })
      } else {
        expect(blurCaught).toBe(abandoned)
      }
      consoleError.mockRestore()
    },
  )
})

describe('4. <Form> failed-submit focus retry loop when submit button holds activeElement', () => {
  it('retries focusing the first errored field across frames even when the submit button is focused', async () => {
    vi.useFakeTimers()
    const form = createForm({
      initialValues: { secret: '' },
      fields: { secret: { required: true } },
    })

    function DelayedPaneForm() {
      const [revealed, setRevealed] = useState(false)
      return (
        <Form
          form={form}
          id="focus-form"
          onInvalid={() => {
            // Simulate an async tab/step transition mounting the errored field 2 frames later
            setTimeout(() => setRevealed(true), 0)
          }}
        >
          {revealed && <Field name="secret" component={[ConnectedTextInput, { 'aria-label': 'secret-input' }]} />}
          <button type="submit">Submit</button>
        </Form>
      )
    }

    const view = render(<DelayedPaneForm />)
    const submitBtn = view.getByRole('button', { name: 'Submit' })
    submitBtn.focus()
    expect(document.activeElement).toBe(submitBtn)

    await act(async () => {
      fireEvent.submit(submitBtn.closest('form')!)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Step macrotasks frame-by-frame so try 1 misses while submitBtn holds focus,
    // `setRevealed(true)` commits between frames, and the next retry focuses `secret`.
    for (let step = 0; step < 5; step++) {
      await act(async () => {
        vi.advanceTimersToNextTimer()
      })
    }

    const secretInput = view.getByLabelText('secret-input')
    expect(document.activeElement).toBe(secretInput)
  })
})

describe('5. <FieldKit> context memoization & deep-merged decoratorProps', () => {
  it('memoizes FieldKit context across parent re-renders so memoized ArrayField rows and TreeField nodes do not re-render', () => {
    let rowRenders = 0
    let treeRenders = 0
    const seenKits = new Set<unknown>()

    function FormItem({ children }: { children?: React.ReactNode }) {
      return <div className="item">{children}</div>
    }

    const STATIC_KIT = {
      components: { Input: ConnectedTextInput },
      decorator: [FormItem, { style: { marginBottom: 12 } }] as const,
    }

    function KitProbe() {
      seenKits.add(useFieldKit())
      return null
    }

    const renderRow = () => {
      rowRenders += 1
      return <Field name="title" component="Input" />
    }

    const renderTreeNode = (node: { children: React.ReactNode }) => {
      treeRenders += 1
      return (
        <div>
          <Field name="label" component="Input" />
          {node.children}
        </div>
      )
    }

    const form = createForm({
      initialValues: {
        rows: [{ id: 'r1', title: 'Row 1' }],
        tree: [{ id: 'n1', label: 'Node 1', children: [] }],
      },
    })

    function Host({ tick }: { tick: number }) {
      return (
        <div data-tick={tick}>
          <Form form={form} kit={STATIC_KIT}>
            <KitProbe />
            <ArrayField name="rows" rowKey="id">
              {renderRow}
            </ArrayField>
            <TreeField name="tree" rowKey="id">
              {renderTreeNode}
            </TreeField>
          </Form>
        </div>
      )
    }

    const view = render(<Host tick={0} />)
    expect(rowRenders).toBe(1)
    expect(treeRenders).toBe(1)
    expect(seenKits.size).toBe(1)

    view.rerender(<Host tick={1} />)
    view.rerender(<Host tick={2} />)
    expect(seenKits.size).toBe(1)
    expect(rowRenders).toBe(1)
    expect(treeRenders).toBe(1)
  })

  it('deep-merges plain objects between kit.decoratorProps and reaction/JSX field.decoratorProps', () => {
    let lastDecoratorProps: Record<string, any> = {}
    function FormItem({ children, ...props }: { children?: React.ReactNode; [key: string]: any }) {
      lastDecoratorProps = props
      return <div>{children}</div>
    }

    const form = createForm({ initialValues: { city: 'Shanghai' } })
    render(
      <FieldKit
        components={{ Input: ConnectedTextInput }}
        decorator={[FormItem, { style: { marginBottom: 16, padding: 4 }, colon: false }]}
      >
        <Form form={form}>
          <Field name="city" component="Input" />
        </Form>
      </FieldKit>,
    )

    expect(lastDecoratorProps).toEqual({ style: { marginBottom: 16, padding: 4 }, colon: false })

    act(() => {
      form.batch((d) => {
        d.city.$decoratorProps.style ??= {}
        d.city.$decoratorProps.style.color = 'red'
      })
    })

    expect(lastDecoratorProps).toEqual({
      style: { marginBottom: 16, padding: 4, color: 'red' },
      colon: false,
    })
  })
})

describe('6. <Submit asChild> / <Reset asChild> prop forwarding, FieldGroup layout timing, and SSR useIsomorphicLayoutEffect', () => {
  it('forwards and merges className, style, and HTML attributes on <Submit asChild> and <Reset asChild>', async () => {
    const onSubmit = vi.fn()
    const afterReset = vi.fn()
    const form = createForm({ initialValues: { name: 'Ada' } })

    const view = render(
      <Form form={form} onSubmit={onSubmit}>
        <Field name="name" component={ConnectedTextInput} />
        <Submit
          asChild
          className="outer-submit"
          data-testid="submit-btn"
          aria-label="Save changes"
          style={{ marginTop: '8px' }}
        >
          <button className="inner-submit" style={{ color: 'rgb(0, 0, 255)' }}>
            Save
          </button>
        </Submit>
        <Reset
          asChild
          afterReset={afterReset}
          className="outer-reset"
          data-testid="reset-btn"
          title="Restore defaults"
          style={{ marginLeft: '4px' }}
        >
          <button className="inner-reset" style={{ fontWeight: 700 }}>
            Reset
          </button>
        </Reset>
      </Form>,
    )

    const submitEl = view.getByTestId('submit-btn') as HTMLButtonElement
    expect(submitEl.className).toBe('outer-submit inner-submit')
    expect(submitEl.getAttribute('aria-label')).toBe('Save changes')
    expect(submitEl.type).toBe('submit')
    expect(submitEl.style.marginTop).toBe('8px')
    expect(submitEl.style.color).toBe('rgb(0, 0, 255)')

    const resetEl = view.getByTestId('reset-btn') as HTMLButtonElement
    expect(resetEl.className).toBe('outer-reset inner-reset')
    expect(resetEl.getAttribute('title')).toBe('Restore defaults')
    expect(resetEl.type).toBe('button')
    expect(resetEl.style.marginLeft).toBe('4px')
    expect(resetEl.style.fontWeight).toBe('700')

    act(() => form.setValue('name', 'Grace'))
    fireEvent.click(resetEl)
    expect(form.getValue('name')).toBe('Ada')
    expect(afterReset).toHaveBeenCalledWith({ name: 'Ada' })

    await act(async () => {
      fireEvent.click(submitEl)
      await Promise.resolve()
    })
    expect(onSubmit).toHaveBeenCalledWith({ name: 'Ada' })
  })

  it('registers Field and ArrayField paths into FieldGroup synchronously during layout commit before parent useLayoutEffect', () => {
    const form = createForm({ initialValues: { email: '', items: [{ code: 'a' }] } })
    let pathsInParentLayoutEffect: string[] = []

    function StepWizard() {
      const group = useFieldGroup()
      useLayoutEffect(() => {
        pathsInParentLayoutEffect = group.paths()
      }, [group])
      return (
        <FieldGroup value={group}>
          <Field name="email" required component={ConnectedTextInput} />
          <ArrayField name="items">{() => <Field name="code" component={ConnectedTextInput} />}</ArrayField>
        </FieldGroup>
      )
    }

    render(
      <Form form={form}>
        <StepWizard />
      </Form>,
    )
    expect(pathsInParentLayoutEffect).toEqual(['items.0.code', 'email', 'items'].sort((a, b) => pathsInParentLayoutEffect.indexOf(a) - pathsInParentLayoutEffect.indexOf(b)))
    expect(pathsInParentLayoutEffect).toContain('email')
    expect(pathsInParentLayoutEffect).toContain('items')
    expect(pathsInParentLayoutEffect).toContain('items.0.code')
  })

  it('falls back to useEffect without SSR warnings when window or window.document.createElement is absent', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const originalWindow = globalThis.window

    function SsrProbe() {
      const form = useForm({ initialValues: { name: 'Ada', rows: [{ title: 'r1' }], tree: [{ title: 't1' }] } })
      const group = useFieldGroup()
      useIsomorphicLayoutEffect(() => {}, [])
      return (
        <Form form={form} id="iso-ssr">
          <FieldGroup value={group}>
            <Field name="name" required enum={['Ada', 'Grace']} component={ConnectedTextInput} />
            <ArrayField name="rows">{() => <Field name="title" component={ConnectedTextInput} />}</ArrayField>
            <TreeField name="tree">{() => <Field name="title" component={ConnectedTextInput} />}</TreeField>
          </FieldGroup>
        </Form>
      )
    }

    try {
      vi.stubGlobal('window', undefined)
      expect(renderToString(<SsrProbe />)).toContain('Ada')
      expect(consoleError).not.toHaveBeenCalled()

      // Partial Worker/Deno-like window object lacking document.createElement
      vi.stubGlobal('window', { document: {} })
      expect(renderToString(<SsrProbe />)).toContain('Ada')
      expect(consoleError).not.toHaveBeenCalled()
    } finally {
      vi.stubGlobal('window', originalWindow)
      consoleError.mockRestore()
    }
  })
})
