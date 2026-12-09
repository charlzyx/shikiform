import { describe, expect, it, vi } from 'vitest'
import { createForm } from '@shikiform/core'
import { createEngine } from '@shikiform/core/internal'

describe('core performance & memory regressions', () => {
  describe('#15 submitValueAt linear scaling & edge cases', () => {
    it('strips many omitted fields on a large flat form in linear time', () => {
      const n = 2000
      const omitCount = 1000
      const initialValues: Record<string, string> = {}
      const fields: Record<string, { omit?: boolean }> = {}
      for (let i = 0; i < n; i++) {
        initialValues[`f${i}`] = `v${i}`
        if (i < omitCount) fields[`f${i}`] = { omit: true }
      }
      const form = createForm({ initialValues, fields })

      const t0 = performance.now()
      const submit = form.getSubmitValues() as Record<string, string>
      const elapsed = performance.now() - t0

      expect(Object.keys(submit)).toHaveLength(n - omitCount)
      expect('f0' in submit).toBe(false)
      expect(submit[`f${omitCount}`]).toBe(`v${omitCount}`)
      expect(submit[`f${n - 1}`]).toBe(`v${n - 1}`)
      // O(N*K) deleteAt loop takes >1000ms for N=2000/K=1000; linear single-pass takes <10ms.
      expect(elapsed).toBeLessThan(100)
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
    it('scales linearly when batch writes thousands of distinct state keys', () => {
      const n = 5000
      const initialValues: Record<string, string> = {}
      for (let i = 0; i < n; i++) initialValues[`f${i}`] = `v${i}`
      const form = createForm<any>({ initialValues })

      const t0 = performance.now()
      form.batch((d) => {
        for (let i = 0; i < n; i++) d[`f${i}`].$disabled = true
      })
      const elapsed = performance.now() - t0

      expect(form.query('f0').$disabled).toBe(true)
      expect(form.query(`f${n - 1}`).$disabled).toBe(true)
      // Linear-scan dedupe takes >200ms for 5000 distinct state writes; Map-indexed takes <40ms.
      expect(elapsed).toBeLessThan(80)
    })

    it('preserves UI patch ordering, nested batch rollback, and structural barriers', () => {
      const form = createForm<any>({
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
      const count = 400
      const engine = createEngine<any>({
        initialValues: { rows: [] },
        fields: {
          'rows.*.name': { required: true },
          'rows.*.price': { rules: { min: 0 } },
        },
      })
      const setRulesSpy = vi.spyOn((engine as any).validator, 'setRules')
      let templateMs = 0
      const decl = (engine as any).declarations
      const origApply = decl.applyItemTemplates.bind(decl)
      decl.applyItemTemplates = () => {
        const t0 = performance.now()
        origApply()
        templateMs += performance.now() - t0
      }

      for (let i = 0; i < count; i++) {
        engine.pushArray('rows', { id: `r${i}`, name: `n${i}`, price: i })
      }

      expect(engine.query('rows.0.name').$required).toBe(true)
      expect(engine.query(`rows.${count - 1}.name`).$required).toBe(true)
      expect(engine.query(`rows.${count - 1}.price`).$rules).toEqual([{ min: 0 }])
      // Before fix: setRules ran N*(N+1)/2 = 80,200 times (~130ms). Incremental runs exactly N = 400 times (~3ms).
      expect(setRulesSpy).toHaveBeenCalledTimes(count)
      expect(templateMs).toBeLessThan(30)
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
})
