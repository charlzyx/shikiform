// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { StrictMode, useEffect, useRef, type DragEvent, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ArrayField,
  createForm,
  defineEffects,
  EnumSource,
  Field,
  Form,
  ShikiUsageError,
  useArrayField,
  useArrayTable,
  useColumnSettings,
  useLazyCascader,
  useQueryTable,
  useShadowForm,
  type CascaderOption,
  type ColumnSettingInput,
  type DragProps,
  type QueryRequestArgs,
} from '@shikiform/react'
import { useBuiltinQuery } from '../packages/react/src/hooks/use-query-table'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('1. useArrayTable bracket paths, pagination teleportation, live actions, removing ref-count & selection pruning', () => {
  it('normalizes bracket paths via resolveName, subscribes to structure updates, and enforces dev scope-prefix guard', () => {
    type Item = { id: string; label: string }
    const form = createForm({
      initialValues: {
        groups: [{ items: [{ id: 'i1', label: 'One' }, { id: 'i2', label: 'Two' }] as Item[] }],
      },
    })
    const wrapper = ({ children }: { children: ReactNode }) => <Form form={form}>{children}</Form>
    const { result } = renderHook(() => useArrayTable<Item>('groups[0].items', { rowKey: 'id' }), { wrapper })

    expect(result.current.path).toBe('groups.0.items')
    expect(result.current.pageRows.map((r) => r.key)).toEqual(['i1', 'i2'])

    // External push on normalized path triggers useArrayTable re-render
    const arrHook = renderHook(() => useArrayField('groups.0.items', { rowKey: 'id' }), { wrapper })
    act(() => arrHook.result.current.push({ id: 'i3', label: 'Three' }))
    expect(result.current.pageRows.map((r) => r.key)).toEqual(['i1', 'i2', 'i3'])

    // Repeated scope prefix inside <ArrayField> throws ShikiUsageError in development
    function BadScopedTable() {
      useArrayTable('groups[0].items')
      return null
    }
    expect(() =>
      render(
        <Form form={form}>
          <ArrayField name="groups">{() => <BadScopedTable />}</ArrayField>
        </Form>,
      ),
    ).toThrow(ShikiUsageError)
  })

  it('prevents pagination teleportation and preserves selectedKeys/expandedKeys when pageCount shrinks then grows again', async () => {
    type Row = { id: number; name: string }
    let seq = 100
    const initialRows: Row[] = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, name: `r${i + 1}` }))
    const form = createForm({ initialValues: { rows: initialRows } })
    const wrapper = ({ children }: { children: ReactNode }) => <Form form={form}>{children}</Form>
    const { result } = renderHook(
      () =>
        useArrayTable<Row>('rows', {
          rowKey: 'id',
          createRowKey: () => ++seq,
          pagination: { pageSize: 5 },
        }),
      { wrapper },
    )

    // Go to page 2 (1 row: id=6)
    act(() => result.current.setPage(2))
    expect(result.current.page).toBe(2)
    expect(result.current.pageRows.map((r) => r.key)).toEqual(['6'])

    // Remove the only row on page 2 -> clamps back to page 1 (5 rows, pageCount=1)
    await act(async () => {
      await result.current.remove(5)
    })
    expect(result.current.page).toBe(1)
    expect(result.current.pageCount).toBe(1)

    // Select & expand row '1' on page 1, then copy row 0 (making 6 rows -> pageCount=2 again)
    act(() => {
      result.current.setSelectedKeys(['1'])
      result.current.setExpandedKeys(['1'])
    })
    act(() => {
      result.current.copy(0)
    })

    expect(result.current.pageCount).toBe(2)
    expect(result.current.page).toBe(1)
    expect(result.current.selectedKeys).toEqual(['1'])
    expect(result.current.expandedKeys).toEqual(['1'])
  })

  it('syncs client pagination when controlled options.pagination.current / pageSize props change', () => {
    type Row = { id: number }
    const form = createForm({
      initialValues: { rows: Array.from({ length: 12 }, (_, i) => ({ id: i + 1 })) as Row[] },
    })
    const wrapper = ({ children }: { children: ReactNode }) => <Form form={form}>{children}</Form>
    const { result, rerender } = renderHook(
      ({ current, pageSize }: { current?: number; pageSize?: number }) =>
        useArrayTable<Row>('rows', {
          rowKey: 'id',
          pagination: { current, pageSize },
        }),
      {
        wrapper,
        initialProps: { current: 1, pageSize: 5 },
      },
    )

    expect(result.current.page).toBe(1)
    expect(result.current.pageSize).toBe(5)
    expect(result.current.pageRows.map((r) => r.key)).toEqual(['1', '2', '3', '4', '5'])

    rerender({ current: 2, pageSize: 5 })
    expect(result.current.page).toBe(2)
    expect(result.current.pageRows.map((r) => r.key)).toEqual(['6', '7', '8', '9', '10'])

    rerender({ current: 2, pageSize: 4 })
    expect(result.current.pageSize).toBe(4)
    expect(result.current.page).toBe(2)
    expect(result.current.pageRows.map((r) => r.key)).toEqual(['5', '6', '7', '8'])
  })

  it('reads live structureKeys in moveDown, moveUp, and remove during same-tick batched mutations', async () => {
    type Row = { id: string }
    const form = createForm({ initialValues: { rows: [] as Row[] } })
    const wrapper = ({ children }: { children: ReactNode }) => <Form form={form}>{children}</Form>
    const { result } = renderHook(() => useArrayTable<Row>('rows', { rowKey: 'id' }), { wrapper })

    // Same-tick add(a); add(b); moveDown(0) when render-time `rows` was empty
    act(() => {
      result.current.add({ id: 'a' })
      result.current.add({ id: 'b' })
      result.current.moveDown(0)
    })
    expect(form.getValue('rows')).toEqual([{ id: 'b' }, { id: 'a' }])

    // Same-tick add(c); remove(2) before render catches up
    let removed = false
    await act(async () => {
      result.current.add({ id: 'c' })
      removed = await result.current.remove(2)
    })
    expect(removed).toBe(true)
    expect(form.getValue('rows')).toEqual([{ id: 'b' }, { id: 'a' }])
  })

  it('reference-counts overlapping async remove(0) calls so removing stays active until all settle', async () => {
    const firstGate = deferred<void>()
    const secondGate = deferred<void>()
    let call = 0
    const form = createForm({ initialValues: { rows: [{ id: 'a' }, { id: 'b' }] } })
    const wrapper = ({ children }: { children: ReactNode }) => <Form form={form}>{children}</Form>
    const { result } = renderHook(
      () =>
        useArrayTable<{ id: string }>('rows', {
          rowKey: 'id',
          onRemove: () => (++call === 1 ? firstGate.promise : secondGate.promise),
        }),
      { wrapper },
    )

    let p1!: Promise<boolean>
    let p2!: Promise<boolean>
    act(() => {
      p1 = result.current.remove(0)
      p2 = result.current.remove(0)
    })
    expect(result.current.removing).toEqual(['a'])

    // Second call rejects while first call is still running -> 'a' must remain in `removing`!
    await act(async () => {
      secondGate.reject(new Error('cancelled second prompt'))
      await expect(p2).resolves.toBe(false)
    })
    expect(result.current.removing).toEqual(['a'])
    expect(form.getValue('rows')).toHaveLength(2)

    // Now first call resolves -> 'a' is removed and `removing` clears to []
    await act(async () => {
      firstGate.resolve(undefined)
      await expect(p1).resolves.toBe(true)
    })
    expect(result.current.removing).toEqual([])
    expect(form.getValue('rows')).toEqual([{ id: 'b' }])
  })

  it('prunes ghost selectedKeys and expandedKeys on external removal unless preserveSelection is true', () => {
    type Row = { id: string }
    const form = createForm({
      initialValues: { rows: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as Row[] },
    })
    const wrapper = ({ children }: { children: ReactNode }) => <Form form={form}>{children}</Form>
    const onSelectionChange = vi.fn()
    const { result: arrayRef } = renderHook(() => useArrayField('rows', { rowKey: 'id' }), { wrapper })
    const { result: tableRef } = renderHook(
      () => useArrayTable<Row>('rows', { rowKey: 'id', onSelectionChange }),
      { wrapper },
    )
    const { result: preservedRef } = renderHook(
      () => useArrayTable<Row>('rows', { rowKey: 'id', preserveSelection: true }),
      { wrapper },
    )

    act(() => {
      tableRef.current.setSelectedKeys(['a', 'b', 'c'])
      tableRef.current.setExpandedKeys(['a', 'b', 'c'])
      preservedRef.current.setSelectedKeys(['a', 'b', 'c'])
    })

    // External remove via useArrayField().remove
    act(() => arrayRef.current.remove(0))
    expect(tableRef.current.selectedKeys).toEqual(['b', 'c'])
    expect(tableRef.current.expandedKeys).toEqual(['b', 'c'])
    expect(preservedRef.current.selectedKeys).toEqual(['a', 'b', 'c'])
    expect(onSelectionChange).toHaveBeenLastCalledWith(['b', 'c'])

    // External replacement via form.setValue
    act(() => form.setValue('rows', [{ id: 'c' }]))
    expect(tableRef.current.selectedKeys).toEqual(['c'])
    expect(tableRef.current.expandedKeys).toEqual(['c'])

    // External form.reset to subset
    act(() => form.reset({ rows: [{ id: 'x' }] }))
    expect(tableRef.current.selectedKeys).toEqual([])
    expect(tableRef.current.expandedKeys).toEqual([])
    expect(preservedRef.current.selectedKeys).toEqual(['a', 'b', 'c'])
  })
})

describe('2. useQueryTable readParams() omit/rows filtering, submit() page/selection order, reset() page sync & initial loading', () => {
  it('omits omit:true fields, selectedKeys, client page/pageSize, and rowsPath from params, and passes structuredCloneable objects', async () => {
    type Row = { id: string; name: string }
    type Values = {
      q: string
      uiSecret: string
      filters: { keyword: string; internalFlag: string }
      list: Row[]
      page: number
      pageSize: number
      selectedKeys: string[]
    }
    const seenWhole: Array<Record<string, unknown>> = []
    const wholeHook = renderHook(() =>
      useQueryTable<Values, any, Row>({
        mode: 'client',
        rows: 'list',
        initialValues: {
          q: 'hello',
          uiSecret: 'drop-me',
          filters: { keyword: 'ada', internalFlag: 'hidden' },
          list: [{ id: 'old', name: 'Old' }],
          page: 1,
          pageSize: 5,
          selectedKeys: ['old'],
        },
        fields: {
          uiSecret: { omit: true },
          'filters.internalFlag': { omit: true },
        },
        request: async ({ params }) => {
          // Must not be a dev read-only Proxy (structuredClone must succeed!)
          seenWhole.push(structuredClone(params))
          return { data: [{ id: '1', name: 'Ada' }], total: 1 }
        },
      }),
    )

    await waitFor(() => expect(wholeHook.result.current.data).toHaveLength(1))
    expect(seenWhole[0]).toEqual({
      q: 'hello',
      filters: { keyword: 'ada' },
    })
    // Editing inline rows still marks form dirty because rowsPath itself is not forced omit:true on the engine
    act(() => wholeHook.result.current.form.setValue('list.0.name', 'Ada Edited'))
    expect(wholeHook.result.current.form.dirty).toBe(true)

    // String params path ('filters') also strips nested omit:true fields and is structuredCloneable
    const seenSubpath: unknown[] = []
    const subpathHook = renderHook(() =>
      useQueryTable<Values>()({
        params: 'filters',
        rows: 'list',
        initialValues: {
          q: 'hello',
          uiSecret: 'drop-me',
          filters: { keyword: 'grace', internalFlag: 'hidden' },
          list: [],
          page: 1,
          pageSize: 5,
          selectedKeys: [],
        },
        fields: {
          'filters.internalFlag': { omit: true },
        },
        request: async ({ params }) => {
          seenSubpath.push(structuredClone(params))
          return { data: [], total: 0 }
        },
      }),
    )
    await waitFor(() => expect(subpathHook.result.current.fetching).toBe(false))
    expect(seenSubpath[0]).toEqual({ keyword: 'grace' })

    // Function params((values) => ...) receives submitted values without omitted keys or rowsPath
    const seenFn: unknown[] = []
    const fnHook = renderHook(() =>
      useQueryTable<Values, Record<string, unknown>, Row>({
        params: (values) => ({ keys: Object.keys(values).sort(), filters: values.filters }),
        rows: 'list',
        mode: 'client',
        initialValues: {
          q: 'hello',
          uiSecret: 'drop-me',
          filters: { keyword: 'alan', internalFlag: 'hidden' },
          list: [{ id: '1', name: 'stale' }],
          page: 1,
          pageSize: 5,
          selectedKeys: ['1'],
        },
        fields: {
          uiSecret: { omit: true },
          'filters.internalFlag': { omit: true },
        },
        request: async ({ params }) => {
          seenFn.push(structuredClone(params))
          return { data: [], total: 0 }
        },
      }),
    )
    await waitFor(() => expect(fnHook.result.current.fetching).toBe(false))
    expect(seenFn[0]).toEqual({
      keys: ['filters', 'q'],
      filters: { keyword: 'alan' },
    })

    // String params path ('params') that is ITSELF marked omit: true (computed reaction payload, e.g. /play/query)
    // retains the requested root while still stripping own-omitted descendants ('params.secret')
    type DerivedQueryValues = {
      keyword: string
      params: { keyword?: string; secret?: string }
      list: Row[]
      page: number
      pageSize: number
      selectedKeys: string[]
    }
    const seenDerived: unknown[] = []
    const derivedEffects = defineEffects<DerivedQueryValues>(({ reaction }) => {
      reaction((d) => {
        const kw = d.keyword.$value.trim()
        d.params.$value = kw ? { keyword: kw, secret: 'internal-token' } : { secret: 'internal-token' }
      })
    })
    const derivedHook = renderHook(() =>
      useQueryTable<DerivedQueryValues>()({
        initialValues: {
          keyword: '',
          params: {},
          list: [],
          page: 1,
          pageSize: 5,
          selectedKeys: [],
        },
        effects: [derivedEffects],
        fields: {
          params: { omit: true },
          'params.secret': { omit: true },
        },
        params: 'params',
        rows: 'list',
        request: async ({ params }) => {
          seenDerived.push(structuredClone(params))
          const all: Row[] = [
            { id: '1', name: 'alpha-1' },
            { id: '2', name: 'beta-2' },
          ]
          const filtered = all.filter((r) => !params.keyword || r.name.includes(params.keyword))
          return { data: filtered, total: filtered.length }
        },
      }),
    )
    await waitFor(() => expect(derivedHook.result.current.data).toHaveLength(2))
    expect(seenDerived[0]).toEqual({})
    expect(derivedHook.result.current.form.getSubmitValues()).not.toHaveProperty('params')

    act(() => derivedHook.result.current.form.setValue('keyword', '  alpha  '))
    await act(async () => {
      await derivedHook.result.current.submit()
    })
    await waitFor(() => expect(derivedHook.result.current.data.map((r) => r.name)).toEqual(['alpha-1']))
    expect(seenDerived[1]).toEqual({ keyword: 'alpha' })
  })

  it('resets page=1 and clears selectedKeys BEFORE readParams() in submit(), and syncs page=1 in reset()', async () => {
    const calls: Array<QueryRequestArgs<{ q: string; page: number; pageSize: number; selectedKeys?: string[] }>> = []
    const { result } = renderHook(() =>
      useQueryTable({
        initialValues: { q: 'init', page: 3, pageSize: 10, selectedKeys: [] as string[] },
        request: async (args) => {
          calls.push({ ...args, params: structuredClone(args.params) })
          return { data: [{ id: `p${args.page}` }], total: 30 }
        },
      }),
    )

    await waitFor(() => expect(result.current.fetching).toBe(false))
    expect(result.current.page).toBe(3)

    // Select keys on page 3, edit filter, then submit() -> request must see args.page === 1 AND args.params.page === 1
    act(() => {
      result.current.setSelectedKeys(['r1', 'r2'])
      result.current.form.setValue('q', 'updated')
    })
    await act(async () => {
      await result.current.submit()
    })
    await waitFor(() => expect(result.current.fetching).toBe(false))

    const submitCall = calls.at(-1)!
    expect(submitCall.page).toBe(1)
    expect(submitCall.params.page).toBe(1)
    expect(submitCall.params).not.toHaveProperty('selectedKeys')
    expect(result.current.selectedKeys).toEqual([])
    expect(result.current.page).toBe(1)

    // Move to page 2, then reset() (even though initialValues had page: 3!) -> page and params.page must both be 1
    act(() => result.current.setPage(2))
    await waitFor(() => expect(result.current.fetching).toBe(false))
    act(() => result.current.reset())
    await waitFor(() => expect(result.current.fetching).toBe(false))

    const resetCall = calls.at(-1)!
    expect(result.current.page).toBe(1)
    expect(result.current.form.getValue('page')).toBe(1)
    expect(resetCall.page).toBe(1)
    expect(resetCall.params).toMatchObject({ q: 'init', page: 1 })
  })

  it('reports loading: true and fetching: true on the very first synchronous render frame when not idle', async () => {
    const gate = deferred<{ data: string[]; total: number }>()
    const frames: Array<{ loading: boolean; fetching: boolean }> = []
    const { result } = renderHook(() => {
      const table = useQueryTable({
        initialValues: { q: '' },
        request: () => gate.promise,
      })
      frames.push({ loading: table.loading, fetching: table.fetching })
      return table
    })

    expect(frames[0]).toEqual({ loading: true, fetching: true })
    await act(async () => {
      gate.resolve({ data: ['ok'], total: 1 })
    })
    expect(result.current.loading).toBe(false)
    expect(result.current.fetching).toBe(false)

    // Idle key starts with isFetching: false
    const idleFrames: boolean[] = []
    renderHook(() => {
      const q = useBuiltinQuery({
        queryKey: ['idle'],
        queryFn: async () => ({ data: [], total: 0 }),
        placeholderData: (p) => p,
      })
      idleFrames.push(q.isFetching)
      return q
    })
    expect(idleFrames[0]).toBe(false)
  })
})

describe('3. useShadowForm & shadow-writeback React 18 batching, concurrent confirm(), omitted array rows & StrictMode open()', () => {
  it('allows immediate confirm() right after await open(asyncLoader) under React 18/19 automatic batching', async () => {
    const host = createForm({ initialValues: { profile: { name: 'Before', age: 20 } } })
    const { result } = renderHook(() =>
      useShadowForm<{ name: string; age: number }>({
        form: host,
        name: 'profile',
      }),
    )

    let confirmRes!: Awaited<ReturnType<typeof result.current.confirm>>
    await act(async () => {
      // Both open() completion and confirm() happen in the same microtask chain without an intermediate render flush!
      await result.current.open(async () => {
        await Promise.resolve()
        return { name: 'After', age: 21 }
      })
      confirmRes = await result.current.confirm()
    })

    expect(confirmRes).toEqual({ ok: true, values: { name: 'After', age: 21 } })
    expect(host.getValue('profile')).toEqual({ name: 'After', age: 21 })
    expect(result.current.visible).toBe(false)
  })

  it('guards confirm() against concurrent double invocation so onOk and write-back never double-fire', async () => {
    const saveGate = deferred<void>()
    const onOk = vi.fn(() => saveGate.promise)
    const host = createForm({ initialValues: { list: [] as Array<{ name: string }> } })
    const { result } = renderHook(() =>
      useShadowForm<{ name: string }>({
        form: host,
        name: 'list',
        add: { name: '' },
        onOk,
      }),
    )

    await act(() => result.current.open({ name: 'Once' }))

    let p1!: ReturnType<typeof result.current.confirm>
    let p2!: ReturnType<typeof result.current.confirm>
    act(() => {
      p1 = result.current.confirm()
      p2 = result.current.confirm()
    })

    await expect(p2).resolves.toEqual({ ok: false, errors: [] })
    await act(async () => {
      saveGate.resolve(undefined)
      await expect(p1).resolves.toEqual({ ok: true, values: { name: 'Once' } })
    })

    expect(onOk).toHaveBeenCalledTimes(1)
    expect(host.getValue('list')).toEqual([{ name: 'Once' }])
  })

  it('preserves surviving array elements and their omitted subfields when an earlier array element is omitted', async () => {
    type Item = { id?: string; name: string; secret?: string }
    const host = createForm({
      initialValues: {
        box: {
          items: [
            { id: 'a', name: 'RowA', secret: 'sec-A' },
            { id: 'b', name: 'RowB', secret: 'sec-B' },
            { id: 'c', name: 'RowC', secret: 'sec-C' },
          ] as Item[],
          anon: [
            { name: 'Anon0', secret: 'anon-sec-0' },
            { name: 'Anon1', secret: 'anon-sec-1' },
          ] as Item[],
          tags: ['t0', 't1', 't2'],
        },
      },
      fields: {
        'box.items.*.secret': { omit: true },
        'box.anon.*.secret': { omit: true },
      },
    })

    const { result } = renderHook(() =>
      useShadowForm<{ items: Item[]; anon: Item[]; tags: string[] }>({
        form: host,
        name: 'box',
        effects: [
          defineEffects<{ items: Item[]; anon: Item[]; tags: string[] }>(({ reaction }) => {
            reaction((d) => {
              d.items[0].$omit = true
              d.anon[0].$omit = true
              d.tags[1].$omit = true
            })
          }),
        ],
      }),
    )

    await act(() => result.current.open())
    act(() => {
      result.current.form.setValue('items.1.name', 'RowB-edited')
      result.current.form.setValue('items.2.name', 'RowC-edited')
      result.current.form.setValue('anon.1.name', 'Anon1-edited')
      result.current.form.setValue('tags.2', 't2-edited')
    })

    let res!: Awaited<ReturnType<typeof result.current.confirm>>
    await act(async () => {
      res = await result.current.confirm()
    })

    expect(res).toEqual({
      ok: true,
      values: {
        items: [
          { id: 'b', name: 'RowB-edited' },
          { id: 'c', name: 'RowC-edited' },
        ],
        anon: [{ name: 'Anon1-edited' }],
        tags: ['t0', 't2-edited'],
      },
    })
    expect(host.getValue('box')).toEqual({
      items: [
        { id: 'b', name: 'RowB-edited', secret: 'sec-B' },
        { id: 'c', name: 'RowC-edited', secret: 'sec-C' },
      ],
      anon: [{ name: 'Anon1-edited', secret: 'anon-sec-1' }],
      tags: ['t0', 't2-edited'],
    })
  })

  it('survives <StrictMode> mount-time open(asyncLoader) and open(values) without stranding loading or pausing EnumSource', async () => {
    const loaderGate = deferred<{ city: string }>()
    const CityEnum = EnumSource.from(async () => [
      { label: 'Shanghai', value: 'sh' },
      { label: 'Beijing', value: 'bj' },
    ])

    let latestShadow!: ReturnType<typeof useShadowForm<{ city: string }>>
    function AutoOpenAsyncModal() {
      const shadow = useShadowForm<{ city: string }>({
        fields: { city: { enum: CityEnum.with(undefined) } },
      })
      latestShadow = shadow
      const started = useRef(false)
      useEffect(() => {
        if (!started.current) {
          started.current = true
          void shadow.open(() => loaderGate.promise)
        }
      }, [shadow.open])
      return (
        <Form form={shadow.form}>
          <Field name="city">{(f) => <output data-testid="async-opts">{f.options.map((o) => o.value).join(',')}</output>}</Field>
        </Form>
      )
    }

    const asyncView = render(
      <StrictMode>
        <AutoOpenAsyncModal />
      </StrictMode>,
    )
    expect(latestShadow.visible).toBe(true)
    expect(latestShadow.loading).toBe(true)

    await act(async () => {
      loaderGate.resolve({ city: 'sh' })
    })
    await waitFor(() => expect(latestShadow.loading).toBe(false))
    expect(latestShadow.visible).toBe(true)
    expect(latestShadow.form.getValue('city')).toBe('sh')
    await waitFor(() => expect(asyncView.getByTestId('async-opts').textContent).toBe('sh,bj'))
    asyncView.unmount()

    // Also test synchronous open(values) inside a ref-guarded <StrictMode> mount effect with an EnumSource
    const SyncEnum = EnumSource.from(async () => [{ label: 'Hangzhou', value: 'hz' }])
    let syncShadow!: ReturnType<typeof useShadowForm<{ city: string }>>
    function AutoOpenSyncModal() {
      const shadow = useShadowForm<{ city: string }>({
        fields: { city: { enum: SyncEnum.with(undefined) } },
      })
      syncShadow = shadow
      const started = useRef(false)
      useEffect(() => {
        if (!started.current) {
          started.current = true
          void shadow.open({ city: 'hz' })
        }
      }, [shadow.open])
      return (
        <Form form={shadow.form}>
          <Field name="city">{(f) => <output data-testid="sync-opts">{f.options.map((o) => o.value).join(',')}</output>}</Field>
        </Form>
      )
    }

    const syncView = render(
      <StrictMode>
        <AutoOpenSyncModal />
      </StrictMode>,
    )
    expect(syncShadow.visible).toBe(true)
    expect(syncShadow.loading).toBe(false)
    await waitFor(() => expect(syncView.getByTestId('sync-opts').textContent).toBe('hz'))
  })
})

describe('4. drag.ts cancelled drag (onDragEnd) & cross-array / external drop safety', () => {
  function dragEvent(data = ''): DragEvent<HTMLElement> {
    let stored = data
    return {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      dataTransfer: {
        effectAllowed: '',
        dropEffect: '',
        setData: (_fmt: string, val: string) => {
          stored = val
        },
        getData: () => stored,
      },
    } as unknown as DragEvent<HTMLElement>
  }

  it('clears fromRef on onDragEnd and prioritizes non-empty dataTransfer over stale fromRef on cross-array drops', () => {
    const form = createForm({
      initialValues: {
        left: [{ id: 'L0' }, { id: 'L1' }],
        right: [{ id: 'R0' }, { id: 'R1' }],
      },
    })
    const wrapper = ({ children }: { children: ReactNode }) => <Form form={form}>{children}</Form>
    const leftHook = renderHook(() => useArrayField('left', { rowKey: 'id' }), { wrapper })
    const rightHook = renderHook(() => useArrayField('right', { rowKey: 'id' }), { wrapper })

    const left0: DragProps = leftHook.result.current.dragProps(0)
    const left1: DragProps = leftHook.result.current.dragProps(1)

    // 1) Start drag on left[0], then cancel drag via onDragEnd -> subsequent empty-dataTransfer drop must NOT move left[0]
    act(() => {
      left0.onDragStart(dragEvent())
      left0.onDragEnd?.(dragEvent())
      left1.onDrop(dragEvent(''))
    })
    expect(form.getValue('left').map((r) => r.id)).toEqual(['L0', 'L1'])

    // 2) Start drag on left[0] WITHOUT firing onDragEnd, then drop right[0] ('right|0') or external text onto left[1]
    const rightEvent = dragEvent()
    act(() => {
      left0.onDragStart(dragEvent())
      rightHook.result.current.dragProps(0).onDragStart(rightEvent)
      left1.onDrop(rightEvent)
    })
    expect(form.getValue('left').map((r) => r.id)).toEqual(['L0', 'L1'])

    act(() => {
      left0.onDragStart(dragEvent())
      left1.onDrop(dragEvent('external plain text'))
    })
    expect(form.getValue('left').map((r) => r.id)).toEqual(['L0', 'L1'])

    // 3) Synthetic Playwright drag with empty dataTransfer still falls back to active fromRef when not cancelled
    act(() => {
      left0.onDragStart(dragEvent())
      left1.onDrop(dragEvent(''))
    })
    expect(form.getValue('left').map((r) => r.id)).toEqual(['L1', 'L0'])
  })
})

describe('5. useLazyCascader paths reactivity, Object.is matching & immutable tree updates + useColumnSettings dynamic hidden & fresh reset()', () => {
  it('useLazyCascader re-runs ensure when paths change after mount, matches with Object.is ("" vs 0), and updates nodes immutably', async () => {
    const childGate = deferred<CascaderOption[]>()
    const load = vi.fn(async (path: Array<string | number>): Promise<CascaderOption[]> => {
      if (path.length === 0) {
        return [
          { label: 'EmptyCode', value: '', isLeaf: false },
          { label: 'ZeroCode', value: 0, isLeaf: false },
          { label: 'StrOne', value: '1', isLeaf: false },
          { label: 'NumOne', value: 1, isLeaf: false },
        ]
      }
      if (path.length === 1 && Object.is(path[0], '')) {
        return [{ label: 'EmptyChild', value: 'e-sub', isLeaf: true }]
      }
      if (path.length === 1 && Object.is(path[0], 0)) {
        return childGate.promise
      }
      if (path.length === 1 && Object.is(path[0], 1)) {
        return [{ label: 'NumOneChild', value: 10, isLeaf: true }]
      }
      if (path.length === 1 && Object.is(path[0], '1')) {
        return [{ label: 'StrOneChild', value: '10', isLeaf: true }]
      }
      return []
    })

    const { result, rerender } = renderHook(
      ({ paths }: { paths?: ReadonlyArray<ReadonlyArray<string | number>> }) =>
        useLazyCascader({ load, paths, enabled: true }),
      { initialProps: { paths: [] as ReadonlyArray<ReadonlyArray<string | number>> } },
    )

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.options).toHaveLength(4)

    // Snapshot before loading child of `0`
    const snapBefore = result.current.options
    const zeroNodeBefore = snapBefore[1]!
    expect(zeroNodeBefore.loading).toBeUndefined()
    expect(zeroNodeBefore.children).toBeUndefined()

    // Async backfill changes `paths` after mount when `enabled` was already true!
    rerender({ paths: [[0, 'z-sub'], [1, 10]] })
    await waitFor(() => expect(result.current.options[1]?.loading).toBe(true))

    const snapDuring = result.current.options
    const zeroNodeDuring = snapDuring[1]!
    expect(zeroNodeDuring.loading).toBe(true)
    // Previous snapshot must NOT have been mutated in place!
    expect(zeroNodeBefore.loading).toBeUndefined()
    expect(zeroNodeBefore.children).toBeUndefined()

    await act(async () => {
      childGate.resolve([{ label: 'ZeroChild', value: 'z-sub', isLeaf: true }])
    })
    await waitFor(() => expect(result.current.loading).toBe(false))

    const snapAfter = result.current.options
    expect(snapAfter[1]?.loading).toBe(false)
    expect(snapAfter[1]?.children).toEqual([{ label: 'ZeroChild', value: 'z-sub', isLeaf: true }])
    // Earlier snapshots remain completely unmutated!
    expect(zeroNodeDuring.loading).toBe(true)
    expect(zeroNodeDuring.children).toBeUndefined()
    expect(zeroNodeBefore.loading).toBeUndefined()

    // Object.is distinguishes 0 vs '' and 1 vs '1'
    expect(result.current.labelsOf([0, 'z-sub'])).toEqual(['ZeroCode', 'ZeroChild'])
    expect(result.current.labelsOf(['', 'e-sub'])).toEqual(['EmptyCode'])
    expect(result.current.labelsOf([1, 10])).toEqual(['NumOne', 'NumOneChild'])
    expect(result.current.labelsOf(['1', '10'])).toEqual(['StrOne'])

    await act(() => result.current.loadChildren(['']))
    expect(result.current.labelsOf(['', 'e-sub'])).toEqual(['EmptyCode', 'EmptyChild'])
  })

  it('useColumnSettings hides newly added dynamic hidden:true columns and resets against latest columns defaults', () => {
    const initialCols: ColumnSettingInput[] = [
      { key: 'a', title: 'A', width: 100 },
      { key: 'b', title: 'B', width: 120, hidden: true },
    ]
    const { result, rerender } = renderHook(
      ({ cols }: { cols: readonly ColumnSettingInput[] }) => useColumnSettings(cols),
      { initialProps: { cols: initialCols } },
    )

    expect(result.current.visibleKeys).toEqual(['a'])

    // User explicitly shows 'b', resizes 'a', and sets density to 'compact'
    act(() => {
      result.current.toggle('b')
      result.current.setWidth('a', 180)
      result.current.setDensity('compact')
    })
    expect(result.current.visibleKeys).toEqual(['a', 'b'])

    // Dynamic columns arrive: 'c' (hidden: true) and 'd' (visible by default)
    const updatedCols: ColumnSettingInput[] = [
      { key: 'b', title: 'B-new', width: 130, hidden: true },
      { key: 'a', title: 'A-new', width: 110 },
      { key: 'c', title: 'C-secret', width: 150, hidden: true },
      { key: 'd', title: 'D-public', width: 90 },
    ]
    rerender({ cols: updatedCols })

    // 'b' stays visible (user toggled it earlier), 'c' starts hidden, 'd' starts visible
    expect(result.current.visibleKeys).toEqual(['a', 'b', 'd'])
    expect(result.current.items.find((i) => i.key === 'c')?.show).toBe(false)

    // Toggling dynamic hidden column 'c' reveals it and persists across re-renders
    act(() => result.current.toggle('c'))
    expect(result.current.visibleKeys).toEqual(['a', 'b', 'c', 'd'])
    rerender({ cols: [...updatedCols] })
    expect(result.current.visibleKeys).toEqual(['a', 'b', 'c', 'd'])

    // reset() restores defaults from the LATEST `columns` (order: b, a, c, d; hidden: b, c; widths from latest cols; density: standard)
    act(() => result.current.reset())
    expect(result.current.density).toBe('standard')
    expect(result.current.items).toEqual([
      { key: 'b', title: 'B-new', show: false, width: 130 },
      { key: 'a', title: 'A-new', show: true, width: 110 },
      { key: 'c', title: 'C-secret', show: false, width: 150 },
      { key: 'd', title: 'D-public', show: true, width: 90 },
    ])
    expect(result.current.visibleKeys).toEqual(['a', 'd'])
  })
})
