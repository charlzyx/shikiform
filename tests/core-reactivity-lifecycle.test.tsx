// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createForm, defineEffects, Field, Form, useForm, useWatch, type FormInstance } from '@shikiform/react'
import { createEngine } from '../packages/core/src/engine/create'
import { Input } from './fixtures/native-kit'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('core reactivity, scheduling, and lifecycle regressions', () => {
  describe('#34: reset(path) removes keys absent from initialValues', () => {
    it('clears dirty and omits key from submit values when path was absent in initialValues', () => {
      const form = createForm<{ name?: string; user?: { bio?: string } }>({})
      expect(form.dirty).toBe(false)

      form.setValue('name', 'Ada')
      expect(form.dirty).toBe(true)
      form.reset('name')
      expect(form.dirty).toBe(false)
      expect(form.getSubmitValues()).toEqual({})
      expect('name' in form.getSubmitValues()).toBe(false)

      // Resetting an absent key on a clean form keeps it clean
      const clean = createForm<{ ghost?: string }>({})
      clean.reset('ghost')
      expect(clean.dirty).toBe(false)
      expect('ghost' in clean.getSubmitValues()).toBe(false)

      // Explicit `undefined` in initialValues is still preserved as an own key
      const explicit = createForm<{ name: string | undefined }>({ initialValues: { name: undefined } })
      explicit.setValue('name', 'Ada')
      explicit.reset('name')
      expect(explicit.dirty).toBe(false)
      expect('name' in explicit.getSubmitValues()).toBe(true)
      expect(explicit.getSubmitValues()).toEqual({ name: undefined })

      // Works inside batch too
      const batched = createForm<{ a?: string; user: { bio?: string } }>({ initialValues: { user: {} } })
      batched.setValue('user.bio', 'hi')
      batched.batch(() => { batched.reset('user.bio') })
      expect(batched.dirty).toBe(false)
      expect(batched.getSubmitValues()).toEqual({ user: {} })
    })
  })
})
