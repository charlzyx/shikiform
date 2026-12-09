import { describe, expect, it } from 'vitest'
import { createForm } from '@shikiform/core'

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
})
