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
})
