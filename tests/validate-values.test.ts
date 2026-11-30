import { describe, expect, it } from 'vitest'
import { createForm } from '@shikiform/core'
import { readonlyValue } from '../packages/core/src/draft/readonly'
import { submitValueAt } from '../packages/core/src/engine/submit-values'

type Values = {
  name: string
  secret: string
  user: { city: string; token: string; address: { zip: string; code: string } }
  rows: { name: string; qty: number; secret: string }[]
}

const initial: Values = {
  name: 'Ada',
  secret: 'hide',
  user: { city: 'sh', token: 'tok', address: { zip: '200000', code: 'c' } },
  rows: [
    { name: 'a', qty: 1, secret: 'x' },
    { name: 'b', qty: 2, secret: 'y' },
  ],
}

function form() {
  return createForm({
    initialValues: initial,
    fields: {
      secret: { omit: true },
      'user.token': { omit: true },
      'user.address.code': { omit: true },
      'rows.*.secret': { omit: true },
    },
  })
}

describe('validate resolves submit-shaped values', () => {
  it('omits original array elements independently of mixed numeric and non-numeric field registration order', () => {
    function* permutations(paths: string[]): Generator<string[]> {
      if (!paths.length) {
        yield []
        return
      }
      for (const [index, path] of paths.entries()) {
        const rest = paths.filter((_, position) => position !== index)
        for (const tail of permutations(rest)) yield [path, ...tail]
      }
    }

    const initialValues = { '1': ['A', 'B', 'C'], '2': ['D', 'E', 'F'], '1a': ['G', 'H', 'I'] }
    for (const order of permutations(['1.0', '1a.0', '2.0', '2.1', '1.1', '1a.1'])) {
      const engine = createForm({
        initialValues,
        fields: Object.fromEntries(order.map((path) => [path, { omit: true }])),
      })
      expect(engine.getSubmitValues(), order.join(', ')).toEqual({ '1': ['C'], '2': ['F'], '1a': ['I'] })
    }
  })

  it('validate() resolves getSubmitValues(), with omit removed', async () => {
    const engine = form()
    const values = await engine.validate()
    expect(values).toEqual(engine.getSubmitValues())
    expect(values).toEqual({
      name: 'Ada',
      user: { city: 'sh', address: { zip: '200000' } },
      rows: [
        { name: 'a', qty: 1 },
        { name: 'b', qty: 2 },
      ],
    })
    expect(values).not.toBe(engine.values)
    expect(values).not.toBe(engine.getSubmitValues())
    expect(values.user).not.toBe(engine.values.user)
    expect(values.rows).not.toBe(engine.values.rows)
    expect(values.rows[0]).not.toBe(engine.values.rows[0])
    values.user.city = 'changed'
    values.rows[0]!.name = 'changed'
    expect(engine.getValue('user.city')).toBe('sh')
    expect(engine.getValue('rows.0.name')).toBe('a')
  })

  it('validate(path) resolves that value, strips omitted descendants, and keeps an omitted path', async () => {
    const engine = form()
    const user = await engine.validate('user')
    expect(user).toEqual({ city: 'sh', address: { zip: '200000' } })
    expect(user).not.toBe(engine.getValue('user'))
    expect(user.address).not.toBe(engine.getValue('user.address'))
    user.city = 'changed'
    user.address.zip = 'changed'
    expect(engine.getValue('user.city')).toBe('sh')
    expect(engine.getValue('user.address.zip')).toBe('200000')

    expect(await engine.validate('name')).toBe('Ada')
    expect(await engine.validate('user.city')).toBe('sh')
    expect(await engine.validate('secret')).toBe('hide')
    expect(await engine.validate('user.token')).toBe('tok')
    expect(await engine.validate('rows.0')).toEqual({ name: 'a', qty: 1 })
    expect(await engine.validate('rows')).toEqual([
      { name: 'a', qty: 1 },
      { name: 'b', qty: 2 },
    ])
    const row = await engine.validate('rows.0')
    expect(row).not.toBe(engine.getValue('rows.0'))
  })

  it('validate([paths]) resolves only those paths, nested, cloned, with omit applied', async () => {
    const engine = form()
    const picked = await engine.validate(['name', 'user.city', 'rows.0.name'])
    expect(picked).toEqual({ name: 'Ada', user: { city: 'sh' }, rows: [{ name: 'a' }] })
    expect(picked.user).not.toBe(engine.getValue('user'))
    picked.user.city = 'changed'
    expect(engine.getValue('user.city')).toBe('sh')

    expect(await engine.validate(['user'])).toEqual({ user: { city: 'sh', address: { zip: '200000' } } })
    expect(await engine.validate(['secret', 'user.token'])).toEqual({ secret: 'hide', user: { token: 'tok' } })
    expect(await engine.validate(['rows.1.name'])).toEqual({ rows: [undefined, { name: 'b' }] })
    expect(await engine.validate(['rows.0.name', 'rows.1.secret'])).toEqual({
      rows: [{ name: 'a' }, { secret: 'y' }],
    })
    expect(await engine.validate([])).toEqual({})
  })

  it('keeps original indexes where selected descendants overlap a compacting array projection', async () => {
    const engine = createForm({
      initialValues: {
        rows: [
          { name: 'a', secret: 'A', children: ['a0'] },
          { name: 'b', secret: 'B', children: ['b0', 'b1', 'b2'] },
          { name: 'c', secret: 'C', children: ['c0', 'c1'] },
        ],
      },
      fields: {
        'rows.0': { omit: true },
        'rows.*.secret': { omit: true },
        'rows.1.children.0': { omit: true },
        'rows.2.children.0': { omit: true },
      },
    })

    const picks = ['rows', 'rows.1.secret', 'rows.1.children.2'] as const
    for (const ordered of [picks, [picks[2], picks[0], picks[1]], [picks[1], picks[2], picks[0]]] as const) {
      const { rows } = await engine.validate(ordered)
      expect(rows).toHaveLength(3)
      expect(0 in rows).toBe(false)
      expect(rows[1]).toEqual({ name: 'b', secret: 'B', children: [undefined, 'b1', 'b2'] })
      expect(0 in rows[1]!.children).toBe(false)
      expect(rows[2]).toEqual({ name: 'c', children: ['c1'] })
    }
    expect(await engine.validate(['rows'])).toEqual({
      rows: [{ name: 'b', children: ['b1', 'b2'] }, { name: 'c', children: ['c1'] }],
    })
    expect(await engine.validate(['rows.0', 'rows'])).toEqual({
      rows: [
        { name: 'a', children: ['a0'] },
        { name: 'b', children: ['b1', 'b2'] },
        { name: 'c', children: ['c1'] },
      ],
    })
  })

  it('an omitted path keeps descendants that are omitted only by inheritance', async () => {
    const engine = createForm({
      initialValues: { title: 't', editor: { name: '墨水', price: 8, draft: 'x' } },
      fields: { editor: { omit: true }, 'editor.draft': { omit: true } },
    })
    expect(await engine.validate()).toEqual({ title: 't' })
    expect(await engine.validate('editor')).toEqual({ name: '墨水', price: 8 })
    expect(await engine.validate(['editor.name', 'title'])).toEqual({ editor: { name: '墨水' }, title: 't' })
    const editor = await engine.validate('editor')
    expect(editor).not.toBe(engine.getValue('editor'))
  })

  it('clones through a development read-only view and keeps class instances', () => {
    class Sku { constructor(public code: string) {} }
    const sku = new Sku('A')
    const view = readonlyValue({ name: 'Ada', secret: 'hide', user: { city: 'sh' }, sku }, '')
    const source = {
      fields: { keys: () => ['secret'] },
      effective: (path: string) => path === 'secret',
      own: (path: string) => (path === 'secret' ? true : undefined),
    }
    const values = submitValueAt(view, source) as { name: string; user: { city: string }; sku: Sku }
    expect(values).toEqual({ name: 'Ada', user: { city: 'sh' }, sku })
    expect(values.sku).toBe(sku)
    expect(values.sku).toBeInstanceOf(Sku)
    values.user.city = 'changed'
    values.name = 'changed'
    expect(view.user.city).toBe('sh')
    expect(view.name).toBe('Ada')
  })

  it('validate() keeps a class instance stored on the form', async () => {
    class Sku { constructor(public code: string) {} }
    const sku = new Sku('A')
    const form = createForm<{ note: string; sku: Sku }>({ initialValues: { note: 'n', sku: new Sku('seed') } })
    form.setValue('sku', sku)
    const values = await form.validate()
    expect(values.sku).toBe(sku)
    expect(values.sku).toBeInstanceOf(Sku)
    values.note = 'changed'
    expect(form.getValue('note')).toBe('n')
  })

  it('a missing path resolves undefined and does not invent a live object', async () => {
    const engine = createForm<Record<string, string>>({ initialValues: { name: 'Ada' } })
    expect(await engine.validate('gone')).toBeUndefined()
    expect(await engine.validate(['gone', 'name'])).toEqual({ gone: undefined, name: 'Ada' })
  })

  it('rejection is unchanged: FieldError[] for rules, the original throw for a form-level validate', async () => {
    const engine = createForm({
      initialValues: { name: '', city: '' },
      fields: { name: { required: true }, city: { required: true } },
    })
    const both = [
      { path: 'name', messages: ['必填'] },
      { path: 'city', messages: ['必填'] },
    ]
    await expect(engine.validate()).rejects.toEqual(both)
    await expect(engine.validate(['name', 'city'])).rejects.toEqual(both)
    await expect(engine.validate('city')).rejects.toEqual([{ path: 'city', messages: ['必填'] }])
    engine.setValue('name', 'Ada')
    expect(await engine.validate('name')).toBe('Ada')
    expect(await engine.validate(['name'])).toEqual({ name: 'Ada' })
    expect(await engine.validate([])).toEqual({})

    const boom = new Error('schema down')
    const broken = createForm({
      initialValues: { name: 'Ada' },
      validate: () => { throw boom },
    })
    await expect(broken.validate()).rejects.toBe(boom)
    await expect(broken.validate('name')).rejects.toBe(boom)
    await expect(broken.validate(['name'])).rejects.toBe(boom)
    await expect(broken.validate([])).rejects.toBe(boom)
  })
})
