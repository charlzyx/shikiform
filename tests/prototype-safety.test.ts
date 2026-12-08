import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createForm, defineEffects } from '@shikiform/core'
import { createEngine } from '../packages/core/src/engine/create'
import { deepMerge } from '../packages/core/src/engine/field-ui'
import { isPatchable, setIn } from '../packages/core/src/draft/patch'
import { deleteAt, setAt } from '../packages/core/src/shared/path'

describe.each(['development', 'production'])('prototype hijacking protection (#13) in %s', (mode) => {
  beforeEach(() => vi.stubEnv('NODE_ENV', mode))
  afterEach(() => {
    vi.unstubAllEnvs()
    expect((Object.prototype as any).isAdmin).toBeUndefined()
    expect((Object.prototype as any).polluted).toBeUndefined()
    expect((Array.prototype as any).polluted).toBeUndefined()
  })

  it('isPatchable excludes Object.prototype and Array.prototype', () => {
    expect(isPatchable(Object.prototype)).toBe(false)
    expect(isPatchable(Array.prototype)).toBe(false)
    expect(isPatchable({})).toBe(true)
    expect(isPatchable(Object.create(null))).toBe(true)
    expect(isPatchable([])).toBe(true)
  })

  it('deepMerge ignores __proto__, constructor, and prototype keys without hijacking [[Prototype]]', () => {
    const evil = JSON.parse('{"__proto__":{"isAdmin":true},"constructor":{"polluted":1},"prototype":{"polluted":2},"ok":1}')
    const merged = deepMerge({ base: true }, evil) as any
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype)
    expect(merged.isAdmin).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(merged, '__proto__')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(merged, 'constructor')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(merged, 'prototype')).toBe(false)
    expect(merged).toEqual({ base: true, ok: 1 })
  })

  it('fields.x.componentProps and $componentProps patches cannot hijack componentProps prototype', () => {
    const engine = createEngine<any>({
      initialValues: { x: '' },
      fields: { x: { componentProps: JSON.parse('{"__proto__":{"isAdmin":true},"placeholder":"hi"}') } },
    })
    const props = engine.binding('x').componentProps as any
    expect(Object.getPrototypeOf(props)).toBe(Object.prototype)
    expect(props.isAdmin).toBeUndefined()
    expect(props.placeholder).toBe('hi')

    // Setting __proto__ directly or assigning a whole object with __proto__ cannot hijack prototype.
    engine.batch((d) => {
      ;(d.x.$componentProps as any).__proto__ = null
    })
    expect(Object.getPrototypeOf(engine.binding('x').componentProps)).toBe(Object.prototype)

    engine.batch((d) => {
      d.x.$componentProps = JSON.parse('{"__proto__":{"isAdmin":true},"disabled":true}')
    })
    const replaced = engine.binding('x').componentProps as any
    expect(Object.getPrototypeOf(replaced)).toBe(Object.prototype)
    expect(replaced.isAdmin).toBeUndefined()
    expect(replaced.disabled).toBe(true)

    // Nested write through non-own __proto__ on draft cannot pollute Object.prototype or hijack target.
    expect(() => {
      engine.batch((d) => {
        ;(d.x.$componentProps as any).__proto__.isAdmin = true
      })
    }).toThrow(TypeError)
    expect((Object.prototype as any).isAdmin).toBeUndefined()
    expect((engine.binding('x').componentProps as any).isAdmin).toBeUndefined()
  })

  it('setAt, deleteAt, setIn, and reset reject non-numeric array keys such as __proto__', () => {
    const root = { arr: [1, 2] }
    const afterSet = setAt(root, 'arr.__proto__.polluted', 'pwned')
    expect(Array.isArray(afterSet.arr)).toBe(true)
    expect(Object.getPrototypeOf(afterSet.arr)).toBe(Array.prototype)
    expect((afterSet.arr as any).polluted).toBeUndefined()

    const afterDelete = deleteAt(root, 'arr.__proto__')
    expect(Object.getPrototypeOf(afterDelete.arr)).toBe(Array.prototype)

    const afterSetIn = setIn([1, 2], ['__proto__', 'polluted'], 'pwned') as any
    expect(Object.getPrototypeOf(afterSetIn)).toBe(Array.prototype)
    expect(afterSetIn.polluted).toBeUndefined()

    const form = createForm<any>({ initialValues: { arr: [1, 2] } })
    form.reset('arr.__proto__' as any)
    form.reset('arr.__proto__.x' as any)
    const arr = form.getValue('arr')
    expect(Array.isArray(arr)).toBe(true)
    expect(Object.getPrototypeOf(arr)).toBe(Array.prototype)
    expect(typeof arr.map).toBe('function')
    expect((arr as any).x).toBeUndefined()
  })

  it('$enum array draft cannot hijack Array.prototype or options prototype', () => {
    const engine = createEngine<any>({
      initialValues: { x: '' },
      fields: { x: { enum: [{ label: 'A', value: 'a' }] } },
    })
    expect(() => {
      engine.batch((d) => {
        ;(d.x.$enum as any).__proto__.polluted = 'pwned'
      })
    }).toThrow(TypeError)
    const opts = engine.binding('x').options as any
    expect(Object.getPrototypeOf(opts)).toBe(Array.prototype)
    expect(opts.polluted).toBeUndefined()
  })

  it('declarations.entries() and forkOptions() do not hijack prototype on __proto__/constructor/prototype field keys', () => {
    const engine = createEngine<any>({
      initialValues: { a: '' },
      fields: JSON.parse('{"__proto__":{"required":true},"constructor":{"required":true},"prototype":{"required":true},"a":{"required":false}}'),
    })
    const forked = engine.forkOptions('')
    expect(forked.fields).toBeDefined()
    expect(Object.getPrototypeOf(forked.fields)).toBe(Object.prototype)
    expect((forked.fields as any).required).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(forked.fields, '__proto__')).toBe(false)
    expect(forked.fields!.a).toEqual({ required: false })
  })
})
