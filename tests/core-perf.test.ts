import { describe, expect, it, vi } from 'vitest'
import { createForm, EnumSource } from '@shikiform/core'
import { createEngine } from '@shikiform/core/internal'
import { WriteJournal } from '../packages/core/src/effects/write-buffer'
import { submitValueAt } from '../packages/core/src/engine/submit-values'

describe('core performance & memory regressions', () => {
  describe('#15 submitValueAt linear scaling & edge cases', () => {
    it('strips many omitted fields on a large flat form in a single linear pass', () => {
      const n = 200
      const omitCount = 100
      let probeReads = 0
      const raw: Record<string, string> = {}
      const omitted = new Set<string>()
      for (let i = 0; i < n - 1; i++) {
        raw[`f${i}`] = `v${i}`
        if (i < omitCount) omitted.add(`f${i}`)
      }
      Object.defineProperty(raw, `f${n - 1}`, {
        enumerable: true,
        configurable: true,
        get() {
          probeReads++
          return `v${n - 1}`
        },
      })
      const source = {
        fields: { keys: () => [...omitted] },
        own: (path: string, name: 'omit') => (name === 'omit' && omitted.has(path) ? true : undefined),
      }

      const submit = submitValueAt(raw, source) as Record<string, string>

      expect(Object.keys(submit)).toHaveLength(n - omitCount)
      expect('f0' in submit).toBe(false)
      expect(submit[`f${omitCount}`]).toBe(`v${omitCount}`)
      expect(submit[`f${n - 1}`]).toBe(`v${n - 1}`)
      // O(N*K) deleteAt loop re-copies the root object K times (reading non-omitted keys K+1 times);
      // single-pass stripCopy reads each retained property exactly once.
      expect(probeReads).toBe(1)
    })

    it('preserves shared references without cross-omitting, cyclic refs, and sparse array holes', () => {
      const shared = { keep: 1, secret: 2 }
      const cyclic: any = { ok: true, drop: 'no' }
      cyclic.self = cyclic
      const sparse: any[] = ['a', , 'c', 'd'] // eslint-disable-line no-sparse-arrays
      const form = createForm<any>({
        initialValues: { x: shared, y: shared, cyclic, sparse },
        fields: {
          'x.secret': { omit: true },
          'cyclic.drop': { omit: true },
          'sparse.0': { omit: true },
          'sparse.1': { omit: true },
        },
      })

      const out = form.getSubmitValues()
      expect(out.x).toEqual({ keep: 1 })
      expect(out.y).toEqual({ keep: 1, secret: 2 })
      expect(out.cyclic.ok).toBe(true)
      expect('drop' in out.cyclic).toBe(false)
      expect(out.cyclic.self).toBe(out.cyclic)
      expect(out.sparse).toHaveLength(3)
      expect(0 in out.sparse).toBe(false)
      expect(out.sparse[1]).toBe('c')
      expect(out.sparse[2]).toBe('d')
    })
  })

  describe('#16-7 WriteJournal.stageState O(1) dedupe index', () => {
    it('dedupes thousands of distinct state keys in O(1) per write via Map index', () => {
      const n = 500
      const journal = new WriteJournal([])
      let keyReads = 0
      journal.batchLayer(() => {
        for (let i = 0; i < n; i++) {
          const name = `f${i}:disabled`
          journal.stageState({
            get key() {
              keyReads++
              return name
            },
            apply: () => true,
          }, false)
        }
      })
      // Reverse linear scan reads earlier.key N*(N-1)/2 = 124,750 times; Map index is O(N).
      expect(keyReads).toBeLessThanOrEqual(n * 4)
      expect(journal.takeBatch().writes).toHaveLength(n)
    })

    it('preserves UI patch ordering, nested batch rollback, and structural barriers', () => {
      const form = createEngine<any>({
        initialValues: {
          a: '',
          rows: [{ name: 'r0' }, { name: 'r1' }],
        },
      })

      form.batch((d) => {
        d.a.$componentProps.style = { color: 'red' }
        d.a.$componentProps = { title: 'fresh', style: { color: 'blue' } }
        d.a.$componentProps.style = { color: 'green' }
        expect(() => {
          form.batch((inner) => {
            inner.a.$disabled = true
            inner.a.$componentProps.title = 'rolled-back'
            throw new Error('rollback')
          })
        }).toThrow('rollback')
        d.a.$disabled = false
      })

      expect(form.query('a').$disabled).toBe(false)
      expect(form.query('a').$componentProps).toEqual({ title: 'fresh', style: { color: 'green' } })

      // Structural barrier: state write before and after reorder must not collapse across the barrier.
      form.batch((d) => {
        d.rows[0].name.$disabled = true
        d.rows.$value.reverse()
        d.rows[0].name.$disabled = false
      })
      // Row originally at 0 moved to 1 (disabled=true), row now at 0 got disabled=false.
      expect(form.query('rows.1.name').$disabled).toBe(true)
      expect(form.query('rows.0.name').$disabled).toBe(false)

      // Alternating repeated UI patches compact tombstones without losing ordering.
      form.batch((d) => {
        for (let i = 0; i < 200; i++) {
          d.a.$componentProps.x = i
          d.a.$componentProps.y = i * 2
        }
      })
      expect(form.query('a').$componentProps).toMatchObject({ x: 199, y: 398 })
    })
  })

  describe('#16-6 Declarations.applyTemplates incremental scaling & semantics', () => {
    it('grows an array sequentially with item templates in linear time without re-running rules on existing rows', () => {
      const count = 200
      const engine = createEngine<any>({
        initialValues: { rows: [] },
        fields: {
          'rows.*.name': { required: true },
          'rows.*.price': { rules: { min: 0 } },
        },
      })
      const setRulesSpy = vi.spyOn((engine as any).validator, 'setRules')

      for (let i = 0; i < count; i++) {
        engine.pushArray('rows', { id: `r${i}`, name: `n${i}`, price: i })
      }

      expect(engine.query('rows.0.name').$required).toBe(true)
      expect(engine.query(`rows.${count - 1}.name`).$required).toBe(true)
      expect(engine.query(`rows.${count - 1}.price`).$rules).toEqual([{ min: 0 }])
      // Before fix: setRules ran N*(N+1)/2 = 20,100 times. Incremental runs exactly N = 200 times.
      expect(setRulesSpy).toHaveBeenCalledTimes(count)
    })

    it('keeps template rules/flags correct across insert, replace, move, remove, shrink, and re-registration', async () => {
      const engine = createEngine<any>({
        initialValues: {
          rows: [
            { id: 'r0', name: '', price: -1 },
            { id: 'r1', name: 'ok', price: 5 },
          ],
          groups: [
            { items: [{ label: '' }] },
          ],
        },
        fields: {
          'rows.*.name': { required: true },
          'rows.*.price': { rules: { min: 0 } },
          'rows.0.name': { visible: false },
          'groups.*.items.*.label': { required: true },
        },
      })

      // Insert at index 0 shifts r0 -> 1, r1 -> 2; new index 0 must get template rules + exact declaration on path rows.0.name.
      engine.insertArray('rows', 0, { id: 'rNew', name: '', price: -2 })
      expect(engine.query('rows.0.name').$required).toBe(true)
      expect(engine.query('rows.0.name').$visible).toBe(false)
      expect(engine.query('rows.1.name').$visible).toBe(true)
      expect(engine.query('rows.1.name').$required).toBe(true)
      expect(engine.query('rows.0.price').$rules).toEqual([{ min: 0 }])

      // Replace index 1 drops old model and must re-apply templates.
      engine.replaceArray('rows', 1, { id: 'rRep', name: '', price: -3 })
      expect(engine.query('rows.1.name').$required).toBe(true)
      expect(engine.query('rows.1.price').$rules).toEqual([{ min: 0 }])

      // Move index 0 -> 2 keeps template rules on all rows and exact declaration on rows.0.name.
      engine.moveArray('rows', 0, 2)
      expect(engine.query('rows.0.name').$visible).toBe(false)
      expect(engine.query('rows.2.name').$visible).toBe(true)
      expect(engine.query('rows.2.name').$required).toBe(true)

      // Shrink via setValue drops stale template fields.
      engine.setValue('rows', [{ id: 'only', name: 'valid', price: 1 }])
      await expect(engine.validate('rows')).resolves.toEqual([{ id: 'only', name: 'valid', price: 1 }])

      // Nested multi-wildcard template stays active and drops when shrunk.
      expect(engine.query('groups.0.items.0.label').$required).toBe(true)
      engine.pushArray('groups.0.items', { label: '' })
      expect(engine.query('groups.0.items.1.label').$required).toBe(true)
      engine.setValue('groups', [])
      await expect(engine.validate('groups')).resolves.toEqual([])

      // Re-registering template updates existing rows.
      engine.registerField('rows.*.price', { rules: { min: 10 } })
      expect(engine.query('rows.0.price').$rules).toEqual([{ min: 10 }])
    })
  })

  describe('#16-8 bounded caches & dynamic key cleanup', () => {
    it('evicts expired EnumSource.cache entries and caps cache size with LRU', async () => {
      const src = EnumSource.from(async (q: string) => [{ label: q, value: q }], { staleTime: 5 })
      const ac = new AbortController()
      for (let i = 0; i < 100; i++) await src.load(`q_${i}`, ac.signal)
      expect((src as any).cache.size).toBe(100)

      await new Promise((r) => setTimeout(r, 15))
      for (let i = 0; i < 100; i++) expect(src.cached(`q_${i}`)).toBeUndefined()
      expect((src as any).cache.size).toBe(0)

      // Without staleTime, cache stays bounded and preserves most-recently-used entries.
      const bounded = EnumSource.from(async (q: string) => [{ label: q, value: q }])
      for (let i = 0; i < 800; i++) await bounded.load(`k_${i}`, ac.signal)
      expect((bounded as any).cache.size).toBeLessThanOrEqual(500)
      expect(bounded.cached('k_799')).toEqual([{ label: 'k_799', value: 'k_799' }])
      expect(bounded.cached('k_0')).toBeUndefined()
    })

    it('reclaims FieldStore.fields and Notifier version maps when dynamic object keys are deleted', () => {
      const engine = createEngine<any>({
        initialValues: { extra: {} },
        fields: { 'extra.pinned': { title: 'Pinned' } },
      })

      for (let i = 0; i < 500; i++) {
        engine.setValue(`extra.k${i}`, i)
        engine.batch((d) => { delete d.extra.$value[`k${i}`] })
      }

      // Only root '' and declared 'extra.pinned' remain in store.fields.
      expect((engine as any).store.fields.size).toBeLessThanOrEqual(5)
      expect((engine as any).notifier.pathVersion.size).toBeLessThanOrEqual(5)
      expect((engine as any).notifier.depVersion.size).toBeLessThanOrEqual(20)

      // Statically declared field stays mounted even if its value is deleted.
      engine.setValue('extra.pinned', 'hello')
      engine.batch((d) => { delete d.extra.$value.pinned })
      expect((engine as any).store.fields.has('extra.pinned')).toBe(true)
      expect(engine.binding('extra.pinned').title).toBe('Pinned')
    })

    it('reclaims Notifier versions when array rows are removed after growing', () => {
      const engine = createEngine<any>({
        initialValues: { rows: [] },
        fields: { 'rows.*.name': { required: true } },
      })
      for (let i = 0; i < 100; i++) {
        engine.pushArray('rows', { id: `r${i}`, name: `n${i}` })
        engine.setValue(`rows.${i}.name`, `edited_${i}`)
      }
      for (let i = 99; i >= 0; i--) {
        engine.removeArray('rows', i)
      }
      expect((engine as any).store.fields.size).toBeLessThanOrEqual(5)
      expect((engine as any).notifier.pathVersion.size).toBeLessThanOrEqual(5)
      expect((engine as any).notifier.depVersion.size).toBeLessThanOrEqual(20)
    })
  })

  describe('#16-11 single-field edit avoids full-table scans', () => {
    it('short-circuits clearExternalAround and caches skipPaths/formDirty on single-field edits', () => {
      const n = 500
      const initialValues: Record<string, string> = {}
      const fields: Record<string, { omit?: boolean }> = {}
      for (let i = 0; i < n; i++) {
        initialValues[`f${i}`] = `v${i}`
        fields[`f${i}`] = i === 0 ? { omit: true } : {}
      }
      const engine = createEngine<Record<string, string>>({ initialValues, fields })
      // Trigger initial dirty baseline.
      expect(engine.dirty).toBe(false)

      const storeFields = (engine as any).store.fields as Map<string, unknown>
      let mapIterCalls = 0
      const origIter = storeFields[Symbol.iterator].bind(storeFields)
      storeFields[Symbol.iterator] = function () {
        mapIterCalls++
        return origIter()
      }

      // Single-field edits with 0 external errors must NOT scan store.fields at all.
      engine.setValue('f499', 'edited')
      expect(engine.dirty).toBe(true)
      engine.setValue('f499', 'edited2')
      expect(engine.dirty).toBe(true)
      engine.setValue('f499', 'v499')
      expect(engine.dirty).toBe(false)
      // Editing an omitted field stays clean without scanning store.fields.
      engine.setValue('f0', 'omitted-change')
      expect(engine.dirty).toBe(false)

      expect(mapIterCalls).toBe(0)

      // External errors still clear accurately and re-enable short-circuit once cleared.
      engine.setErrors({ f1: 'server error' })
      expect(engine.errors).toEqual([{ path: 'f1', messages: ['server error'] }])
      engine.setValue('f1', 'fixed')
      expect(engine.errors).toEqual([])
      const callsAfterClear = mapIterCalls
      engine.setValue('f2', 'next')
      expect(mapIterCalls).toBe(callsAfterClear)
    })

    it('keeps formDirty accurate when omit/computed flags change dynamically', () => {
      const engine = createEngine<{ a: string; b: string; nested: { x: string; secret: string } }>({
        initialValues: { a: '1', b: '2', nested: { x: 'nx', secret: 's' } },
        fields: { 'nested.secret': { omit: true } },
      })

      engine.setValue('nested.secret', 'changed')
      expect(engine.dirty).toBe(false)

      engine.setValue('nested.x', 'nx2')
      expect(engine.dirty).toBe(true)
      engine.setValue('nested.x', 'nx')
      expect(engine.dirty).toBe(false)

      engine.setValue('a', 'changed-a')
      expect(engine.dirty).toBe(true)
      engine.batch((d) => { d.a.$omit = true })
      expect(engine.dirty).toBe(false)
      engine.batch((d) => { d.a.$omit = false })
      expect(engine.dirty).toBe(true)
      engine.reset()
      expect(engine.dirty).toBe(false)
    })
  })
})
