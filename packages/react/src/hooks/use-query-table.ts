import { engineOf, getAt, normalizePath, setAt } from '@shikiform/core/internal'
import type { EffectDef, FieldPath, FormInstance, FormOptions, PathValue } from '@shikiform/core/internal'
import { safeClone, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from '../compat/react-compat'
import { useForm } from './use-form'

const useCommitEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * Arguments passed to {@link UseQueryTableOptions.request}.
 * `params` is the submitted filter value. `page` / `pageSize` are the form fields.
 * In client mode `page` is omitted from submit and a page change does not call `request` again.
 */
export interface QueryRequestArgs<TParams> {
  params: TParams
  page: number
  pageSize: number
  /** Table sort, in priority order. Empty when the table is unsorted. */
  sorter: QuerySort[]
  /** Table column filters with at least one value, keyed by column key. */
  filters: QueryFilters
  signal: AbortSignal
}

/** One sorted column: the column key (antd `columnKey`, else `dataIndex`) and its direction. */
export interface QuerySort {
  field: string
  order: 'ascend' | 'descend'
}

/** Column filters keyed by column key. Only columns with a selected value appear. */
export type QueryFilters = Record<string, Array<string | number | boolean>>

/**
 * Structural shape of a table sort-change payload accepted by `onTableChange` / `normalizeSort`.
 * `columnKey` wins over `field`; an array `field` is joined with `.`.
 */
export interface SortChangeLike {
  columnKey?: unknown
  field?: unknown
  order?: 'ascend' | 'descend' | null
}

/** `data` is the rows for this response. `total` is the unpaged count in server mode. `extra` carries optional summary metadata. */
export interface QueryRequestResult<TRow, TExtra = unknown> {
  data: TRow[]
  total: number
  extra?: TExtra
}

/**
 * What a TanStack Query `useQuery` (or a compatible hook) should accept.
 * This package does not import `@tanstack/react-query`.
 * Forward `placeholderData` to keep the previous rows visible while the next request is in flight.
 *
 * Pass the same hook on every render. Omit it to use the built-in request runner, which already keeps the previous result.
 */
export interface QueryHookArgs<TRow, TExtra = unknown> {
  queryKey: readonly unknown[]
  queryFn: (ctx: { signal: AbortSignal }) => Promise<QueryRequestResult<TRow, TExtra>>
  placeholderData: <T>(previous: T | undefined) => T | undefined
}

/** Result shape a compatible `useQuery` hook should return to {@link useQueryTable}. */
export interface QueryHookResult<TRow, TExtra = unknown> {
  data: QueryRequestResult<TRow, TExtra> | undefined
  isFetching: boolean
  isPlaceholderData?: boolean
}

export interface UseQueryTableOptions<TValues, TParams, TRow, TExtra = unknown> {
  /** Existing form. When omitted, one is created from `initialValues`. */
  form?: FormInstance<TValues>
  initialValues?: TValues
  effects?: EffectDef<TValues>[]
  fields?: FormOptions<TValues>['fields']
  /**
   * Filter payload. A field path (`'params'`) or `(values) => filters`.
   * Omit to use the whole form value. `TParams` is that payload; `TRow` is one element of `request`'s `data`.
   */
  params?: FieldPath<TValues> | ((values: TValues) => TParams)
  /** Page field. Default `'page'`. Client mode omits it from submit; server mode does not change the caller's `visible` / `omit`. */
  page?: FieldPath<TValues>
  /** Page size field. Default `'pageSize'`. */
  pageSize?: FieldPath<TValues>
  /** Selection field, omitted from submit. Default `'selectedKeys'`. Survives page changes. Cleared by submit and reset. */
  selectedKeys?: FieldPath<TValues>
  /**
   * `server` (default) refetches on submit, reset, refresh, and page change.
   * `client` refetches when filters are submitted and slices the cached rows. `page` is omitted from submit.
   */
  mode?: 'server' | 'client'
  /**
   * Validate the filter fields before `submit()` dispatches a query. Default `true`.
   * When `params` is a field path (`'filters'`), only that subtree is validated so inline-editable `rows` do not block search.
   */
  validateOnSubmit?: boolean
  request: (args: QueryRequestArgs<TParams>) => Promise<QueryRequestResult<TRow, TExtra>>
  /**
   * Optional TanStack Query (or compatible) hook.
   *
   * ```tsx
   * useQuery: (args) => {
   *   const query = useQuery({ queryKey: args.queryKey, queryFn: args.queryFn, placeholderData: args.placeholderData })
   *   return { data: query.data, isFetching: query.isFetching, isPlaceholderData: query.isPlaceholderData }
   * }
   * ```
   */
  useQuery?: (args: QueryHookArgs<TRow, TExtra>) => QueryHookResult<TRow, TExtra>
  defaultPageSize?: number
  /**
   * Array field that receives each response's rows (`data`), so the page can be edited in place
   * (`QueryList` in `@shikiform/antd`). Each response also becomes the initial value of that path,
   * so the form is not `dirty` (or `edited`) until the user changes a row.
   */
  rows?: FieldPath<TValues>
}

/**
 * The returned object is new on each render (it carries `data`, `page`, …), but its action methods
 * (`submit`, `reset`, `refresh`, `setPage` / `onPageChange`, `setSelectedKeys`, `setSorter`, `setFilters`, `onTableChange`)
 * keep one identity for the life of the component and always run the latest logic, so they are safe in
 * `useEffect` / `useCallback` deps. Depend on `table.refresh`, not on `table`.
 */
export interface QueryTableApi<TValues, TParams, TRow, TExtra = unknown> {
  form: FormInstance<TValues>
  /** The `rows` option: the array field each page is written into (`undefined` without it). `QueryList` renders it. */
  rows?: string
  /** Rows for the current page. The previous page stays up while the next request is in flight. */
  data: TRow[]
  total: number
  /** Extra metadata returned alongside `{ data, total }` from the latest resolved `request`. */
  extra: TExtra | undefined
  loading: boolean
  fetching: boolean
  isPlaceholderData: boolean
  page: number
  pageSize: number
  selectedKeys: string[]
  /** Validate filter fields (unless `validateOnSubmit: false`), go to page 1, clear the selection, reload. Skips reload when validation fails. */
  submit: () => Promise<void>
  /** Restore initial values, clear the selection, reload. */
  reset: () => void
  /** Reload the current page. Filters and selection stay. */
  refresh: () => void
  /** Change page. Filters and the selection stay. A new search is what returns to page 1. Same function as `onPageChange`. */
  setPage: (page: number, pageSize?: number) => void
  /** `setPage` under its handler name, to pass to a pager's `onChange`. Same function. */
  onPageChange: (page: number, pageSize?: number) => void
  setSelectedKeys: (keys: string[]) => void
  /** Current table sort, sent to `request` as `sorter`. */
  sorter: QuerySort[]
  /** Current column filters, sent to `request` as `filters`. */
  filters: QueryFilters
  /** Sort by these columns: back to page 1, reload. The selection stays (the result set is the same rows). */
  setSorter: (sorter: QuerySort[]) => void
  /** Filter by these columns: back to page 1, clear the selection, reload. */
  setFilters: (filters: QueryFilters | Record<string, unknown>) => void
  /**
   * Pass to antd `Table` `onChange` (or call with the same arguments). Sort and filter changes go through
   * {@link QueryTableApi.setSorter} / {@link QueryTableApi.setFilters}; a `paginate` action is ignored here, since the
   * pager's own `onChange` calls {@link QueryTableApi.onPageChange}.
   */
  onTableChange: (pagination: unknown, filters?: Record<string, unknown>, sorter?: unknown, extra?: { action?: string }) => void
  /** Controlled `sortOrder` for a column key (`null` when unsorted). */
  sortOrderOf: (key: string) => 'ascend' | 'descend' | null
  /** Controlled `filteredValue` for a column key (`null` when unfiltered). */
  filteredValueOf: (key: string) => Array<string | number | boolean> | null
}

/**
 * Headless query form + table, in the shape of ProTable / ahooks `useAntdTable`, built on ShikiForm.
 * No UI dependency. `QueryList` in `@shikiform/antd` renders it (pass `rows`).
 *
 * `TValues` is inferred from `initialValues` or `form`. `TRow` is inferred from `request`'s `data`.
 * `params: 'filters'` types the request payload as that field's value.
 * `params: (values) => ...` types it as the function's return. Omit `params` to send the whole form value.
 * `page` is omitted from submit in `client` mode and left alone in `server` mode (a caller's `visible` / `omit` stays).
 * `selectedKeys` is always omitted from submit. Neither write changes `visible`.
 */
/**
 * `useQueryTable<Values>()({ initialValues, … })` fixes the form type (so `[]` / `{}` / union literals are checked
 * against `Values`) and still infers the row and the `params` payload. `useQueryTable<Values>(options)` does not:
 * one explicit type argument stops inference of the rest.
 */
export function useQueryTable<TValues>(): {
  <TRow, const P extends FieldPath<TValues>, TExtra = unknown>(
    options: UseQueryTableOptions<TValues, PathValue<TValues, P & string>, TRow, TExtra> & { params: P },
  ): QueryTableApi<TValues, PathValue<TValues, P & string>, TRow, TExtra>
  <TParams, TRow, TExtra = unknown>(
    options: UseQueryTableOptions<TValues, TParams, TRow, TExtra> & { params: (values: TValues) => TParams },
  ): QueryTableApi<TValues, TParams, TRow, TExtra>
  <TRow = unknown, TExtra = unknown>(
    options: Omit<UseQueryTableOptions<TValues, TValues, TRow, TExtra>, 'params'> & { params?: undefined },
  ): QueryTableApi<TValues, TValues, TRow, TExtra>
}
export function useQueryTable<TValues, TRow, const P extends FieldPath<TValues>, TExtra = unknown>(
  options: UseQueryTableOptions<TValues, PathValue<TValues, P & string>, TRow, TExtra> & { params: P },
): QueryTableApi<TValues, PathValue<TValues, P & string>, TRow, TExtra>
export function useQueryTable<TValues, TParams, TRow, TExtra = unknown>(
  options: UseQueryTableOptions<TValues, TParams, TRow, TExtra> & { params: (values: TValues) => TParams },
): QueryTableApi<TValues, TParams, TRow, TExtra>
export function useQueryTable<TValues, TRow = unknown, TExtra = unknown>(
  options: Omit<UseQueryTableOptions<TValues, TValues, TRow, TExtra>, 'params'> & { params?: undefined },
): QueryTableApi<TValues, TValues, TRow, TExtra>
export function useQueryTable<TValues, TParams = TValues, TRow = unknown, TExtra = unknown>(
  options?: UseQueryTableOptions<TValues, TParams, TRow, TExtra>,
): any {
  if (options === undefined) {
    const call = useQueryTable as (options: UseQueryTableOptions<any, any, any, any>) => QueryTableApi<any, any, any, any>
    return (next: UseQueryTableOptions<any, any, any, any>) => call(next)
  }
  const mode = options.mode ?? 'server'
  const pagePath = normalizePath(String(options.page ?? 'page'))
  const sizePath = normalizePath(String(options.pageSize ?? 'pageSize'))
  const selectedPath = normalizePath(String(options.selectedKeys ?? 'selectedKeys'))
  const rowsPath = options.rows ? normalizePath(String(options.rows)) : ''
  const sizeDefault = options.defaultPageSize ?? 10

  // Always one useForm, including when `form` is passed (`undefined` is an empty form, same hooks as `{}`).
  // For a self-created form, merge default page/pageSize/selectedKeys and omit rules into initial options
  // instead of mutating the form during render.
  let ownOptions: FormOptions<TValues> | undefined
  if (!options.form) {
    let initialValues = (options.initialValues ?? {}) as TValues
    if (getAt(initialValues, pagePath) == null) initialValues = setAt(initialValues, pagePath, 1) as TValues
    if (getAt(initialValues, sizePath) == null) initialValues = setAt(initialValues, sizePath, sizeDefault) as TValues
    if (getAt(initialValues, selectedPath) == null) initialValues = setAt(initialValues, selectedPath, []) as TValues
    const fields: Record<string, any> = { ...(options.fields as Record<string, any> | undefined) }
    if (mode === 'client') {
      fields[pagePath] = { ...fields[pagePath], omit: true }
      fields[sizePath] = { ...fields[sizePath], omit: true }
    }
    fields[selectedPath] = { ...fields[selectedPath], omit: true }
    ownOptions = {
      initialValues,
      effects: options.effects,
      fields: fields as FormOptions<TValues>['fields'],
    }
  }
  const created = useForm<TValues>(ownOptions)
  const form = engineOf(options.form ?? created)
  const externalForm = options.form

  useCommitEffect(() => {
    // Submit only. A caller's `visible` / `omit` on these paths stays; server mode does not write them.
    if (mode === 'client') {
      form.registerField(pagePath, { omit: true })
      form.registerField(sizePath, { omit: true })
    }
    if (!externalForm) return
    form.registerField(selectedPath, { omit: true })
    const missingPage = form.getValue(pagePath as never) == null
    const missingSize = form.getValue(sizePath as never) == null
    const missingSelected = form.getValue(selectedPath as never) == null
    if (!missingPage && !missingSize && !missingSelected) return
    let nextInitial = form.initial
    form.batch(() => {
      if (missingPage) {
        form.query(pagePath).$value = 1
        if (getAt(nextInitial, pagePath) == null) nextInitial = setAt(nextInitial, pagePath, 1)
      }
      if (missingSize) {
        form.query(sizePath).$value = sizeDefault
        if (getAt(nextInitial, sizePath) == null) nextInitial = setAt(nextInitial, sizePath, sizeDefault)
      }
      if (missingSelected) {
        form.query(selectedPath).$value = []
        if (getAt(nextInitial, selectedPath) == null) nextInitial = setAt(nextInitial, selectedPath, [])
      }
    })
    if (nextInitial !== form.initial) form.setInitialValues(nextInitial)
  }, [externalForm, form, mode, pagePath, sizePath, selectedPath, sizeDefault])

  const subscribeMeta = useCallback(
    (onStoreChange: () => void) => {
      const stops = [pagePath, sizePath, selectedPath].map((path) => form.subscribePath(path, onStoreChange))
      return () => stops.forEach((stop) => stop())
    },
    [form, pagePath, sizePath, selectedPath],
  )
  const version = useSyncExternalStore(
    subscribeMeta,
    () => form.getPathVersion(pagePath) + form.getPathVersion(sizePath) * 17 + form.getPathVersion(selectedPath) * 131,
    () => 0,
  )
  void version

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const pageRef = useRef(1)
  const sizeRef = useRef(sizeDefault)
  const sortRef = useRef<QuerySort[]>([])
  const filtersRef = useRef<QueryFilters>({})
  const [sortState, setSortState] = useState<QuerySort[]>([])
  const [filterState, setFilterState] = useState<QueryFilters>({})
  const requestRef = useRef(options.request)
  requestRef.current = options.request
  const bump = useRef(0)

  const readParams = (): TParams => {
    const paramPath = typeof options.params === 'string' && options.params ? normalizePath(options.params) : ''
    if (paramPath) {
      const sub = form.submitValueAt(paramPath)
      if (rowsPath && (rowsPath.startsWith(paramPath + '.') || rowsPath.startsWith(paramPath + '['))) {
        const rel = rowsPath[paramPath.length] === '.' ? rowsPath.slice(paramPath.length + 1) : rowsPath.slice(paramPath.length)
        deletePath(sub, rel)
      }
      return sub as TParams
    }
    const submitted = form.getSubmitValues() as TValues
    deletePath(submitted, selectedPath)
    if (mode === 'client') {
      deletePath(submitted, pagePath)
      deletePath(submitted, sizePath)
    }
    if (rowsPath) {
      deletePath(submitted, rowsPath)
    }
    if (typeof options.params === 'function') {
      return safeClone((options.params as (values: TValues) => TParams)(submitted))
    }
    return submitted as unknown as TParams
  }
  const page = Number(form.getValue(pagePath as never) ?? 1)
  const pageSize = Number(form.getValue(sizePath as never) ?? sizeDefault)
  pageRef.current = page
  sizeRef.current = pageSize
  const selectedKeys = asKeys(form.getValue(selectedPath as never))
  const tableId = useId()
  const captureQuery = (params: TParams, nextPage: number, nextSize: number) => {
    const sorter = sortRef.current
    const filters = filtersRef.current
    const token = mode === 'client' ? 'filters' : `${nextPage}:${nextSize}`
    return {
      key: ['shikiform-query', tableId, stable(params), token, bump.current, stable(sorter), stable(filters)],
      args: { params, page: nextPage, pageSize: nextSize, sorter, filters },
    }
  }
  const [query, setQuery] = useState(() => captureQuery(readParams(), page, pageSize))
  const submitted = useRef(query.args.params)
  const queryFn = useCallback((ctx: { signal: AbortSignal }) =>
    requestRef.current({ ...query.args, signal: ctx.signal }), [query])
  const runQuery = options.useQuery ?? useBuiltinQuery
  const queried = runQuery({ queryKey: query.key, queryFn, placeholderData: (previous) => previous })

  const previousMode = useRef(mode)
  useEffect(() => {
    if (previousMode.current === mode) return
    previousMode.current = mode
    submitted.current = readParams()
    setQuery(captureQuery(submitted.current, page, pageSize))
  }, [mode])

  const full = queried.data?.data ?? []
  useEffect(() => {
    if (!rowsPath || !queried.data) return
    const pageRows = mode === 'client'
      ? queried.data.data.slice(Math.max(0, pageRef.current - 1) * sizeRef.current, Math.max(0, pageRef.current - 1) * sizeRef.current + sizeRef.current)
      : queried.data.data
    form.batch(() => {
      form.query(rowsPath).$value = safeClone(pageRows)
    })
    // Loaded rows are the baseline: `dirty` means the user changed this page, and `reset()` returns to it.
    form.setInitialValues(setAt(form.initial, rowsPath, safeClone(pageRows)))
  }, [form, rowsPath, queried.data, mode === 'client' ? `${page}:${pageSize}` : ''])
  const data = mode === 'client' ? full.slice(Math.max(0, page - 1) * pageSize, Math.max(0, page - 1) * pageSize + pageSize) : full
  const total = mode === 'client' ? full.length : (queried.data?.total ?? 0)

  const publish = (nextPage: number, nextSize: number, params: TParams, kind: 'filters' | 'page', force = false) => {
    submitted.current = params
    pageRef.current = nextPage
    sizeRef.current = nextSize
    if (mode === 'client' && kind === 'page') return
    if (force) bump.current += 1
    setQuery(captureQuery(params, nextPage, nextSize))
  }

  const applyTable = (nextSort: QuerySort[] | null, nextFilters: QueryFilters | null) => {
    const sortChanged = nextSort !== null && stable(nextSort) !== stable(sortRef.current)
    const filtersChanged = nextFilters !== null && stable(nextFilters) !== stable(filtersRef.current)
    if (!sortChanged && !filtersChanged) return
    if (sortChanged) {
      sortRef.current = nextSort!
      setSortState(nextSort!)
    }
    form.setValue(pagePath as never, 1 as never)
    if (filtersChanged) {
      filtersRef.current = nextFilters!
      setFilterState(nextFilters!)
      // A different filter is a different result set: an old selection could name rows the user no longer sees (#3).
      form.setValue(selectedPath as never, [] as never)
    }
    publish(1, sizeRef.current, submitted.current, 'filters')
  }

  // Latest implementations. The public methods below are created once and call through this ref,
  // so `table.refresh` etc. keep one identity across renders (safe in `useEffect` deps).
  const impl = {
    submit: async () => {
      if (options.validateOnSubmit !== false) {
        try {
          if (typeof options.params === 'string' && options.params) {
            await form.validate(options.params)
          } else if (rowsPath && form.values && typeof form.values === 'object') {
            const skip = new Set([rowsPath, pagePath, sizePath, selectedPath])
            const filterKeys = Object.keys(form.values as object).filter((k) => !skip.has(k))
            if (filterKeys.length) await form.validate(filterKeys as never)
          } else {
            await form.validate()
          }
        } catch {
          return
        }
        if (!mountedRef.current) return
      }
      const currentSize = sizeRef.current
      form.setValue(pagePath as never, 1 as never)
      form.setValue(selectedPath as never, [] as never)
      const params = readParams()
      publish(1, currentSize, params, 'filters', true)
    },
    reset: () => {
      sortRef.current = []
      filtersRef.current = {}
      setSortState([])
      setFilterState({})
      form.reset()
      form.setValue(pagePath as never, 1 as never)
      form.setValue(selectedPath as never, [] as never)
      const nextSize = Number(form.getValue(sizePath as never) ?? sizeDefault)
      publish(1, nextSize, readParams(), 'filters', true)
    },
    refresh: () => {
      publish(pageRef.current, sizeRef.current, submitted.current, 'filters', true)
    },
    onPageChange: (nextPage: number, nextSize?: number) => {
      const size = nextSize ?? sizeRef.current
      form.setValue(pagePath as never, nextPage as never)
      form.setValue(sizePath as never, size as never)
      publish(nextPage, size, submitted.current, 'page')
    },
    setSelectedKeys: (keys: string[]) => {
      form.setValue(selectedPath as never, keys as never)
    },
    setSorter: (next: QuerySort[]) => applyTable(normalizeSort(next), null),
    setFilters: (next: QueryFilters | Record<string, unknown>) => applyTable(null, normalizeFilters(next)),
    onTableChange: (_pagination: unknown, filters?: Record<string, unknown>, sorter?: unknown, extra?: { action?: string }) => {
      if (extra?.action === 'paginate') return
      applyTable(sorter === undefined ? null : normalizeSort(sorter as SortChangeLike | SortChangeLike[]), filters === undefined ? null : normalizeFilters(filters))
    },
  }
  const latest = useRef(impl)
  latest.current = impl
  const [actions] = useState(() => ({
    submit: () => latest.current.submit(),
    reset: () => latest.current.reset(),
    refresh: () => latest.current.refresh(),
    setPage: (nextPage: number, nextSize?: number) => latest.current.onPageChange(nextPage, nextSize),
    setSelectedKeys: (keys: string[]) => latest.current.setSelectedKeys(keys),
    setSorter: (next: QuerySort[]) => latest.current.setSorter(next),
    setFilters: (next: QueryFilters | Record<string, unknown>) => latest.current.setFilters(next),
    onTableChange: (pagination: unknown, filters?: Record<string, unknown>, sorter?: unknown, extra?: { action?: string }) =>
      latest.current.onTableChange(pagination, filters, sorter, extra),
  }))

  const api: QueryTableApi<TValues, TParams, TRow, TExtra> = {
    form,
    rows: rowsPath || undefined,
    data,
    total,
    extra: queried.data?.extra,
    loading: queried.isFetching && queried.data == null,
    fetching: queried.isFetching,
    isPlaceholderData: !!queried.isPlaceholderData,
    page,
    pageSize,
    selectedKeys,
    ...actions,
    onPageChange: actions.setPage,
    sorter: sortState,
    filters: filterState,
    sortOrderOf: (key) => sortState.find((item) => item.field === key)?.order ?? null,
    filteredValueOf: (key) => filterState[key] ?? null,
  }
  return api
}

/** Normalize table sort-change payload(s) into `QuerySort[]`. Columns without an order are dropped. */
export function normalizeSort(sorter: SortChangeLike | SortChangeLike[] | QuerySort[] | null | undefined): QuerySort[] {
  const list = (Array.isArray(sorter) ? sorter : sorter ? [sorter] : []) as Array<SortChangeLike & Partial<QuerySort>>
  const out: QuerySort[] = []
  for (const item of list) {
    if (item.order !== 'ascend' && item.order !== 'descend') continue
    const raw = item.columnKey ?? item.field
    const field = Array.isArray(raw) ? raw.join('.') : raw == null ? '' : String(raw)
    if (field) out.push({ field, order: item.order })
  }
  return out
}

/** antd filters → `QueryFilters`. `null` / empty selections are dropped. */
export function normalizeFilters(filters: Record<string, unknown> | null | undefined): QueryFilters {
  const out: QueryFilters = {}
  for (const [key, value] of Object.entries(filters ?? {})) {
    if (value == null) continue
    const list = (Array.isArray(value) ? value : [value]).filter((item) => item != null) as QueryFilters[string]
    if (list.length) out[key] = list
  }
  return out
}

/** Built-in runner. Keeps the previous `data` while `isFetching` is true. */
export function useBuiltinQuery<TRow, TExtra = unknown>(args: QueryHookArgs<TRow, TExtra>): QueryHookResult<TRow, TExtra> {
  const idle = args.queryKey[0] === 'idle'
  const [state, setState] = useState<QueryHookResult<TRow, TExtra>>(() => ({
    data: undefined,
    isFetching: !idle,
    isPlaceholderData: false,
  }))
  const key = JSON.stringify(args.queryKey)
  const fnRef = useRef(args.queryFn)
  fnRef.current = args.queryFn
  useEffect(() => {
    if (idle) {
      setState((prev) => (prev.isFetching || prev.isPlaceholderData ? { ...prev, isFetching: false, isPlaceholderData: false } : prev))
      return
    }
    const ac = new AbortController()
    let live = true
    setState((prev) => (prev.isFetching && prev.isPlaceholderData === (prev.data != null) ? prev : { data: prev.data, isFetching: true, isPlaceholderData: prev.data != null }))
    fnRef.current({ signal: ac.signal }).then(
      (data) => {
        if (!live) return
        setState({ data, isFetching: false, isPlaceholderData: false })
      },
      () => {
        if (!live) return
        setState((prev) => ({ ...prev, isFetching: false, isPlaceholderData: false }))
      },
    )
    return () => {
      live = false
      ac.abort()
    }
  }, [key, idle])
  return state
}

function deletePath(target: unknown, path: string): void {
  if (!path || !target || typeof target !== 'object') return
  const parts = path.split('.')
  let cur: any = target
  for (let i = 0; i < parts.length - 1; i++) {
    cur = cur?.[parts[i]!]
    if (!cur || typeof cur !== 'object') return
  }
  const last = parts[parts.length - 1]!
  if (Array.isArray(cur)) {
    const idx = Number(last)
    if (Number.isInteger(idx) && idx >= 0 && idx < cur.length) cur.splice(idx, 1)
  } else {
    delete cur[last]
  }
}

function asKeys(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : []
}

function stable(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}
