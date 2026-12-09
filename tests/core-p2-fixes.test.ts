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
