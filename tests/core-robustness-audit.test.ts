import { describe, expect, it, vi } from 'vitest'
import { createForm, defineEffects, moveNode } from '@shikiform/core'
import { createEngine } from '../packages/core/src/engine/create'
import { fieldErrorsOf } from './field-errors'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('core robustness audit regressions', () => {
  it('updates store.parents when array rows or tree nodes move so parent flags, replacement checks, and dirty work', async () => {
    // 1. Array row move into an index that previously had no child models
    const arrForm = createEngine<{ rows: { id: string; name: string; secret?: string }[] }>({
      initialValues: {
        rows: [
          { id: 'r1', name: '', secret: 'a' },
          { id: 'r2', name: 'ok', secret: 'b' },
        ],
      },
      fields: {
        'rows.0.name': { required: true },
        'rows.0.secret': { omit: true },
      },
    })
    arrForm.registerArray('rows', 'id')
    // Populate error on rows.0.name while rows.1 has no child models yet
    arrForm.registerField('rows.*.name', { required: true })
    await fieldErrorsOf(arrForm.validate('rows.0.name'))
    expect(arrForm.errors.map((e) => e.path)).toEqual(['rows.0.name'])

    // Move r1 from index 0 to index 1; its model moves to rows.1.name
    arrForm.moveArray('rows', 0, 1)
    expect(arrForm.errors.map((e) => e.path)).toEqual(['rows.1.name'])

    // Disabling rows.1 must notify rows.1.name AND clear its error
    const childNotified = vi.fn()
    const stop = arrForm.subscribePath('rows.1.name', childNotified)
    arrForm.batch((d) => { d.rows[1].$disabled = true })
    stop()
    expect(childNotified).toHaveBeenCalled()
    expect(arrForm.errors).toEqual([])
    expect(arrForm.canSubmit).toBe(true)

    // 2. Tree node move into a parent branch that previously had no child models
    type Node = { id: string; name: string; secret?: string; children: Node[] }
    const pending = deferred<string | undefined>()
    let signalAborted = false
    const treeForm = createEngine<{ menus: Node[] }>({
      initialValues: {
        menus: [
          { id: 'p1', name: 'P1', children: [{ id: 'c1', name: '', secret: 'x', children: [] }] },
          { id: 'p2', name: 'P2', children: [] },
        ],
      },
      trees: { menus: { childrenKey: 'children', rowKey: 'id' } },
      fields: {
        'menus.*.children.*.name': {
          rules: {
            validator: (_v, ctx) => {
              ctx.signal?.addEventListener('abort', () => { signalAborted = true })
              return pending.promise
            },
          },
        },
      },
    })
    // Ensure c1 has an omitted child and an in-flight async validator
    treeForm.batch((d) => { d.menus[0].children[0].secret.$omit = true })
    const validating = treeForm.validate('menus.0.children.0.name')
    expect(treeForm.validating).toBe(true)

    // Move c1 from [0, 0] into p2 at [1, 0] (p2 previously had no child models in store.parents)
    expect(treeForm.moveTree('menus', [0, 0], [1, 0]).ok).toBe(true)

    // Disabling p2 must abort c1's in-flight validation and notify moved child
    const movedNotified = vi.fn()
    const stopMoved = treeForm.subscribePath('menus.1.children.0.name', movedNotified)
    treeForm.batch((d) => { d.menus[1].$disabled = true })
    stopMoved()
    expect(signalAborted).toBe(true)
    expect(movedNotified).toHaveBeenCalled()
    pending.resolve(undefined)
    await validating

    // Changing only the omitted secret under moved node must keep menus.1 not dirty (ignoring initial diff)
    treeForm.setInitialValues(treeForm.values)
    expect(treeForm.binding('menus.1').dirty).toBe(false)
    treeForm.setValue('menus.1.children.0.secret', 'changed-secret')
    expect(treeForm.binding('menus.1').dirty).toBe(false)
  })

  it('bumps path version when uiEffect changes affect JSX merging without spuriously waking reactions', () => {
    let reactionRuns = 0
    const form = createEngine({
      initialValues: { mode: 'a', city: '' },
      fields: { city: { title: 'Declared' } },
      effects: [
        defineEffects<{ mode: string; city: string }>(({ reaction }) => {
          reaction((d) => {
            void d.city.$componentProps
            void d.city.$title
            reactionRuns += 1
          })
        }),
      ],
    })
    const initialRuns = reactionRuns
    const notified = vi.fn()
    const stop = form.subscribePath('city', notified)

    // 1. Whole-object replace with `{}` clears JSX props even though declared+reaction is still `{}`
    form.batch((d) => { d.city.$componentProps = {} })
    expect(notified).toHaveBeenCalledTimes(1)
    expect(form.binding('city', { componentProps: { placeholder: 'JSX' } }).componentProps).toEqual({})
    expect(reactionRuns).toBe(initialRuns)

    // 2. Dropping reaction layer (`undefined`) restores JSX props
    form.batch((d) => { d.city.$componentProps = undefined as never })
    expect(notified).toHaveBeenCalledTimes(2)
    expect(form.binding('city', { componentProps: { placeholder: 'JSX' } }).componentProps).toEqual({ placeholder: 'JSX' })
    expect(reactionRuns).toBe(initialRuns)

    // 3. Deleting a key that only exists in JSX still bumps path
    form.batch((d) => { delete d.city.$componentProps.placeholder })
    expect(notified).toHaveBeenCalledTimes(3)
    expect(form.binding('city', { componentProps: { placeholder: 'JSX' } }).componentProps).toEqual({})
    expect(reactionRuns).toBe(initialRuns)

    // 4. Setting $title equal to uiDeclared overrides JSX title and bumps path
    form.batch((d) => { d.city.$title = 'Declared' })
    expect(notified).toHaveBeenCalledTimes(4)
    expect(form.binding('city', { title: 'JSX Title' }).title).toBe('Declared')
    form.batch((d) => { d.city.$title = undefined })
    expect(notified).toHaveBeenCalledTimes(5)
    expect(form.binding('city', { title: 'JSX Title' }).title).toBe('JSX Title')
    expect(reactionRuns).toBe(initialRuns)

    stop()
  })

  it('reads quoted bracket keys containing ] and escaped quotes via getValue and draft handles', () => {
    const form = createForm<{ meta: Record<string, string>; echo1: string; echo2: string; echo3: string }>({
      initialValues: {
        meta: {
          'foo[0]': 'bracketed',
          'a]b': 'closing',
          'x."y': 'escaped',
        },
        echo1: '',
        echo2: '',
        echo3: '',
      },
      effects: [
        defineEffects<{ meta: Record<string, string>; echo1: string; echo2: string; echo3: string }>(({ reaction }) => {
          reaction((d) => {
            d.echo1.$value = d.meta['foo[0]'].$value
            d.echo2.$value = d.meta['a]b'].$value
            d.echo3.$value = d.meta['x."y'].$value
          })
        }),
      ],
    })
    expect(form.getValue('meta["foo[0]"]')).toBe('bracketed')
    expect(form.getValue("meta['a]b']")).toBe('closing')
    expect(form.getValue('meta["x.\\"y"]')).toBe('escaped')
    expect(form.getValue('echo1')).toBe('bracketed')
    expect(form.getValue('echo2')).toBe('closing')
    expect(form.getValue('echo3')).toBe('escaped')
  })

  it('computes dirty accurately with omitted siblings for Date/Map/Set, undefined keys, and cyclic refs', () => {
    const d1 = new Date('2026-01-01T00:00:00Z')
    const d2 = new Date('2026-06-01T00:00:00Z')
    const form = createEngine<{ when: Date | { hidden?: string }; bag: Map<string, number> | { hidden?: string }; opt?: string; ignored: string }>({
      initialValues: { when: d1, bag: new Map([['k', 1]]), ignored: 'a' },
      fields: {
        ignored: { omit: true },
      },
    })
    form.registerField('when.hidden', { omit: true })
    form.registerField('bag.hidden', { omit: true })
    expect(form.dirty).toBe(false)

    // Non-plain object change when path is in differsExcept `parents`
    form.setValue('when', d2)
    expect(form.dirty).toBe(true)
    form.setValue('when', new Date('2026-01-01T00:00:00Z'))
    expect(form.dirty).toBe(false)

    form.setValue('bag', new Map([['k', 2]]))
    expect(form.dirty).toBe(true)
    form.setValue('bag', new Map([['k', 1]]))
    expect(form.dirty).toBe(false)

    // Own undefined key vs absent key when an omitted sibling exists
    form.setValue('opt', undefined)
    expect(form.dirty).toBe(true)
    form.reset()
    expect(form.dirty).toBe(false)

    // Cyclic values alongside an omitted sibling must not stack-overflow
    const a: Record<string, unknown> = { x: 1 }
    a.self = a
    const b: Record<string, unknown> = { x: 2 }
    b.self = b
    const cyclic = createForm<{ node: Record<string, unknown>; skip: string }>({
      initialValues: { node: a, skip: 'init' },
      fields: { skip: { omit: true } },
    })
    expect(cyclic.dirty).toBe(false)
    cyclic.setValue('node', b)
    expect(cyclic.dirty).toBe(true)
  })

  it('resolves pre-removal target parent consistently for moveNode canMove and refuses missing parents (#36)', () => {
    const nodes = [
      { id: 'A', children: [] },
      { id: 'B', children: [] },
      { id: 'C', children: [] },
    ]
    const seen: unknown[] = []
    const resB = moveNode(nodes, [0], [1, 0], 'children', ({ toParent }) => {
      seen.push(toParent?.id)
      return toParent?.id === 'B' ? 'no drop into B' : undefined
    })
    expect(seen).toEqual(['B'])
    expect(resB.ok).toBe(false)
    expect(resB.reason).toBe('no drop into B')

    const seenC: unknown[] = []
    const resC = moveNode(nodes, [0], [2, 0], 'children', ({ toParent }) => {
      seenC.push(toParent?.id)
      return toParent?.id === 'C' ? 'no drop into C' : undefined
    })
    expect(seenC).toEqual(['C'])
    expect(resC.ok).toBe(false)
    expect(resC.reason).toBe('no drop into C')

    // Target [2, 0] does not exist in a 2-node root
    const canMove = vi.fn(() => undefined)
    const missing = moveNode([{ id: 'A', children: [] }, { id: 'B', children: [] }], [0], [2, 0], 'children', canMove)
    expect(missing.ok).toBe(false)
    expect(canMove).not.toHaveBeenCalled()
  })

  it('registers spec.warning as a non-blocking warning rule and clears multi-field errors atomically', async () => {
    const seenDuringClear: number[] = []
    let watchClear = false
    const form = createEngine({
      initialValues: { a: '', b: '', pw: 'weak' },
      fields: {
        a: { required: true },
        b: { required: true },
      },
      effects: [
        defineEffects<{ a: string; b: string; pw: string }>(({ reaction }) => {
          reaction((d) => {
            const count = d.$errors.length
            if (watchClear) seenDuringClear.push(count)
          })
        }),
      ],
    })
    form.registerField('pw', { warning: (v) => (String(v).length < 8 ? 'weak password' : undefined) })
    await fieldErrorsOf(form.validate())
    expect(form.errors.map((e) => e.path).sort()).toEqual(['a', 'b'])
    expect(form.binding('pw').warnings).toEqual(['weak password'])
    expect(form.binding('pw').errors).toEqual([])

    watchClear = true
    form.clearErrors()
    watchClear = false
    // Atomic clear: reaction observes 0 errors once, never an intermediate [1]
    expect(seenDuringClear).toEqual([0])
    expect(form.errors).toEqual([])
    expect(form.canSubmit).toBe(true)
  })

  it('unwraps draft proxies written to $ui componentProps and cancels unmounted-UI timer on dispose', () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const form = createEngine({
        initialValues: { user: { name: 'Ada' } },
      })
      form.batch((d) => {
        d.$ui('card').$componentProps = { meta: d.user.$value }
      })
      const view = form.uiBinding('', 'card', undefined, 'node')
      // Stored value must be plain data, not an expired patch draft proxy
      expect(structuredClone(view.componentProps)).toEqual({ meta: { name: 'Ada' } })

      // Mark ready and dispose before timer fires: no stray warning after unmount
      form.markUiReady()
      form.dispose()
      vi.runAllTimers()
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      vi.useRealTimers()
    }
  })
})
