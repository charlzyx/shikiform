// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { StrictMode, useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { engineOf } from '@shikiform/core/internal'
import {
  ArrayField,
  createForm,
  EnumSource,
  Field,
  Form,
  ObjectField,
  TreeField,
  useArrayField,
  useArrayTable,
  useColumnSettings,
  useField,
  useLazyCascader,
  useQueryTable,
  useShadowForm,
  useSuggestion,
  type CascaderOption,
} from '@shikiform/react'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('React bindings & Pro hooks robustness audit regressions', () => {
  it('inline async validator in useField / <Field> completes without self-aborting on re-render and uses latest closure', async () => {
    const form = createForm({ initialValues: { username: 'alice' } })
    let calls = 0
    let pending = deferred<string | undefined>()

    function UsernameField({ forbidden }: { forbidden: string }) {
      const field = useField('username', {
        rules: {
          validator: async (value) => {
            calls += 1
            const msg = await pending.promise
            return value === forbidden ? (msg ?? 'taken') : undefined
          },
        },
      })
      return (
        <div>
          <input
            aria-label="username"
            value={field.value}
            onChange={(e) => field.onChange(e.target.value)}
            onBlur={field.onBlur}
          />
          <span data-testid="validating">{String(field.validating)}</span>
          <span data-testid="err">{field.errors.join(',')}</span>
        </div>
      )
    }

    const view = render(
      <Form form={form}>
        <UsernameField forbidden="alice" />
      </Form>,
    )

    // Submit with an inline async validator must not abort itself or fail with SubmitUnstableError
    const submitPromise = form.submit()
    await act(async () => { await Promise.resolve() })
    expect(view.getByTestId('validating').textContent).toBe('true')
    expect(calls).toBe(1)

    await act(async () => {
      pending.resolve('already taken')
      await expect(submitPromise).rejects.toEqual([{ path: 'username', messages: ['already taken'] }])
    })
    expect(view.getByTestId('err').textContent).toBe('already taken')
    expect(calls).toBe(1)

    // Updating closure prop (`forbidden`) must be seen on the next validation (no stale closure)
    view.rerender(
      <Form form={form}>
        <UsernameField forbidden="bob" />
      </Form>,
    )
    pending = deferred<string | undefined>()
    const okSubmit = form.submit()
    await act(async () => {
      pending.resolve('already taken')
      await expect(okSubmit).resolves.toEqual({ username: 'alice' })
    })
    expect(view.getByTestId('err').textContent).toBe('')
  })

  it('re-renders <Field> when reaction replaces componentProps with {} or restores JSX props', () => {
    const form = createForm({ initialValues: { city: '' } })
    function Box({ placeholder }: { placeholder?: string }) {
      return <output data-testid="ph">{placeholder ?? 'none'}</output>
    }
    const view = render(
      <Form form={form}>
        <Field name="city" component={[Box, { placeholder: 'Pick a city' }]} />
      </Form>,
    )
    expect(view.getByTestId('ph').textContent).toBe('Pick a city')

    act(() => form.batch((d) => { d.city.$componentProps = {} }))
    expect(view.getByTestId('ph').textContent).toBe('none')

    act(() => form.batch((d) => { d.city.$componentProps = undefined as never }))
    expect(view.getByTestId('ph').textContent).toBe('Pick a city')
  })

  it('<TreeField> inherits childrenKey and rowKey registered on createForm({ trees })', () => {
    interface Item { code: string; label: string; items?: Item[] }
    const form = createForm<{ menus: Item[] }>({
      initialValues: {
        menus: [
          { code: 'm1', label: 'Root', items: [{ code: 'm1-1', label: 'Child' }] },
        ],
      },
      trees: { menus: { childrenKey: 'items', rowKey: 'code' } },
    })
    const keys: string[] = []
    function Label() {
      const field = useField<Item, 'label'>('label')
      return <span>{field.value}</span>
    }
    const view = render(
      <Form form={form}>
        <TreeField name="menus">
          {(node) => {
            keys.push(node.key)
            return (
              <div data-node-key={node.key} data-path={node.path}>
                <Label />
                {node.children}
              </div>
            )
          }}
        </TreeField>
      </Form>,
    )
    expect(keys).toEqual(['m1', 'm1-1'])
    expect(view.container.querySelector('[data-node-key="m1-1"]')?.getAttribute('data-path')).toBe('menus.0.items.0')
    expect(view.getByText('Child')).toBeTruthy()
  })

  it('<ObjectField> manages flags via mount-scoped JSX lease without mutating during render', () => {
    const form = createForm({ initialValues: { user: { name: 'Ada' } } })
    function NameView() {
      const field = useField<{ name: string }, 'name'>('name')
      return <output data-testid="state">{`${field.disabled}:${field.omit}`}</output>
    }
    function Page({ show, disabled, omit }: { show: boolean; disabled?: boolean; omit?: boolean }) {
      return (
        <Form form={form}>
          {show && (
            <ObjectField name="user" disabled={disabled} omit={omit}>
              <NameView />
            </ObjectField>
          )}
        </Form>
      )
    }

    const view = render(<Page show disabled omit />)
    expect(view.getByTestId('state').textContent).toBe('true:true')
    expect(form.getSubmitValues()).toEqual({})

    // Removing props releases the JSX flag lease
    view.rerender(<Page show disabled={undefined} omit={undefined} />)
    expect(view.getByTestId('state').textContent).toBe('false:false')
    expect(form.getSubmitValues()).toEqual({ user: { name: 'Ada' } })

    // Re-applying and unmounting releases the JSX flag lease
    view.rerender(<Page show disabled omit />)
    expect(form.getSubmitValues()).toEqual({})
    view.rerender(<Page show={false} />)
    expect(form.getSubmitValues()).toEqual({ user: { name: 'Ada' } })
  })

  it('keeps useSyncExternalStore subscriptions stable across re-renders in useField and useArrayField', () => {
    const form = createForm({ initialValues: { title: 'a', rows: [{ id: '1' }] } })
    const engine = engineOf(form)
    const pathSpy = vi.spyOn(engine, 'subscribePath')
    const structSpy = vi.spyOn(engine, 'subscribeStructure')

    function Inner({ tick }: { tick: number }) {
      const title = useField('title')
      const rows = useArrayField('rows')
      return <span>{tick}:{title.value}:{rows.keys.length}</span>
    }

    const view = render(<Form form={form}><Inner tick={0} /></Form>)
    const pathCalls = pathSpy.mock.calls.length
    const structCalls = structSpy.mock.calls.length

    view.rerender(<Form form={form}><Inner tick={1} /></Form>)
    view.rerender(<Form form={form}><Inner tick={2} /></Form>)
    act(() => form.setValue('title', 'b'))

    expect(pathSpy.mock.calls.length).toBe(pathCalls)
    expect(structSpy.mock.calls.length).toBe(structCalls)
  })

  it('useShadowForm disposes pending EnumSource loads on cancel, reopen, and unmount (including StrictMode)', async () => {
    const signals: AbortSignal[] = []
    const source = EnumSource.from((_p: string, { signal }) => {
      signals.push(signal)
      return new Promise<{ label: string; value: string }[]>(() => {})
    })
    const { result, unmount } = renderHook(
      () => useShadowForm({ fields: { city: { enum: source.with('a') } } }),
      { wrapper: ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode> },
    )
    await act(async () => { await result.current.open({ city: '' }) })
    const openSignal = signals[signals.length - 1]!
    expect(openSignal.aborted).toBe(false)

    act(() => result.current.cancel())
    expect(openSignal.aborted).toBe(true)

    await act(async () => { await result.current.open({ city: '' }) })
    const secondSignal = signals[signals.length - 1]!
    expect(secondSignal.aborted).toBe(false)

    unmount()
    expect(secondSignal.aborted).toBe(true)
  })

  it('useQueryTable ignores submit completion when unmounted during async validation', async () => {
    const gate = deferred<string | undefined>()
    const request = vi.fn(async () => ({ data: [{ id: 1 }], total: 1 }))
    const external = createForm({
      initialValues: { q: 'hello', page: 2, pageSize: 10, selectedKeys: ['1'] },
      fields: { q: { rules: { validator: () => gate.promise } } },
    })
    const { result, unmount } = renderHook(() => useQueryTable({ form: external, request }))
    expect(request).toHaveBeenCalledTimes(1)

    let submitDone!: Promise<void>
    act(() => { submitDone = result.current.submit() })
    unmount()

    await act(async () => {
      gate.resolve(undefined)
      await submitDone
    })
    expect(external.getValue('page')).toBe(2)
    expect(external.getValue('selectedKeys')).toEqual(['1'])
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('useSuggestion distinguishes string and number option values in remember and labelOf', () => {
    const { result } = renderHook(() => useSuggestion({ fetch: () => [] }))
    act(() => {
      result.current.remember([
        { label: 'Number One', value: 1 },
        { label: 'String One', value: '1' },
      ])
    })
    expect(result.current.labelOf(1)).toBe('Number One')
    expect(result.current.labelOf('1')).toBe('String One')
    expect(result.current.options).toHaveLength(2)
  })

  it('useColumnSettings composes batched move/moveKey calls and ignores negative from index', () => {
    const cols = [{ key: 'a' }, { key: 'b' }, { key: 'c' }]
    const { result } = renderHook(() => useColumnSettings(cols))
    act(() => {
      result.current.move(0, 2) // [b, c, a]
      result.current.move(1, 0) // [c, b, a]
    })
    expect(result.current.items.map((c) => c.key)).toEqual(['c', 'b', 'a'])

    act(() => {
      result.current.move(-1, 0)
    })
    expect(result.current.items.map((c) => c.key)).toEqual(['c', 'b', 'a'])

    act(() => {
      result.current.moveKey('a', 'c') // [a, c, b]
      result.current.moveKey('b', 'a') // [b, a, c]
    })
    expect(result.current.items.map((c) => c.key)).toEqual(['b', 'a', 'c'])
  })

  it('useArrayTable clamps invalid pageSize <= 0 and deduplicates concurrent removing keys', async () => {
    const form = createForm({ initialValues: { rows: [{ id: 'a' }, { id: 'b' }] } })
    const gate = deferred<void>()
    const { result } = renderHook(
      () => useArrayTable<{ id: string }>('rows', {
        rowKey: 'id',
        pagination: { pageSize: 0 },
        onRemove: () => gate.promise,
      }),
      { wrapper: ({ children }: { children: ReactNode }) => <Form form={form}>{children}</Form> },
    )
    expect(result.current.pageSize).toBe(1)
    expect(result.current.pageCount).toBe(2)

    let p1!: Promise<boolean>
    let p2!: Promise<boolean>
    act(() => {
      p1 = result.current.remove(0)
      p2 = result.current.remove(0)
    })
    expect(result.current.removing).toEqual(['a'])

    await act(async () => {
      gate.resolve(undefined)
      await Promise.all([p1, p2])
    })
    expect(result.current.removing).toEqual([])
  })

  it('useLazyCascader updates options reference when node.loading becomes true', async () => {
    const childrenGate = deferred<CascaderOption[]>()
    const load = vi.fn((path: Array<string | number>) => {
      if (!path.length) return [{ label: 'ZJ', value: 'zj', isLeaf: false }]
      return childrenGate.promise
    })
    const { result } = renderHook(() => useLazyCascader({ load }))
    await act(async () => { await Promise.resolve() })
    const beforeOptions = result.current.options
    expect(beforeOptions[0]?.loading).toBeUndefined()

    let loadingTask!: Promise<void>
    await act(async () => {
      loadingTask = result.current.loadChildren(['zj'])
      await Promise.resolve()
    })
    expect(result.current.options).not.toBe(beforeOptions)
    expect(result.current.options[0]?.loading).toBe(true)

    await act(async () => {
      childrenGate.resolve([{ label: 'HZ', value: 'hz', isLeaf: true }])
      await loadingTask
    })
    expect(result.current.options[0]?.loading).toBe(false)
    expect(result.current.options[0]?.children?.[0]?.value).toBe('hz')
  })

  it('ArrayField and TreeField ignore malformed drag payloads without shifting row 0', () => {
    const form = createForm({ initialValues: { rows: [{ id: 'a' }, { id: 'b' }] } })
    const { result } = renderHook(() => useArrayField('rows'), {
      wrapper: ({ children }: { children: ReactNode }) => <Form form={form}>{children}</Form>,
    })
    const dropProps = result.current.dragProps(1)
    act(() => {
      dropProps.onDrop({
        preventDefault: () => {},
        stopPropagation: () => {},
        dataTransfer: { getData: () => 'rows|' },
      } as any)
    })
    expect(form.getValue('rows').map((r) => r.id)).toEqual(['a', 'b'])
  })

  it('useState wrapper check: Field stays interactive after multiple renders', () => {
    const form = createForm({ initialValues: { note: '' } })
    function Host() {
      const [count, setCount] = useState(0)
      return (
        <Form form={form}>
          <button type="button" onClick={() => setCount((c) => c + 1)}>inc {count}</button>
          <Field name="note">{(f) => <input aria-label="note" value={f.value} onChange={(e) => f.onChange(e.target.value)} />}</Field>
        </Form>
      )
    }
    const view = render(<Host />)
    fireEvent.click(view.getByRole('button'))
    fireEvent.change(view.getByLabelText('note'), { target: { value: 'hi' } })
    expect(form.getValue('note')).toBe('hi')
  })
})
