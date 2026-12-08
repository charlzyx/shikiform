// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createForm, Field, Form, useWatch } from '@shikiform/react'
import { engineOf } from '../packages/core/src/engine/create'
import { Input } from './fixtures/native-kit'
import { useQueryTable, type QueryHookArgs, type QueryRequestArgs } from '@shikiform/react'
import { normalizeFilters, normalizeSort } from '../packages/react/src/hooks/use-query-table'

afterEach(() => cleanup())

interface Row {
  id: string
  status: 'active' | 'disabled'
  n: number
}

const ROWS: Row[] = Array.from({ length: 25 }, (_, i) => ({
  id: `row-${String(i + 1).padStart(3, '0')}`,
  status: i % 2 === 0 ? 'active' : 'disabled',
  n: i + 1,
}))

/** A fake backend that honours column filters and sort, like a real one would. */
function backend() {
  return vi.fn(async ({ page, pageSize, filters, sorter }: QueryRequestArgs<unknown>) => {
    let rows = ROWS.filter((row) => !filters.status || filters.status.includes(row.status))
    const sort = sorter[0]
    if (sort) rows = [...rows].sort((a, b) => (sort.order === 'ascend' ? 1 : -1) * ((a as any)[sort.field] - (b as any)[sort.field]))
    return { data: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length }
  })
}

function setup() {
  const request = backend()
  const hook = renderHook(() =>
    useQueryTable({ initialValues: { q: '' } as { q: string; page?: number; pageSize?: number; selectedKeys?: string[] }, request, defaultPageSize: 10 }),
  )
  return { request, hook }
}

describe('useQueryTable paging display', () => {
  it('gives a shared query cache separate keys for independent tables and stable inputs for retries', async () => {
    const seen = new Set<string>()
    let query!: QueryHookArgs<string>
    const queryHook = (args: QueryHookArgs<string>) => {
      seen.add(JSON.stringify(args.queryKey))
      query = args
      return { data: undefined, isFetching: false }
    }
    const first = renderHook(() => useQueryTable({
      initialValues: { page: 1 }, useQuery: queryHook, request: async ({ page }) => ({ data: [String(page)], total: 2 }),
    }))
    const firstQuery = query
    const second = renderHook(() => useQueryTable({
      initialValues: { page: 1 }, useQuery: queryHook, request: async () => ({ data: ['another table'], total: 1 }),
    }))
    expect(query.queryKey).not.toEqual(firstQuery.queryKey)
    expect(seen.size).toBe(2)
    second.unmount()
    act(() => first.result.current.setPage(2))
    const ctx = { signal: new AbortController().signal }
    await expect(firstQuery.queryFn(ctx)).resolves.toMatchObject({ data: ['1'] })
    await expect(query.queryFn(ctx)).resolves.toMatchObject({ data: ['2'] })
  })

  it('keeps class instances from a response in the editable rows and reset baseline', async () => {
    class Amount {
      constructor(readonly cents: number) {}
      dollars() { return this.cents / 100 }
    }
    const price = new Amount(375)
    const { result } = renderHook(() => useQueryTable({
      initialValues: { rows: [] as { price: Amount }[] },
      rows: 'rows',
      request: async () => ({ data: [{ price }], total: 1 }),
    }))
    await waitFor(() => expect(result.current.data).toHaveLength(1))
    expect(result.current.form.getValue('rows.0.price')).toBe(price)
    act(() => result.current.form.reset())
    expect(result.current.form.getValue('rows.0.price').dollars()).toBe(3.75)
    expect(result.current.form.dirty).toBe(false)
  })

  it('server paging leaves a caller hidden page and none pageSize unrendered', async () => {
    const request = backend()
    const hook = renderHook(() =>
      useQueryTable({
        initialValues: { q: '', page: 1, pageSize: 10 } as { q: string; page: number; pageSize: number },
        fields: { page: { visible: false }, pageSize: { visible: false, omit: true } },
        request,
      }),
    )
    await waitFor(() => expect(hook.result.current.data.length).toBeGreaterThan(0))
    const form = engineOf(hook.result.current.form)
    expect(form.binding('page').visible).toBe(false)
    expect(form.binding('pageSize').visible).toBe(false)
    const values = form.getSubmitValues() as { page?: number; pageSize?: number }
    expect(values.page).toBe(1)
    expect(values).not.toHaveProperty('pageSize')

    function Probe() {
      const table = useQueryTable({
        initialValues: { q: '', page: 1, pageSize: 10 } as { q: string; page: number; pageSize: number },
        fields: { page: { visible: false }, pageSize: { visible: false, omit: true } },
        request,
      })
      return (
        <Form form={table.form}>
          <Field name="page" component={[Input, { 'data-testid': 'page-field' }]} />
          <Field name="pageSize" component={[Input, { 'data-testid': 'size-field' }]} />
        </Form>
      )
    }
    render(<Probe />)
    expect(screen.queryByTestId('page-field')).toBeNull()
    expect(screen.queryByTestId('size-field')).toBeNull()
  })

  it('client paging omits page from submit without painting over hidden or none', async () => {
    const request = backend()
    const hook = renderHook(() =>
      useQueryTable({
        mode: 'client',
        initialValues: { q: '', page: 1, pageSize: 10 } as { q: string; page: number; pageSize: number },
        fields: { page: { visible: false }, pageSize: { visible: false, omit: true } },
        request,
      }),
    )
    await waitFor(() => expect(hook.result.current.data.length).toBeGreaterThan(0))
    const form = engineOf(hook.result.current.form)
    expect(form.binding('page').visible).toBe(false)
    expect(form.binding('pageSize').visible).toBe(false)
    const values = form.getSubmitValues() as { page?: number; pageSize?: number }
    expect(values).not.toHaveProperty('page')
    expect(values).not.toHaveProperty('pageSize')
  })
})

describe('useQueryTable column filters keep the selection inside the result (#3)', () => {
  it('a column filter change clears the old selection, so a batch action cannot touch hidden rows', async () => {
    const { request, hook } = setup()
    await waitFor(() => expect(hook.result.current.data).toHaveLength(10))
    act(() => hook.result.current.setSelectedKeys(['row-001']))
    expect(hook.result.current.selectedKeys).toEqual(['row-001'])
    act(() => hook.result.current.onTableChange({}, { status: ['disabled'] }, {}, { action: 'filter' }))
    await waitFor(() => expect(hook.result.current.data.every((row) => row.status === 'disabled')).toBe(true))
    expect(hook.result.current.selectedKeys).toEqual([])
    expect(hook.result.current.page).toBe(1)
    expect(request.mock.calls.at(-1)![0]).toMatchObject({ page: 1, filters: { status: ['disabled'] } })
    // The batch action reads the selection: nothing hidden is in it.
    const visible = new Set(hook.result.current.data.map((row) => row.id))
    expect(hook.result.current.selectedKeys.every((key) => visible.has(key))).toBe(true)
  })

  it('a page change within the same query keeps the selection', async () => {
    const { request, hook } = setup()
    await waitFor(() => expect(hook.result.current.data).toHaveLength(10))
    act(() => hook.result.current.setSelectedKeys(['row-001', 'row-002']))
    act(() => hook.result.current.onPageChange(2))
    await waitFor(() => expect(hook.result.current.data[0]!.id).toBe('row-011'))
    expect(hook.result.current.selectedKeys).toEqual(['row-001', 'row-002'])
    expect(request.mock.calls.at(-1)![0]).toMatchObject({ page: 2 })
    // antd fires Table onChange for paging too; that action is the pager's, not a filter change.
    act(() => hook.result.current.onTableChange({ current: 3 }, {}, {}, { action: 'paginate' }))
    expect(hook.result.current.page).toBe(2)
    expect(hook.result.current.selectedKeys).toEqual(['row-001', 'row-002'])
  })

  it('re-sending the same filters does nothing', async () => {
    const { request, hook } = setup()
    await waitFor(() => expect(hook.result.current.data).toHaveLength(10))
    act(() => hook.result.current.setFilters({ status: ['active'] }))
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    act(() => hook.result.current.setSelectedKeys(['row-001']))
    act(() => hook.result.current.onTableChange({}, { status: ['active'], n: null }, undefined, { action: 'filter' }))
    expect(hook.result.current.selectedKeys).toEqual(['row-001'])
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('useQueryTable sort and filter passthrough', () => {
  it('forwards the sorter, returns to page 1, keeps the selection; reset clears sort and filters', async () => {
    const { request, hook } = setup()
    await waitFor(() => expect(hook.result.current.data).toHaveLength(10))
    act(() => hook.result.current.onPageChange(2))
    await waitFor(() => expect(hook.result.current.data[0]!.id).toBe('row-011'))
    act(() => hook.result.current.setSelectedKeys(['row-003']))
    act(() => hook.result.current.onTableChange({}, {}, { columnKey: 'n', field: 'n', order: 'descend' }, { action: 'sort' }))
    await waitFor(() => expect(hook.result.current.data[0]!.id).toBe('row-025'))
    expect(hook.result.current.page).toBe(1)
    expect(hook.result.current.selectedKeys).toEqual(['row-003'])
    expect(hook.result.current.sortOrderOf('n')).toBe('descend')
    expect(request.mock.calls.at(-1)![0]).toMatchObject({ page: 1, sorter: [{ field: 'n', order: 'descend' }], filters: {} })
    act(() => hook.result.current.setFilters({ status: ['active'] }))
    await waitFor(() => expect(hook.result.current.filteredValueOf('status')).toEqual(['active']))
    act(() => hook.result.current.reset())
    await waitFor(() => expect(hook.result.current.data[0]!.id).toBe('row-001'))
    expect(hook.result.current.sorter).toEqual([])
    expect(hook.result.current.filters).toEqual({})
    expect(request.mock.calls.at(-1)![0]).toMatchObject({ sorter: [], filters: {} })
  })

  it('normalizes antd sorter / filter shapes', () => {
    expect(normalizeSort([{ field: ['a', 'b'], order: 'ascend' }, { columnKey: 'c', order: null }, { columnKey: 'd', field: 'x', order: 'descend' }])).toEqual([
      { field: 'a.b', order: 'ascend' },
      { field: 'd', order: 'descend' },
    ])
    expect(normalizeFilters({ a: null, b: [], c: ['x', 1], d: 'y' })).toEqual({ c: ['x', 1], d: ['y'] })
  })
})

describe('useQueryTable stable actions', () => {
  it('keeps action identities across renders and uses the latest state', async () => {
    const request = backend()
    let params = (v: { q: string }) => ({ q: v.q })
    const hook = renderHook(() =>
      useQueryTable({ initialValues: { q: '' } as { q: string; page?: number; pageSize?: number; selectedKeys?: string[] }, params: (v) => params(v), request, defaultPageSize: 10 }),
    )
    await waitFor(() => expect(hook.result.current.data.length).toBe(10))
    const first = hook.result.current
    const keys = ['submit', 'reset', 'refresh', 'onPageChange', 'setSelectedKeys', 'setSorter', 'setFilters', 'onTableChange'] as const
    act(() => first.onPageChange(2))
    await waitFor(() => expect(hook.result.current.data[0]?.id).toBe('row-011'))
    hook.rerender()
    for (const key of keys) expect(hook.result.current[key]).toBe(first[key])

    // A stale reference still refreshes the current page.
    request.mockClear()
    act(() => first.refresh())
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    expect(request.mock.calls[0]![0].page).toBe(2)
  })

  it('refresh in useEffect deps does not loop', async () => {
    const request = backend()
    const hook = renderHook(() => {
      const table = useQueryTable({ initialValues: { q: '' } as { q: string; page?: number; pageSize?: number; selectedKeys?: string[] }, request })
      const { refresh } = table
      useEffectOnce(refresh)
      return table
    })
    await waitFor(() => expect(hook.result.current.data.length).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 50))
    expect(request.mock.calls.length).toBeLessThanOrEqual(2)
  })
})

function useEffectOnce(fn: () => void) {
  useEffect(() => {
    fn()
  }, [fn])
}

describe('useQueryTable initialization without render-phase writes', () => {
  it('starts clean (edited=false, dirty=false) when creating its own form', async () => {
    const hook = renderHook(() =>
      useQueryTable({
        initialValues: { keyword: '' } as { keyword: string; page?: number; pageSize?: number; selectedKeys?: string[] },
        request: async () => ({ data: [], total: 0 }),
      }),
    )
    expect(hook.result.current.page).toBe(1)
    expect(hook.result.current.pageSize).toBe(10)
    expect(hook.result.current.selectedKeys).toEqual([])
    expect(hook.result.current.form.edited).toBe(false)
    expect(hook.result.current.form.dirty).toBe(false)
    await waitFor(() => expect(hook.result.current.fetching).toBe(false))
  })

  it('does not write to an external form during render or trigger cross-component render errors', async () => {
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      errors.push(args.join(' '))
    })
    try {
      const externalForm = createForm<{ keyword: string; page?: number; pageSize?: number; selectedKeys?: string[] }>({
        initialValues: { keyword: '' },
      })

      function Watcher() {
        const page = useWatch(externalForm, (d) => d.page.$value)
        return <span data-testid="watched-page">{String(page)}</span>
      }

      function TablePart() {
        const table = useQueryTable({
          form: externalForm,
          request: async () => ({ data: [], total: 0 }),
        })
        return <span data-testid="table-page">{table.page}</span>
      }

      function App() {
        const [showTable, setShowTable] = useState(false)
        return (
          <div>
            <Watcher />
            <button onClick={() => setShowTable(true)}>mount</button>
            {showTable && <TablePart />}
          </div>
        )
      }

      const view = render(<App />)
      expect(view.getByTestId('watched-page').textContent).toBe('undefined')
      fireEvent.click(view.getByText('mount'))

      await waitFor(() => expect(view.getByTestId('watched-page').textContent).toBe('1'))
      expect(view.getByTestId('table-page').textContent).toBe('1')
      expect(externalForm.edited).toBe(false)
      expect(externalForm.dirty).toBe(false)
      expect(errors.find((msg) => msg.includes('Cannot update a component'))).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
  })
})
