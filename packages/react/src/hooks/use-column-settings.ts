import { useCallback, useEffect, useMemo, useRef, useState } from '../compat/react-compat'

/** What {@link useColumnSettings} needs to know about a column. */
export interface ColumnSettingInput {
  key: string
  title?: unknown
  width?: number
  /** Start hidden. */
  hidden?: boolean
}

/** One column's user setting. */
export interface ColumnSetting {
  key: string
  title?: unknown
  show: boolean
  width?: number
}

/** Table density, cycled by the settings toolbar. */
export type TableDensity = 'comfortable' | 'standard' | 'compact'

/** `toggle` / `move` / `moveKey` / `setWidth` / `setDensity` / `reset` keep one identity; `dragProps(key)` is a render getter. */
export interface ColumnSettingsApi {
  /** Every column with its setting, in the user's order. */
  items: ColumnSetting[]
  /** Keys to render, in order. */
  visibleKeys: string[]
  toggle: (key: string) => void
  /** Move a column to its final index among all columns. */
  move: (from: number, to: number) => void
  setWidth: (key: string, width: number) => void
  density: TableDensity
  setDensity: (density: TableDensity) => void
  /** Restore order, visibility, widths, and density. */
  reset: () => void
  /** Move the column `from` to where the column `to` is (drag-and-drop by key). */
  moveKey: (from: string, to: string) => void
  /**
   * HTML5 drag-and-drop props for one settings row: spread them on the row element. Dropping a row on another moves
   * it there. Keep `move` buttons beside them for keyboard users.
   */
  dragProps: (key: string) => ColumnDragProps
  /** Key being dragged and key under it, for styling. */
  drag: { from: string | null; over: string | null }
}

/** Minimal drag event shape, so the hook does not depend on DOM or React event types. */
export interface ColumnDragEvent {
  preventDefault: () => void
  dataTransfer?: { setData?: (format: string, data: string) => void; effectAllowed?: string; dropEffect?: string } | null
}

/** What {@link ColumnSettingsApi.dragProps} returns. */
export interface ColumnDragProps {
  draggable: true
  'data-dragging'?: 'true'
  'data-drag-over'?: 'true'
  onDragStart: (event: ColumnDragEvent) => void
  onDragOver: (event: ColumnDragEvent) => void
  onDragLeave: () => void
  onDrop: (event: ColumnDragEvent) => void
  onDragEnd: () => void
}

/**
 * Headless column settings (show / hide, reorder, HTML5 drag-and-drop, resize, density) for custom tables and `ArrayTable`.
 * Inside `ArrayTable`, read `ArrayTable.useTable().settings`.
 * Columns added later are appended; removed columns drop out.
 */
export function useColumnSettings(columns: readonly ColumnSettingInput[]): ColumnSettingsApi {
  const columnsRef = useRef(columns)
  columnsRef.current = columns
  const [state, setState] = useState(() => ({
    order: columns.map((column) => column.key),
    hidden: hiddenOf(columns),
    seen: columns.map((column) => column.key),
    widths: {} as Record<string, number>,
    density: 'standard' as TableDensity,
  }))
  const known = columns.map((column) => column.key)
  const knownRef = useRef(known)
  knownRef.current = known
  const order = mergeOrder(state.order, known)
  const effectiveHidden = mergeHidden(state.hidden, state.seen, columns)
  const unseenSig = columns
    .filter((col) => !state.seen.includes(col.key))
    .map((col) => `${col.key.length}:${col.key}:${col.hidden ? 1 : 0}`)
    .join('')
  useEffect(() => {
    if (!unseenSig) return
    setState((prev) => {
      const current = columnsRef.current
      const nextSeen = mergeSeen(prev.seen, current)
      if (nextSeen.length === prev.seen.length) return prev
      const nextHidden = mergeHidden(prev.hidden, prev.seen, current)
      return { ...prev, seen: nextSeen, hidden: nextHidden }
    })
  }, [unseenSig])
  const byKey = new Map(columns.map((column) => [column.key, column]))
  const items: ColumnSetting[] = order.map((key) => ({
    key,
    title: byKey.get(key)?.title,
    show: !effectiveHidden.includes(key),
    width: state.widths[key] ?? byKey.get(key)?.width,
  }))
  const toggle = useCallback(
    (key: string) =>
      setState((prev) => {
        const current = columnsRef.current
        const baseHidden = mergeHidden(prev.hidden, prev.seen, current)
        const nextSeen = mergeSeen(prev.seen, current)
        const nextHidden = baseHidden.includes(key)
          ? baseHidden.filter((item) => item !== key)
          : [...baseHidden, key]
        return { ...prev, seen: nextSeen, hidden: nextHidden }
      }),
    [],
  )
  const move = useCallback(
    (from: number, to: number) =>
      setState((prev) => {
        const next = mergeOrder(prev.order, knownRef.current)
        if (from < 0 || from >= next.length) return prev
        const [item] = next.splice(from, 1)
        if (item === undefined) return prev
        next.splice(Math.min(Math.max(to, 0), next.length), 0, item)
        return { ...prev, order: next }
      }),
    [],
  )
  const setWidth = useCallback((key: string, width: number) => setState((prev) => ({ ...prev, widths: { ...prev.widths, [key]: Math.max(40, Math.round(width)) } })), [])
  const setDensity = useCallback((density: TableDensity) => setState((prev) => ({ ...prev, density })), [])
  const [drag, setDrag] = useState<{ from: string | null; over: string | null }>({ from: null, over: null })
  const dragFrom = useRef<string | null>(null)
  const moveKey = useCallback(
    (from: string, to: string) =>
      setState((prev) => {
        const next = mergeOrder(prev.order, knownRef.current)
        const fromIndex = next.indexOf(from)
        const toIndex = next.indexOf(to)
        if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return prev
        const [item] = next.splice(fromIndex, 1)
        next.splice(toIndex, 0, item!)
        return { ...prev, order: next }
      }),
    [],
  )
  const dragProps = (key: string): ColumnDragProps => ({
    draggable: true,
    ...(drag.from === key ? { 'data-dragging': 'true' as const } : {}),
    ...(drag.over === key && drag.from !== key ? { 'data-drag-over': 'true' as const } : {}),
    onDragStart: (event) => {
      dragFrom.current = key
      // Firefox only starts a drag that carries data.
      event.dataTransfer?.setData?.('text/plain', key)
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
      setDrag({ from: key, over: null })
    },
    onDragOver: (event) => {
      if (dragFrom.current === null) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      setDrag((prev) => (prev.over === key ? prev : { from: dragFrom.current, over: key }))
    },
    onDragLeave: () => setDrag((prev) => (prev.over === key ? { ...prev, over: null } : prev)),
    onDrop: (event) => {
      const from = dragFrom.current
      if (from === null) return
      event.preventDefault()
      dragFrom.current = null
      setDrag({ from: null, over: null })
      moveKey(from, key)
    },
    onDragEnd: () => {
      dragFrom.current = null
      setDrag({ from: null, over: null })
    },
  })
  const reset = useCallback(() => {
    const current = columnsRef.current
    setState({
      order: current.map((column) => column.key),
      hidden: hiddenOf(current),
      seen: current.map((column) => column.key),
      widths: {},
      density: 'standard',
    })
  }, [])
  const visibleKeys = useMemo(
    () => items.filter((item) => item.show).map((item) => item.key),
    [JSON.stringify(items.map(({ key, show }) => [key, show]))],
  )
  return { items, visibleKeys, toggle, move, moveKey, setWidth, density: state.density, setDensity, reset, dragProps, drag }
}

function mergeOrder(order: readonly string[], known: readonly string[]): string[] {
  return [...order.filter((key) => known.includes(key)), ...known.filter((key) => !order.includes(key))]
}

function hiddenOf(columns: readonly ColumnSettingInput[]): string[] {
  return columns.filter((column) => column.hidden).map((column) => column.key)
}

function mergeHidden(
  hidden: readonly string[],
  seen: readonly string[],
  columns: readonly ColumnSettingInput[],
): string[] {
  const addedHidden = columns
    .filter((column) => column.hidden && !seen.includes(column.key) && !hidden.includes(column.key))
    .map((column) => column.key)
  return addedHidden.length ? [...hidden, ...addedHidden] : [...hidden]
}

function mergeSeen(seen: readonly string[], columns: readonly ColumnSettingInput[]): string[] {
  const added = columns.map((column) => column.key).filter((key) => !seen.includes(key))
  return added.length ? [...seen, ...added] : [...seen]
}
