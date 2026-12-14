import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  comboMatch,
  comboOptions,
  createForm,
  defineEffects,
  ShikiUsageError,
  snapshot,
  toRaw,
} from '@shikiform/core'
import { createEngine } from '../packages/core/src/engine/create'
import { unwrapReadonly } from '../packages/core/src/draft/readonly'
import { differsExcept } from '../packages/core/src/shared/equal'
import {
  appendValueKey,
  assertUnambiguousWritePath,
  deleteAt,
  getAt,
  normalizePath,
  parentPath,
  pathSegments,
  selfAndAncestors,
  setAt,
} from '../packages/core/src/shared/path'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('1. empty string key "" path handling', () => {
  it('encodes, segments, normalizes, and traverses "" distinctly from root ""', () => {
    expect(appendValueKey('', '')).toBe('[""]')
    expect(appendValueKey('a', '')).toBe('a[""]')
    expect(appendValueKey('[""]', '')).toBe('[""][""]')
    expect(appendValueKey('[""]', 'b')).toBe('[""].b')

    expect(pathSegments('')).toEqual([])
    expect(pathSegments('[""]')).toEqual([''])
    expect(pathSegments("['']")).toEqual([''])
    expect(pathSegments('a[""]')).toEqual(['a', ''])
    expect(pathSegments("a['']")).toEqual(['a', ''])
    expect(pathSegments('[""][""]')).toEqual(['', ''])

    expect(normalizePath('')).toBe('')
    expect(normalizePath('[""]')).toBe('[""]')
    expect(normalizePath("['']")).toBe('[""]')
    expect(normalizePath("a['']")).toBe('a[""]')
    expect(normalizePath('a[""]')).toBe('a[""]')
    expect(normalizePath("a[''][0].b")).toBe('a[""].0.b')

    expect(parentPath('')).toBeNull()
    expect(parentPath('[""]')).toBeNull()
    expect(parentPath('a[""]')).toBe('a')
    expect(parentPath('a[""].b')).toBe('a[""]')
    expect(selfAndAncestors('[""]')).toEqual(['[""]', ''])
    expect(selfAndAncestors('a[""]')).toEqual(['a[""]', 'a', ''])

    const base = { '': 'emptyRoot', name: 'Ada', a: { '': 'emptyChild', keep: 1 } }
    expect(getAt(base, '')).toBe(base)
    expect(getAt(base, '[""]')).toBe('emptyRoot')
    expect(getAt(base, "['']")).toBe('emptyRoot')
    expect(getAt(base, 'a[""]')).toBe('emptyChild')

    const updatedRootEmpty = setAt(base, '[""]', 'changed')
    expect(updatedRootEmpty).toEqual({ '': 'changed', name: 'Ada', a: { '': 'emptyChild', keep: 1 } })
    const updatedChildEmpty = setAt(updatedRootEmpty, 'a[""]', 'changedChild')
    expect(updatedChildEmpty).toEqual({ '': 'changed', name: 'Ada', a: { '': 'changedChild', keep: 1 } })

    const deletedRootEmpty = deleteAt(updatedChildEmpty, '[""]')
    expect(Object.hasOwn(deletedRootEmpty, '')).toBe(false)
    expect(deletedRootEmpty).toEqual({ name: 'Ada', a: { '': 'changedChild', keep: 1 } })
    const deletedChildEmpty = deleteAt(deletedRootEmpty, 'a[""]')
    expect(deletedChildEmpty).toEqual({ name: 'Ada', a: { keep: 1 } })
  })

  it.each(['development', 'production'] as const)(
    'reads, writes, patches, deletes, and resets "" without overwriting form root in %s',
    (mode) => {
      vi.stubEnv('NODE_ENV', mode)
      const form = createForm<Record<string, any>>({
        initialValues: { '': 'initEmpty', name: 'Ada', a: { '': 'innerInit', count: 1 } },
      })

      expect(form.getValue('[""]')).toBe('initEmpty')
      expect(form.getValue("['']")).toBe('initEmpty')
      expect(form.getValue('a[""]')).toBe('innerInit')

      form.patchValues({ '': 'patchedEmpty', name: 'Grace' })
      expect(form.getSubmitValues()).toEqual({
        '': 'patchedEmpty',
        name: 'Grace',
        a: { '': 'innerInit', count: 1 },
      })

      form.batch((d) => {
        expect(d[''].$value).toBe('patchedEmpty')
        expect(d.a[''].$value).toBe('innerInit')
        d[''].$value = 'fromHandle'
        d.a[''].$value = 'innerFromHandle'
      })
      expect(form.getSubmitValues()).toEqual({
        '': 'fromHandle',
        name: 'Grace',
        a: { '': 'innerFromHandle', count: 1 },
      })

      form.batch((d) => {
        d.$value[''] = 'fromRootDraft'
        d.a.$value[''] = 'innerFromObjDraft'
      })
      expect(form.getValue('[""]')).toBe('fromRootDraft')
      expect(form.getValue('a[""]')).toBe('innerFromObjDraft')

      form.batch((d) => {
        delete d.a.$value['']
      })
      expect(form.getSubmitValues().a).toEqual({ count: 1 })

      form.reset()
      expect(form.getSubmitValues()).toEqual({
        '': 'initEmpty',
        name: 'Ada',
        a: { '': 'innerInit', count: 1 },
      })
      expect(form.dirty).toBe(false)
    },
  )
})

describe('2. unquoted delimiter brackets & JSON/JS escape decoding in pathSegments', () => {
  it.each(['development', 'production'] as const)(
    'rejects unquoted bracket segments containing ".", "[" or "]" on writes and keeps 2 segments on reads in %s',
    (mode) => {
      vi.stubEnv('NODE_ENV', mode)
      const initialValues = {
        a: { 'b.c': 'literal', b: { c: 'nested' }, 'x[y]': 'bracketed' },
      }
      const form = createForm<Record<string, any>>({ initialValues })

      expect(normalizePath('a[b.c]')).toBe('a["b.c"]')
      expect(pathSegments(normalizePath('a[b.c]'))).toEqual(['a', 'b.c'])
      expect(form.getValue('a[b.c]')).toBe('literal')
      expect(form.getValue('a.b.c')).toBe('nested')

      expect(() => assertUnambiguousWritePath('a[b.c]')).toThrow(ShikiUsageError)
      expect(() => assertUnambiguousWritePath('a[x[y]]')).toThrow(ShikiUsageError)
      expect(() => assertUnambiguousWritePath('a["\\u002e"]')).toThrow(ShikiUsageError)
      expect(() => form.setValue('a[b.c]', 'updated')).toThrow(ShikiUsageError)
      expect(() => form.setValue('a[x[y]]', 'updated')).toThrow(ShikiUsageError)

      expect(form.getValue('a[b.c]')).toBe('literal')
      expect(form.getValue('a.b.c')).toBe('nested')
      expect(form.getSubmitValues()).toEqual(initialValues)
    },
  )

  it.each(['development', 'production'] as const)(
    'decodes standard JSON and JS escape sequences in pathSegments and draft handles in %s',
    (mode) => {
      vi.stubEnv('NODE_ENV', mode)
      const nlDotKey = 'a.b\nc\t"\\\r\b\f\u2603'
      const plainEscKey = 'line1\nline2\t"quote"\\slash\0\v'
      const form = createForm<Record<string, any>>({
        initialValues: {
          [nlDotKey]: 'found-dot-nl',
          [plainEscKey]: 'found-plain-esc',
          "xAB😀\n'": 'single-quoted-escapes',
        },
      })

      let readDotNl: unknown
      let readPlainEsc: unknown
      form.batch((d) => {
        readDotNl = d[nlDotKey].$value
        readPlainEsc = d[plainEscKey].$value
        d[plainEscKey].$value = 'updated-plain-esc'
      })
      expect(readDotNl).toBe('found-dot-nl')
      expect(readPlainEsc).toBe('found-plain-esc')
      expect(form.getValue(`[${JSON.stringify(nlDotKey)}]`)).toBe('found-dot-nl')
      expect(form.getValue(`[${JSON.stringify(plainEscKey)}]`)).toBe('updated-plain-esc')
      expect(form.getValue("['x\\x41\\u0042\\u{1F600}\\n\\'']")).toBe('single-quoted-escapes')
    },
  )
})

describe('3. prototype safety in setAt, deleteAt, and combo.ts', () => {
  it('guards comboMatch and comboOptions against __proto__, constructor, prototype, and inherited keys', () => {
    const table = [
      { color: 'red', size: 'M', stock: 1 },
      { color: 'blue', size: 'L', stock: 0 },
    ]
    const evilSelection = JSON.parse('{"__proto__":{"color":"blue","polluted":1},"color":"red"}')

    expect(comboOptions(table, evilSelection, 'size')).toEqual([
      { label: 'M', value: 'M', disabled: false },
    ])
    expect(comboOptions(table, { color: 'red' }, '__proto__')).toEqual([])
    expect(comboOptions(table, { color: 'red' }, 'constructor')).toEqual([])
    expect(comboOptions(table, { color: 'red' }, 'prototype')).toEqual([])

    expect(comboMatch(table, evilSelection)).toBe(true)
    expect(comboMatch(table, { constructor: Object })).toBe(true)
    expect(comboMatch(table, { toString: Object.prototype.toString })).toBe(false)
    expect((Object.prototype as any).polluted).toBeUndefined()
  })

  it('defines keys as own data properties in setAt/deleteAt without mutating [[Prototype]] or traversing inherited keys', () => {
    const out = setAt({ safe: 1 } as Record<string, unknown>, '__proto__.isAdmin', true)
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect((Object.prototype as any).isAdmin).toBeUndefined()
    expect(Object.hasOwn(out, '__proto__')).toBe(true)

    const unchanged = deleteAt({ safe: 1 } as Record<string, unknown>, '__proto__.toString')
    expect(unchanged).toEqual({ safe: 1 })
    expect(typeof ({} as any).toString).toBe('function')
  })
})

describe('4. snapshot() cyclic safety & differsExcept bracketed excluded paths', () => {
  it.each(['development', 'production'] as const)(
    'snapshots cyclic objects, cyclic arrays, cyclic Maps/Sets, cyclic views, and effect drafts in %s',
    (mode) => {
      vi.stubEnv('NODE_ENV', mode)
      const cycObj: Record<string, any> = { label: 'root', holes: [1, , 3] }
      cycObj.self = cycObj

      const cycMap = new Map<any, any>()
      const cycSet = new Set<any>([cycMap])
      cycMap.set('set', cycSet)

      const form = createForm<Record<string, any>>({
        initialValues: { node: cycObj, graph: cycMap, user: { name: 'Ada' } },
      })

      const snappedForm = snapshot(form.values)
      expect(snappedForm.node.label).toBe('root')
      expect(snappedForm.node.self).toBe(snappedForm.node)
      expect(1 in snappedForm.node.holes).toBe(false)
      expect([...snappedForm.graph.get('set')][0]).toBe(snappedForm.graph)

      // Plain cyclic wrapper holding a readonly view (with `self` both before and after `view`)
      const wrapBefore: Record<string, any> = { self: null, view: form.getValue('user') }
      wrapBefore.self = wrapBefore
      const snapBefore = snapshot(wrapBefore)
      expect(snapBefore.self).toBe(snapBefore)
      expect(snapBefore.view).toEqual({ name: 'Ada' })

      // 2-node cycle A -> B -> A where B holds a readonly view
      const nodeA: Record<string, any> = {}
      const nodeB: Record<string, any> = { back: nodeA, view: form.getValue('user') }
      nodeA.next = nodeB
      const snapTwoNode = snapshot(nodeA)
      expect(snapTwoNode.next.back).toBe(snapTwoNode)
      expect(snapTwoNode.next.view).toEqual({ name: 'Ada' })

      // Snapshot of a cyclic effect draft inside form.batch (both direct cyclic draft and after a shallow path edit)
      let rawDraftSnap: any
      let editedDraftSnap: any
      form.batch((d) => {
        rawDraftSnap = snapshot(d.node.$value)
        d.node.$value.label = 'inBatch'
        editedDraftSnap = snapshot(d.node.$value)
      })
      expect(rawDraftSnap.label).toBe('root')
      expect(rawDraftSnap.self).toBe(rawDraftSnap)
      expect(editedDraftSnap.label).toBe('inBatch')
      expect(editedDraftSnap.self.self).toBe(editedDraftSnap.self)
    },
  )

  it('ignores omitted bracketed and empty-key paths in differsExcept and form.dirty', () => {
    expect(
      differsExcept(
        { user: { 'a.b': 'changed', name: 'Ada' }, '': 'changedRootEmpty' },
        { user: { 'a.b': 'initial', name: 'Ada' }, '': 'initialRootEmpty' },
        '',
        ['user["a.b"]', '[""]'],
      ),
    ).toBe(false)

    expect(
      differsExcept(
        { user: { 'a.b': 'changed', name: 'Grace' } },
        { user: { 'a.b': 'initial', name: 'Ada' } },
        '',
        ['user["a.b"]'],
      ),
    ).toBe(true)

    const form = createEngine<Record<string, any>>({
      initialValues: { user: { 'a.b': 'v1', name: 'Ada' }, '': 'e1' },
      fields: {
        'user["a.b"]': { omit: true },
        '[""]': { omit: true },
      },
    })

    form.batch((d) => {
      d.user.$value = { 'a.b': 'v2', name: 'Ada' }
      d[''].$value = 'e2'
    })
    expect(form.dirty).toBe(false)

    form.setValue('user.name', 'Grace')
    expect(form.dirty).toBe(true)
  })
})

describe('5. readonly views: locked own properties, cyclic unwrapReadonly, and Set methods with Map/Set-like', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'development')
  })

  it('guards non-configurable non-writable own data properties on extensible objects and arrays', () => {
    const obj: Record<string, any> = { title: 'open' }
    Object.defineProperty(obj, 'meta', {
      value: { count: 0 },
      writable: false,
      configurable: false,
      enumerable: true,
    })

    const arr: any[] = [{ count: 1 }]
    Object.defineProperty(arr, '0', {
      value: arr[0],
      writable: false,
      configurable: false,
      enumerable: true,
    })

    const form = createEngine<any>({ initialValues: { obj: null, arr: null } })
    form.batch((d) => {
      d.obj.$value = obj
      d.arr.$value = arr
    })

    const objView = form.getValue('obj')
    expect(objView.meta).toBe(form.getValue('obj.meta'))
    expect(Object.getOwnPropertyDescriptor(objView, 'meta')?.value).toBe(form.getValue('obj.meta'))
    expect(() => { objView.meta.count = 999 }).toThrow(ShikiUsageError)
    expect(obj.meta.count).toBe(0)

    const arrView = form.getValue('arr')
    expect(arrView[0]).toBe(form.getValue('arr.0'))
    expect(() => { arrView[0].count = 999 }).toThrow(ShikiUsageError)
    expect(arr[0].count).toBe(1)
  })

  it('does not violate Proxy invariants on Date, Map, or Set with frozen own properties', () => {
    const date = new Date('2025-01-01T00:00:00.000Z')
    Object.defineProperty(date, 'meta', {
      value: { tag: 'locked' },
      writable: false,
      configurable: false,
      enumerable: true,
    })
    Object.freeze(date)

    const map = new Map([['k', { n: 1 }]])
    Object.defineProperty(map, 'meta', {
      value: { tag: 'lockedMap' },
      writable: false,
      configurable: false,
    })

    const set = new Set([{ n: 2 }])
    Object.defineProperty(set, 'meta', {
      value: { tag: 'lockedSet' },
      writable: false,
      configurable: false,
    })

    const form = createEngine<any>({ initialValues: { date: null, map: null, set: null } })
    form.batch((d) => {
      d.date.$value = date
      d.map.$value = map
      d.set.$value = set
    })

    const dateView = form.getValue('date')
    expect(dateView.getTime()).toBe(date.getTime())
    expect(dateView.meta).toEqual({ tag: 'locked' })
    expect(Object.getOwnPropertyDescriptor(dateView, 'meta')?.value).toBe((date as any).meta)
    expect(() => dateView.setTime(0)).toThrow(ShikiUsageError)

    const mapView = form.getValue('map')
    expect((mapView as any).meta).toEqual({ tag: 'lockedMap' })
    expect(() => { mapView.get('k')!.n = 99 }).toThrow(ShikiUsageError)

    const setView = form.getValue('set')
    expect((setView as any).meta).toEqual({ tag: 'lockedSet' })
    expect(() => { [...setView][0]!.n = 99 }).toThrow(ShikiUsageError)
  })

  it('unwraps cyclic plain objects, arrays, Maps, and Sets without retaining readonly views', () => {
    const form = createEngine({ initialValues: { row: { id: 1 } } })
    const rowView = form.getValue('row')
    const rawRow = toRaw(rowView)

    const cyc1: Record<string, any> = { self: null, row: rowView }
    cyc1.self = cyc1
    const u1 = unwrapReadonly(cyc1)
    expect(u1).not.toBe(cyc1)
    expect(u1.self).toBe(u1)
    expect(u1.row).toBe(rawRow)
    expect(cyc1.row).toBe(rowView)
    expect(() => structuredClone(u1)).not.toThrow()

    const cycArr: any[] = [rowView]
    cycArr.push(cycArr)
    const uArr = unwrapReadonly(cycArr)
    expect(uArr[0]).toBe(rawRow)
    expect(uArr[1]).toBe(uArr)
    expect(() => structuredClone(uArr)).not.toThrow()

    const cycMap = new Map<any, any>()
    const cycSet = new Set<any>([rowView, cycMap])
    cycMap.set(rowView, cycSet)
    const uMap = unwrapReadonly(cycMap)
    expect(uMap.has(rawRow)).toBe(true)
    const innerSet = uMap.get(rawRow) as Set<any>
    expect(innerSet.has(rawRow)).toBe(true)
    expect(innerSet.has(uMap)).toBe(true)
    expect(() => structuredClone(uMap)).not.toThrow()
  })

  it('peels readonly views in ES2025 Set methods when argument is a Map, Map view, or generic Set-like object', () => {
    const a = { id: 1 }
    const b = { id: 2 }
    const c = { id: 3 }

    const run = (mode: 'development' | 'production') => {
      vi.stubEnv('NODE_ENV', mode)
      const form = createEngine<{ s: Set<{ id: number }>; m: Map<{ id: number }, boolean>; rows: { id: number }[] }>({
        initialValues: { s: new Set(), m: new Map(), rows: [] },
      })
      form.batch((d) => {
        d.s.$value = new Set([a, b])
        d.m.$value = new Map([[b, true], [c, true]])
        d.rows.$value = [a, b, c]
      })
      const setView = form.getValue('s') as any
      if (typeof setView.intersection !== 'function') return null

      const [viewA, viewB, viewC] = form.getValue('rows')
      const plainMap = new Map([[viewA!, true]])
      const mapView = form.getValue('m')

      // Small Set-like (size 1 < setView.size 2 -> V8 iterates keys())
      const smallSetLike = {
        size: 1,
        has: (x: unknown) => x === viewA,
        keys: () => [viewA!][Symbol.iterator](),
      }
      // Large Set-like (size 10 >= setView.size 2 -> V8 probes has())
      const largeSetLike = {
        size: 10,
        has: (x: unknown) => x === viewB || x === viewC,
        keys: () => [viewB!, viewC!][Symbol.iterator](),
      }

      const interPlainMap = setView.intersection(plainMap) as Set<{ id: number }>
      const unionMapView = setView.union(mapView) as Set<{ id: number }>
      const diffSmall = setView.difference(smallSetLike) as Set<{ id: number }>
      const interLarge = setView.intersection(largeSetLike) as Set<{ id: number }>
      const symDiffPlainMap = setView.symmetricDifference(new Map([[viewB!, true], [viewC!, true]])) as Set<{ id: number }>

      return {
        interPlainMapIds: [...interPlainMap].map((x) => x.id),
        unionMapViewIds: [...unionMapView].map((x) => x.id),
        diffSmallIds: [...diffSmall].map((x) => x.id),
        interLargeIds: [...interLarge].map((x) => x.id),
        symDiffIds: [...symDiffPlainMap].map((x) => x.id),
        isSupersetPlainMap: setView.isSupersetOf(plainMap),
        isSubsetLarge: new Set([viewB]).size === 1 && setView.intersection(largeSetLike).isSubsetOf(largeSetLike),
        isDisjointFalse: setView.isDisjointFrom(plainMap),
        isDisjointTrue: setView.isDisjointFrom(new Map([[viewC!, true]])),
        samples: mode === 'development' ? [...unionMapView] : [],
      }
    }

    const prod = run('production')
    const dev = run('development')
    if (prod && dev) {
      expect({ ...dev, samples: [] }).toEqual(prod)
      expect(dev.interPlainMapIds).toEqual([1])
      expect(dev.unionMapViewIds).toEqual([1, 2, 3])
      expect(dev.diffSmallIds).toEqual([2])
      expect(dev.interLargeIds).toEqual([2])
      expect(dev.symDiffIds).toEqual([1, 3])
      expect(dev.isSupersetPlainMap).toBe(true)
      expect(dev.isDisjointFalse).toBe(false)
      expect(dev.isDisjointTrue).toBe(true)
      for (const item of dev.samples) {
        expect(() => { item.id = 999 }).toThrow(ShikiUsageError)
      }
    }
  })
})

describe('6. patch.ts array length descriptor, non-enumerable keys, and shifted element drafts', () => {
  it('reports live array length in getOwnPropertyDescriptor and preserves non-enumerable own keys', () => {
    const objWithHidden: Record<string, unknown> = { visible: 'yes' }
    Object.defineProperty(objWithHidden, 'secret', {
      value: 42,
      enumerable: false,
      configurable: true,
      writable: true,
    })

    const form = createEngine<any>({
      initialValues: { items: ['a', 'b', 'c'], box: null },
      fields: { city: { componentProps: { options: [10, 20], meta: objWithHidden } } },
    })

    form.batch((d) => {
      d.box.$value = objWithHidden
      const items = d.items.$value
      expect(Object.getOwnPropertyDescriptor(items, 'length')).toEqual({
        value: 3,
        writable: true,
        enumerable: false,
        configurable: false,
      })
      items.push('d')
      expect(Object.getOwnPropertyDescriptor(items, 'length')?.value).toBe(4)

      const opts = d.city.$componentProps.options
      expect(Object.getOwnPropertyDescriptor(opts, 'length')?.value).toBe(2)

      const box = d.box.$value
      expect(box.secret).toBe(42)
      expect(Object.getOwnPropertyDescriptor(box, 'secret')?.enumerable).toBe(false)
      expect(Object.getOwnPropertyDescriptor(box, 'visible')?.enumerable).toBe(true)
      expect(Object.keys(box)).toEqual(['visible'])
      expect({ ...box }).toEqual({ visible: 'yes' })

      const meta = d.city.$componentProps.meta
      expect(Object.getOwnPropertyDescriptor(meta, 'secret')?.enumerable).toBe(false)
      expect(Object.keys(meta)).toEqual(['visible'])
    })
  })

  it.each(['development', 'production'] as const)(
    'tracks captured array element drafts across unshift, splice, reverse, sort, and drops writes when removed in %s',
    (mode) => {
      vi.stubEnv('NODE_ENV', mode)
      const form = createEngine({
        initialValues: {
          items: [
            { id: '1', name: 'Alice', profile: { city: 'SH' } },
            { id: '2', name: 'Bob', profile: { city: 'BJ' } },
          ],
        },
        fields: {
          'items.*.name': {
            componentProps: { tags: [{ label: 't0', active: false }, { label: 't1', active: false }] },
            enum: [{ label: 'One', value: '1' }, { label: 'Two', value: '2' }],
          },
        },
      })

      // 1. Capture element draft, shift with unshift & reverse, edit before and after shifts
      form.batch((d) => {
        const items = d.items.$value
        const alice = items[0]!
        const aliceProfile = alice.profile
        const bob = items.find((r) => r.id === '2')!

        alice.name = 'Alice-v1'
        items.unshift({ id: '0', name: 'Zero', profile: { city: 'GZ' } })
        expect(alice.name).toBe('Alice-v1')
        alice.name = 'Alice-v2'
        aliceProfile.city = 'SZ'

        items.reverse()
        bob.name = 'Bob-v2'
        alice.name = 'Alice-v3'
      })

      expect(form.getSubmitValues().items).toEqual([
        { id: '2', name: 'Bob-v2', profile: { city: 'BJ' } },
        { id: '1', name: 'Alice-v3', profile: { city: 'SZ' } },
        { id: '0', name: 'Zero', profile: { city: 'GZ' } },
      ])

      // 2. Removed element draft drops direct and nested writes without corrupting remaining rows
      form.batch((d) => {
        const items = d.items.$value
        const bob = items[0]!
        const bobProfile = bob.profile
        items.splice(0, 1) // removes Bob; Alice shifts to index 0
        bob.name = 'GHOST'
        bobProfile.city = 'GHOST_CITY'
      })

      expect(form.getSubmitValues().items).toEqual([
        { id: '1', name: 'Alice-v3', profile: { city: 'SZ' } },
        { id: '0', name: 'Zero', profile: { city: 'GZ' } },
      ])

      // 3. Cross-handle shift (`d.items.$value` read separately) and splice + re-push move
      form.batch((d) => {
        const alice = d.items.$value[0]!
        d.items[0].name.$value = 'Alice-v4'
        d.items.$value.reverse()
        alice.profile.city = 'HZ'

        // Splice Alice (now at index 1) and push her back at index 0 via unshift
        d.items.$value.splice(1, 1)
        d.items.$value.unshift(alice)
        alice.name = 'Alice-MovedFront'
      })

      expect(form.getSubmitValues().items).toEqual([
        { id: '1', name: 'Alice-MovedFront', profile: { city: 'HZ' } },
        { id: '0', name: 'Zero', profile: { city: 'GZ' } },
      ])

      // 4. Same element tracking on $componentProps and $enum array drafts
      form.batch((d) => {
        const tags = d.items[0].name.$componentProps.tags as { label: string; active: boolean }[]
        const firstTag = tags[0]!
        firstTag.label = 't0-edited'
        tags.unshift({ label: 'head', active: false })
        firstTag.active = true

        const opts = d.items[0].name.$enum as { label: string; value: string }[]
        const one = opts[0]!
        opts.reverse()
        one.label = 'One-Updated'
      })

      expect(form.binding('items.0.name').componentProps.tags).toEqual([
        { label: 'head', active: false },
        { label: 't0-edited', active: true },
        { label: 't1', active: false },
      ])
      expect(form.binding('items.0.name').options).toEqual([
        { label: 'Two', value: '2' },
        { label: 'One-Updated', value: '1' },
      ])
    },
  )
})
