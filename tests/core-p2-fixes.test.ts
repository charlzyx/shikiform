import { afterEach, describe, expect, it, vi } from 'vitest'
import { createForm, defineEffects, EnumSource, ShikiConflictError, ShikiUsageError } from '@shikiform/core'
import { createEngine } from '@shikiform/core/internal'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('#42-1 rejected async watch and watch.each expire captured draft', () => {
  it.each(['development', 'production'] as const)('async watch expires draft after await in %s', async (mode) => {
    vi.stubEnv('NODE_ENV', mode)
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let asyncTask!: Promise<unknown>

    const form = createForm({
      initialValues: { trigger: false, result: 'before' },
      effects: [
        defineEffects<{ trigger: boolean; result: string }>(({ draft, watch }) => {
          watch(draft.trigger, ((d: any) => {
            asyncTask = (async () => {
              await gate
              d.result.$value = 'mutated-after-await'
            })().catch((err) => err)
            return asyncTask
          }) as any)
        }),
      ],
    })

    expect(() => form.setValue('trigger', true)).toThrow(ShikiUsageError)
    release()
    const caught = await asyncTask
    if (mode === 'development') expect(caught).toBeInstanceOf(ShikiUsageError)
    else expect(caught).toBeUndefined()
    expect(form.getValue('result')).toBe('before')
  })

  it.each(['development', 'production'] as const)('async watch.each expires row and root drafts after await in %s', async (mode) => {
    vi.stubEnv('NODE_ENV', mode)
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let asyncTask!: Promise<unknown>

    const form = createForm({
      initialValues: { rows: [{ a: 1, b: 'before' }], note: 'init' },
      effects: [
        defineEffects<{ rows: { a: number; b: string }[]; note: string }>(({ draft, watch }) => {
          watch.each(draft.rows, ((row: any, { d }: any) => {
            const val = row.a.$value
            if (val === 1) return
            asyncTask = (async () => {
              await gate
              row.b.$value = 'mutated-row'
              d.note.$value = 'mutated-root'
            })().catch((err) => err)
            return asyncTask
          }) as any)
        }),
      ],
    })

    expect(() => form.setValue('rows.0.a', 2)).toThrow(ShikiUsageError)
    release()
    const caught = await asyncTask
    if (mode === 'development') expect(caught).toBeInstanceOf(ShikiUsageError)
    else expect(caught).toBeUndefined()
    expect(form.getValue('rows.0.b')).toBe('before')
    expect(form.getValue('note')).toBe('init')
  })
})

describe('#42-2 $omit marks :dirty and re-activating field with externalErrors bumps meta', () => {
  it('toggling $omit wakes root, ancestor, and descendant $dirty readers', () => {
    const rootDirty: boolean[] = []
    const groupDirty: boolean[] = []
    const childDirty: boolean[] = []
    const engine = createEngine({
      initialValues: { group: { a: 'init' } },
      effects: [
        defineEffects<{ group: { a: string } }>(({ reaction }) => {
          reaction((d) => { rootDirty.push(d.$dirty) })
          reaction((d) => { groupDirty.push(d.group.$dirty) })
          reaction((d) => { childDirty.push(d.group.a.$dirty) })
        }),
      ],
    })
    const rootDep = vi.fn()
    const childDep = vi.fn()
    engine.subscribeDep(':dirty', rootDep)
    engine.subscribeDep('group.a:dirty', childDep)

    engine.setValue('group.a', 'changed')
    expect(rootDirty.at(-1)).toBe(true)
    expect(groupDirty.at(-1)).toBe(true)
    expect(childDirty.at(-1)).toBe(true)
    rootDep.mockClear()
    childDep.mockClear()

    // Omitting leaf flips root & parent dirty to false
    engine.batch((d) => { d.group.a.$omit = true })
    expect(engine.dirty).toBe(false)
    expect(rootDirty.at(-1)).toBe(false)
    expect(groupDirty.at(-1)).toBe(false)
    expect(rootDep).toHaveBeenCalled()

    // Restoring leaf omit flips root & parent dirty back to true
    engine.batch((d) => { d.group.a.$omit = false })
    expect(engine.dirty).toBe(true)
    expect(rootDirty.at(-1)).toBe(true)
    expect(groupDirty.at(-1)).toBe(true)

    // Omitting ancestor flips descendant $dirty to false
    engine.batch((d) => { d.group.$omit = true })
    expect(childDirty.at(-1)).toBe(false)
    expect(childDep).toHaveBeenCalled()

    // Root $omit toggles root and descendant $dirty
    engine.batch((d) => { d.group.$omit = false })
    expect(childDirty.at(-1)).toBe(true)
    engine.batch((d) => { d.$omit = true })
    expect(rootDirty.at(-1)).toBe(false)
    expect(childDirty.at(-1)).toBe(false)
  })

  it('restoring $visible on a field with externalErrors set while hidden notifies meta, $canSubmit, and $errors', () => {
    const canSubmitSeen: boolean[] = []
    const rootErrorsSeen: string[][] = []
    const engine = createEngine({
      initialValues: { group: { email: '' } },
      fields: { 'group.email': { visible: false } },
      effects: [
        defineEffects<{ group: { email: string } }>(({ reaction }) => {
          reaction((d) => { canSubmitSeen.push(d.$canSubmit) })
          reaction((d) => { rootErrorsSeen.push(d.$errors) })
        }),
      ],
    })
    const metaListener = vi.fn()
    engine.subscribeMeta(metaListener)

    engine.setErrors({ 'group.email': 'Server error' })
    expect(engine.canSubmit).toBe(true)
    expect(engine.errors).toEqual([])
    metaListener.mockClear()

    // Restore visibility: external error becomes active
    engine.batch((d) => { d.group.email.$visible = true })
    expect(engine.canSubmit).toBe(false)
    expect(engine.errors).toEqual([{ path: 'group.email', messages: ['Server error'] }])
    expect(metaListener).toHaveBeenCalled()
    expect(canSubmitSeen.at(-1)).toBe(false)
    expect(rootErrorsSeen.at(-1)).toEqual(['Server error'])
  })
})

describe('#42-3 cached EnumSource.with(params) applies synchronously without debounce/loading', () => {
  it('switches immediately to cached options, clears invalid value under enumPolicy: clear, and does not flash loading', async () => {
    vi.useFakeTimers()
    try {
      const loader = vi.fn(async (p: string) => [{ label: p, value: p }])
      const source = EnumSource.from(loader, { debounce: 100 })
      const engine = createEngine({
        initialValues: { p: 'A', city: 'A' as string | undefined },
        enumPolicy: 'clear',
        effects: [
          defineEffects<{ p: string; city: string | undefined }>(({ reaction }) => {
            reaction((d) => { d.city.$enum = source.with(d.p.$value) })
          }),
        ],
      })

      await vi.advanceTimersByTimeAsync(100)
      expect(engine.binding('city').options).toEqual([{ label: 'A', value: 'A' }])
      expect(loader).toHaveBeenCalledTimes(1)

      engine.setValue('p', 'B')
      await vi.advanceTimersByTimeAsync(100)
      expect(engine.binding('city').options).toEqual([{ label: 'B', value: 'B' }])
      expect(loader).toHaveBeenCalledTimes(2)
      engine.setValue('city', 'B')

      // Switch back to cached 'A': options and enumPolicy: 'clear' must apply synchronously
      engine.setValue('p', 'A')
      expect(engine.binding('city').loading).toBe(false)
      expect(engine.binding('city').options).toEqual([{ label: 'A', value: 'A' }])
      expect(engine.getValue('city')).toBeUndefined()
      await expect(engine.submit()).resolves.toEqual({ p: 'A', city: undefined })
      await vi.advanceTimersByTimeAsync(200)
      expect(loader).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('#42-4 conflicting reaction checks ownership before applying writes', () => {
  it('throws ShikiConflictError without mutating store values or applying earlier writes in the conflicting batch', () => {
    vi.stubEnv('NODE_ENV', 'development')
    const form = createForm({
      initialValues: { trigger: false, x: 'init', other: 'orig' },
      effects: [
        defineEffects<{ trigger: boolean; x: string; other: string }>(({ reaction }) => {
          reaction((d) => {
            d.x.$value = 'from-r1'
          })
          reaction((d) => {
            if (!d.trigger.$value) return
            d.other.$value = 'from-r2-other'
            d.x.$value = 'from-r2-conflict'
          })
        }),
      ],
    })
    expect(form.getValue('x')).toBe('from-r1')
    expect(form.getValue('other')).toBe('orig')
    expect(() => form.setValue('trigger', true)).toThrow(ShikiConflictError)
    expect(form.getValue('x')).toBe('from-r1')
    expect(form.getValue('other')).toBe('orig')
  })
})

describe('#22-5 guardReactionAction safely ignores synchronous form.reset / form.submit inside reaction in production', () => {
  it('ignores form.reset() inside reaction in prod without escaping write buffer or cycling', () => {
    vi.stubEnv('NODE_ENV', 'production')
    let form!: ReturnType<typeof createForm<{ trigger: boolean; name: string }>>
    form = createForm({
      initialValues: { trigger: false, name: 'init' },
      effects: [defineEffects<{ trigger: boolean; name: string }>(({ reaction }) => {
        reaction((d) => {
          if (d.trigger.$value) {
            d.name.$value = 'derived'
            form.reset()
          }
        })
      })],
    })
    form.setValue('trigger', true)
    expect(form.getValue('trigger')).toBe(true)
    expect(form.getValue('name')).toBe('derived')

    // Matching-state reset does not loop into ShikiCycleError
    let cyclicForm!: ReturnType<typeof createForm<{ a: number }>>
    cyclicForm = createForm({
      initialValues: { a: 0 },
      effects: [defineEffects<{ a: number }>(({ reaction }) => {
        reaction((d) => {
          if (d.a.$value === 1) cyclicForm.reset({ a: 1 })
        })
      })],
    })
    expect(() => cyclicForm.setValue('a', 1)).not.toThrow()
    expect(cyclicForm.getValue('a')).toBe(1)
  })

  it('ignores form.submit() inside reaction in prod without incrementing submitCount or calling onValid', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const onValid = vi.fn()
    let pending: Promise<unknown> | undefined
    let form!: ReturnType<typeof createForm<{ trigger: boolean }>>
    form = createForm({
      initialValues: { trigger: false },
      effects: [defineEffects<{ trigger: boolean }>(({ reaction }) => {
        reaction((d) => {
          if (d.trigger.$value) pending = form.submit(onValid)
        })
      })],
    })
    form.setValue('trigger', true)
    expect(await pending).toBeUndefined()
    expect(form.submitCount).toBe(0)
    expect(form.submitting).toBe(false)
    expect(onValid).not.toHaveBeenCalled()
  })
})

describe('#17 $ui(name) invalid keys and empty/non-string names safely ignored in production', () => {
  it('ignores invalid keys ($value, $component, xtitle, xcomponentProps) and empty/non-string names in prod', () => {
    vi.stubEnv('NODE_ENV', 'production')
    const EvilComp = () => null
    const engine = createEngine({
      initialValues: { amount: 10 },
      fields: { amount: { title: 'Original' } },
    })
    let uiRenders = 0
    let ghostRenders = 0
    engine.subscribePath('amount#echo', () => { uiRenders += 1 }, 'ui')
    engine.subscribePath('amount#', () => { ghostRenders += 1 }, 'ui')

    let readBack: Record<string, unknown> = {}
    engine.batch((d) => {
      const echo = d.amount.$ui('echo') as any
      echo.$value = 'corrupted'
      echo.$component = EvilComp
      echo.$decorator = EvilComp
      echo.xtitle = 'HIJACKED'
      echo.xcomponentProps = { disabled: true }
      readBack = {
        value: echo.$value,
        component: echo.$component,
        decorator: echo.$decorator,
        xtitle: echo.xtitle,
        xcomponentProps: echo.xcomponentProps,
      }
      const empty = d.amount.$ui('') as any
      empty.$visible = false
      empty.$title = 'ghost'
      readBack.emptyVisible = empty.$visible
      const bad = (d.amount.$ui as any)(null)
      bad.$visible = false
      readBack.badVisible = bad.$visible
    })

    expect(uiRenders).toBe(0)
    expect(ghostRenders).toBe(0)
    expect(readBack).toEqual({
      value: undefined,
      component: undefined,
      decorator: undefined,
      xtitle: undefined,
      xcomponentProps: undefined,
      emptyVisible: undefined,
      badVisible: undefined,
    })

    const view = engine.uiBinding('amount', 'echo', undefined, 'field')
    expect(view.component).toBeUndefined()
    expect(view.decorator).toBeUndefined()
    expect(view.title).toBe('Original')
    expect(view.componentProps).toEqual({})

    // Valid UI node keys still work normally in production.
    engine.batch((d) => {
      d.amount.$ui('echo').$title = 'Updated'
      d.amount.$ui('echo').$componentProps.placeholder = 'ok'
    })
    expect(uiRenders).toBeGreaterThan(0)
    const updated = engine.uiBinding('amount', 'echo', undefined, 'field')
    expect(updated.title).toBe('Updated')
    expect(updated.componentProps).toEqual({ placeholder: 'ok' })
  })

  it('throws ShikiUsageError on invalid $ui keys and empty names in development', () => {
    vi.stubEnv('NODE_ENV', 'development')
    const form = createForm({ initialValues: { amount: 10 } })
    expect(() => form.batch((d) => { (d.amount.$ui('echo') as any).$value = 'x' })).toThrow(ShikiUsageError)
    expect(() => form.batch((d) => { (d.amount.$ui('echo') as any).$component = () => null })).toThrow(ShikiUsageError)
    expect(() => form.batch((d) => { (d.amount.$ui('echo') as any).xtitle = 'x' })).toThrow(ShikiUsageError)
    expect(() => form.batch((d) => { d.amount.$ui('') })).toThrow(ShikiUsageError)
  })
})
