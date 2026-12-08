// @vitest-environment happy-dom
import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import * as core from '@shikiform/core'
import * as reactPkg from '@shikiform/react'
import {
  Form,
  comboMatch,
  comboOptions,
  moveNode,
  pathOf,
  posOf,
  snapshot,
  toRaw,
  type ComboOption,
  type DragProps,
} from '@shikiform/react'

describe('dual @shikiform/core instance resilience & react re-exports (#11)', () => {
  it('re-exports core utilities and doc-referenced types from @shikiform/react', () => {
    expect(snapshot).toBe(core.snapshot)
    expect(toRaw).toBe(core.toRaw)
    expect(pathOf).toBe(core.pathOf)
    expect(posOf).toBe(core.posOf)
    expect(moveNode).toBe(core.moveNode)
    expect(comboMatch).toBe(core.comboMatch)
    expect(comboOptions).toBe(core.comboOptions)

    const opt: ComboOption<string> = { label: 'Red', value: 'red' }
    const drag: DragProps = {
      draggable: true,
      onDragStart: () => {},
      onDragOver: () => {},
      onDrop: () => {},
    }
    expect(opt.value).toBe('red')
    expect(drag.draggable).toBe(true)
    expect('snapshot' in reactPkg && 'toRaw' in reactPkg).toBe(true)
  })

  it('peels readonly views, clones via snapshot, and accepts EnumSource across two distinct core instances', async () => {
    vi.resetModules()
    const coreA = await import('@shikiform/core')
    vi.resetModules()
    const coreB = await import('@shikiform/core')

    expect(coreA.createForm).not.toBe(coreB.createForm)
    expect(coreA.EnumSource).not.toBe(coreB.EnumSource)

    // 1) readonly view created by coreA is peeled & snapshotted by coreB (even before coreB creates any views)
    const formA = coreA.createForm({
      initialValues: {
        user: { name: 'Ada', tags: ['a'] },
        bag: new Map([['k', { n: 1 }]]),
      },
    })
    const viewA = formA.getValue('user')
    const rawFromB = coreB.toRaw(viewA)
    expect(rawFromB).not.toBe(viewA)
    expect(rawFromB).toBe(coreA.toRaw(viewA))
    expect(coreB.snapshot(viewA)).toEqual({ name: 'Ada', tags: ['a'] })
    expect(coreB.snapshot({ wrapped: viewA })).toEqual({ wrapped: { name: 'Ada', tags: ['a'] } })
    expect(coreB.toRaw(formA.getValue('bag'))).toBe(coreA.toRaw(formA.getValue('bag')))
    expect(structuredClone(coreB.snapshot(formA.values))).toEqual({
      user: { name: 'Ada', tags: ['a'] },
      bag: new Map([['k', { n: 1 }]]),
    })

    // 2) EnumSource created by coreA works in coreB (both bare zero-arg and .with(params))
    const staticSourceA = coreA.EnumSource.from<void>([{ label: 'Shanghai', value: 'sh' }])
    const asyncSourceA = coreA.EnumSource.from(async (prefix: string) => [{ label: `${prefix}-1`, value: 'v1' }])

    const formB = coreB.createForm({
      initialValues: { city: '', dynamic: '' },
      fields: {
        city: { enum: staticSourceA },
      },
      effects: [
        coreB.defineEffects<{ city: string; dynamic: string }>(({ reaction }) => {
          reaction((d) => {
            d.dynamic.$enum = asyncSourceA.with('p')
          })
        }),
      ],
    })

    await vi.waitFor(() => {
      formB.batch((d) => {
        expect(d.city.$enum).toEqual([{ label: 'Shanghai', value: 'sh' }])
        expect(d.dynamic.$enum).toEqual([{ label: 'p-1', value: 'v1' }])
      })
    })

    // Direct bare zero-arg EnumSource assignment in reaction/batch also succeeds without ShikiUsageError
    expect(() => {
      formB.batch((d) => {
        d.dynamic.$enum = staticSourceA
      })
    }).not.toThrow()
  })

  it('<Form> swallows cross-instance SubmitSupersededError (code === "superseded") without calling onSubmitError', async () => {
    vi.resetModules()
    const coreA = await import('@shikiform/core')
    expect(coreA.SubmitSupersededError).not.toBe(core.SubmitSupersededError)

    let resolveFirst!: (msg?: string) => void
    let call = 0
    const formA = coreA.createForm({
      initialValues: { name: 'Ada' },
      fields: {
        name: {
          rules: {
            validator: () => {
              call += 1
              if (call === 1) {
                return new Promise<string | undefined>((resolve) => {
                  resolveFirst = resolve
                })
              }
              return undefined
            },
          },
        },
      },
    })

    const onSubmit = vi.fn()
    const onSubmitError = vi.fn()
    const { container } = render(
      <Form form={formA as any} onSubmit={onSubmit} onSubmitError={onSubmitError}>
        <button type="submit">Go</button>
      </Form>,
    )
    const formEl = container.querySelector('form')!

    // First submit starts async validation; second supersedes it with coreA's SubmitSupersededError
    fireEvent.submit(formEl)
    await vi.waitFor(() => expect(resolveFirst).toBeTypeOf('function'))
    fireEvent.submit(formEl)
    resolveFirst(undefined)

    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1)
    })
    expect(onSubmitError).not.toHaveBeenCalled()
  })
})
