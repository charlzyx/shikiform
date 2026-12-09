import { afterEach, describe, expect, it, vi } from 'vitest'
import { createForm, defineEffects, ShikiUsageError } from '@shikiform/core'
import { createEngine } from '@shikiform/core/internal'
import { deepMerge } from '../packages/core/src/engine/field-ui'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('#16-5 cyclic reference cycle detection', () => {
  it('patchValues throws ShikiUsageError on cyclic plain objects in dev and stops safely in prod', () => {
    const cyc: Record<string, unknown> = { a: 1 }
    cyc.self = cyc

    vi.stubEnv('NODE_ENV', 'development')
    const devForm = createForm<Record<string, unknown>>({ initialValues: {} })
    expect(() => devForm.patchValues({ node: cyc })).toThrow(ShikiUsageError)

    vi.stubEnv('NODE_ENV', 'production')
    const prodForm = createForm<Record<string, unknown>>({ initialValues: {} })
    expect(() => prodForm.patchValues({ node: cyc })).not.toThrow()
    expect(prodForm.getValue('node.a')).toBe(1)

    // Non-cyclic shared object (DAG) still works in development.
    vi.stubEnv('NODE_ENV', 'development')
    const shared = { x: 42 }
    const dagForm = createForm<Record<string, unknown>>({ initialValues: {} })
    expect(() => dagForm.patchValues({ left: shared, right: shared })).not.toThrow()
    expect(dagForm.getValue('left.x')).toBe(42)
    expect(dagForm.getValue('right.x')).toBe(42)
  })

  it('deepMerge and deepSame throw ShikiUsageError on cyclic UI props in dev and stop safely in prod', () => {
    const a: Record<string, unknown> = { x: 1 }
    a.self = a
    const b: Record<string, unknown> = { x: 1 }
    b.self = b

    vi.stubEnv('NODE_ENV', 'development')
    expect(() => deepMerge(a, b)).toThrow(ShikiUsageError)
    expect(() => deepMerge({ self: { y: 2 } }, a)).toThrow(ShikiUsageError)

    const devEngine = createEngine<Record<string, unknown>>({
      initialValues: { f: '' },
      fields: { f: { componentProps: { style: a } } },
    })
    expect(() => devEngine.binding('f', { componentProps: { style: { self: { y: 2 } } } })).toThrow(ShikiUsageError)

    expect(() =>
      createForm<Record<string, unknown>>({
        initialValues: { f: '' },
        fields: { f: { componentProps: a } },
        effects: [
          defineEffects<Record<string, unknown>>(({ reaction }) => {
            reaction((d) => {
              d.f.$componentProps = b
            })
          }),
        ],
      }),
    ).toThrow(ShikiUsageError)

    vi.stubEnv('NODE_ENV', 'production')
    expect(() => deepMerge(a, b)).not.toThrow()
    expect(() => deepMerge({ self: { y: 2 } }, a)).not.toThrow()
    const prodEngine = createEngine<Record<string, unknown>>({
      initialValues: { f: '' },
      fields: { f: { componentProps: { style: a } } },
    })
    expect(() => prodEngine.binding('f', { componentProps: { style: { self: { y: 2 } } } })).not.toThrow()
    expect(() =>
      createForm<Record<string, unknown>>({
        initialValues: { f: '' },
        fields: { f: { componentProps: a } },
        effects: [
          defineEffects<Record<string, unknown>>(({ reaction }) => {
            reaction((d) => {
              d.f.$componentProps = b
            })
          }),
        ],
      }),
    ).not.toThrow()

    // Non-cyclic shared object (DAG) still merges cleanly in development.
    vi.stubEnv('NODE_ENV', 'development')
    const shared = { color: 'red' }
    expect(deepMerge({ left: shared, right: shared }, { left: { size: 1 }, right: { size: 2 } })).toEqual({
      left: { color: 'red', size: 1 },
      right: { color: 'red', size: 2 },
    })
  })

  it('reaction.each and watch.each throw ShikiUsageError on cyclic rows/arrays in dev and stop safely in prod', () => {
    const row: Record<string, unknown> = { name: 'r0' }
    row.children = [row]

    const directArr: unknown[] = []
    directArr.push({ name: 'r0', children: directArr })

    vi.stubEnv('NODE_ENV', 'development')
    for (const rows of [[row], directArr]) {
      expect(() =>
        createForm<Record<string, unknown>>({
          initialValues: { rows },
          effects: [
            defineEffects<Record<string, unknown>>(({ reaction, draft }) => {
              reaction.each(draft.rows as any, (r: any) => {
                void r.name.$value
              })
            }),
          ],
        }),
      ).toThrow(ShikiUsageError)
    }

    vi.stubEnv('NODE_ENV', 'production')
    for (const rows of [[row], directArr]) {
      const seen: unknown[] = []
      expect(() =>
        createForm<Record<string, unknown>>({
          initialValues: { rows },
          effects: [
            defineEffects<Record<string, unknown>>(({ reaction, draft }) => {
              reaction.each(draft.rows as any, (r: any) => {
                seen.push(r.name.$value)
              })
            }),
          ],
        }),
      ).not.toThrow()
      expect(seen).toContain('r0')
    }

    // Sibling DAG (same object referenced twice without ancestry cycle) still works in development.
    vi.stubEnv('NODE_ENV', 'development')
    const sharedChild = { name: 'leaf' }
    const visited: string[] = []
    expect(() =>
      createForm<Record<string, unknown>>({
        initialValues: { rows: [{ name: 'a', children: [sharedChild] }, { name: 'b', children: [sharedChild] }] },
        effects: [
          defineEffects<Record<string, unknown>>(({ reaction, draft }) => {
            reaction.each(draft.rows as any, (r: any, ctx: any) => {
              visited.push(`${ctx.path}:${r.name.$value}`)
            })
          }),
        ],
      }),
    ).not.toThrow()
    expect(visited).toEqual(['rows.0:a', 'rows.0.children.0:leaf', 'rows.1:b', 'rows.1.children.0:leaf'])
  })

  it('reset() during active validation throws ShikiUsageError on cyclic values in dev and stops safely in prod', async () => {
    const run = async (mode: 'development' | 'production') => {
      vi.stubEnv('NODE_ENV', mode)
      const cyc: Record<string, unknown> = { name: 'a' }
      cyc.self = cyc
      let resolveValidator!: () => void
      const form = createForm<Record<string, unknown>>({
        initialValues: { node: cyc },
        fields: {
          'node.name': {
            rules: {
              validator: () => new Promise<undefined>((r) => { resolveValidator = () => r(undefined) }),
            },
          },
        },
      })
      const p = form.validate()
      let err: unknown
      try {
        form.reset()
      } catch (e) {
        err = e
      }
      resolveValidator?.()
      await p.catch(() => {})
      return err
    }

    expect(await run('development')).toBeInstanceOf(ShikiUsageError)
    expect(await run('production')).toBeUndefined()
  })
})
