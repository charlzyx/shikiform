import { useCallback, useEffect, useRef, useState } from '../compat/react-compat'
import type { EnumOption } from '@shikiform/core/internal'

/** Remote search for a suggestion box. `signal` aborts when a newer keyword supersedes this call. */
export type SuggestFetcher = (keyword: string, ctx: { signal: AbortSignal }) => Promise<readonly EnumOption[]> | readonly EnumOption[]

export interface UseSuggestionOptions {
  /** Load options for a keyword. */
  fetch: SuggestFetcher
  /** Wait this long after the last keystroke. Default 300 ms. */
  debounce?: number
  /** Keywords shorter than this clear the options without fetching. Default 1. */
  minLength?: number
}

export interface SuggestionApi {
  keyword: string
  /** Options for the latest finished keyword, plus remembered selections (so a picked value keeps its label). */
  options: EnumOption[]
  loading: boolean
  /** Last fetch error, cleared by the next search. */
  error: unknown
  /** Set the keyword; fetches after `debounce`. Older requests are aborted and their results dropped. */
  search: (keyword: string) => void
  /** Remember options the user picked so their labels survive the next search. */
  remember: (options: readonly EnumOption[]) => void
  /** Label for a value from the current or remembered options. */
  labelOf: (value: unknown) => string | undefined
}

/**
 * Headless remote suggestion (Pro.formily `Suggestion`): debounced, abortable, last-request-wins search.
 * `Suggestion` in `@shikiform/antd` binds it to a field through a searchable Select.
 */
export function useSuggestion(options: UseSuggestionOptions): SuggestionApi {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const [state, setState] = useState<{ keyword: string; options: EnumOption[]; loading: boolean; error: unknown }>({
    keyword: '',
    options: [],
    loading: false,
    error: undefined,
  })
  const [remembered, setRemembered] = useState(() => new Map<string, EnumOption>())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const abort = useRef<AbortController | null>(null)
  const seq = useRef(0)

  useEffect(
    () => () => {
      seq.current++
      if (timer.current) clearTimeout(timer.current)
      abort.current?.abort()
    },
    [],
  )

  const search = useCallback(
    (keyword: string) => {
      const { debounce = 300, minLength = 1 } = optionsRef.current
      const ticket = ++seq.current
      if (timer.current) clearTimeout(timer.current)
      abort.current?.abort()
      abort.current = null
      if (keyword.length < minLength) {
        setState({ keyword, options: [], loading: false, error: undefined })
        return
      }
      setState((prev) => ({ ...prev, keyword, loading: true, error: undefined }))
      timer.current = setTimeout(async () => {
        const controller = new AbortController()
        abort.current = controller
        try {
          const list = await optionsRef.current.fetch(keyword, { signal: controller.signal })
          if (ticket === seq.current) setState({ keyword, options: list.slice(), loading: false, error: undefined })
        } catch (error) {
          if (ticket === seq.current) setState((prev) => ({ ...prev, loading: false, error }))
        }
      }, debounce)
    },
    [],
  )

  const remember = useCallback((picked: readonly EnumOption[]) => {
    setRemembered(previous => {
      const next = new Map(previous)
      for (const option of picked) next.set(keyOf(option.value), option)
      return next
    })
  }, [])

  const merged = [...state.options]
  for (const option of remembered.values()) {
    if (!merged.some((item) => keyOf(item.value) === keyOf(option.value))) merged.push(option)
  }
  const labelOf = (value: unknown) => merged.find((item) => keyOf(item.value) === keyOf(value))?.label

  return { ...state, options: merged, search, remember, labelOf }
}

function keyOf(value: unknown): string {
  if (typeof value === 'string') return `s:${value}`
  if (value === undefined) return 'u:'
  try {
    return `j:${JSON.stringify(value)}`
  } catch {
    return `o:${String(value)}`
  }
}
