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

  describe('#33: form.reset() notifies dep subscribers of errors, warnings, touched, edited', () => {
    it('notifies subscribeDep listeners on core engine reset()', async () => {
      const engine = createEngine({
        initialValues: { email: '' },
        fields: {
          email: {
            required: true,
            rules: { validator: () => 'weak', level: 'warning' },
          },
        },
      })
      engine.blur('email')
      engine.setValue('email', 'x')
      engine.setValue('email', '')
      await expect(engine.validate()).rejects.toBeDefined()

      const rootErrors = vi.fn()
      const fieldErrors = vi.fn()
      const rootWarnings = vi.fn()
      const fieldWarnings = vi.fn()
      const touched = vi.fn()
      const edited = vi.fn()
      engine.subscribeDep(':errors', rootErrors)
      engine.subscribeDep('email:errors', fieldErrors)
      engine.subscribeDep(':warnings', rootWarnings)
      engine.subscribeDep('email:warnings', fieldWarnings)
      engine.subscribeDep('email:touched', touched)
      engine.subscribeDep('email:edited', edited)

      engine.reset()

      expect(engine.errors).toEqual([])
      expect(rootErrors).toHaveBeenCalled()
      expect(fieldErrors).toHaveBeenCalled()
      expect(rootWarnings).toHaveBeenCalled()
      expect(fieldWarnings).toHaveBeenCalled()
      expect(touched).toHaveBeenCalled()
      expect(edited).toHaveBeenCalled()
    })

    it('updates React useWatch readers of $errors, $warnings, and $touched on form.reset()', async () => {
      const form = createForm({
        initialValues: { email: '' },
        fields: {
          email: {
            required: true,
            rules: { validator: () => 'soft warning', level: 'warning' },
          },
        },
      })

      function Summary() {
        const allErrors = useWatch((d) => d.$errors)
        const emailErrors = useWatch((d) => d.email.$errors)
        const emailWarnings = useWatch((d) => d.email.$warnings)
        const emailTouched = useWatch((d) => d.email.$touched)
        return (
          <div data-testid="summary">
            {allErrors.length}/{emailErrors.length}/{emailWarnings.length}/{String(emailTouched)}
          </div>
        )
      }

      const view = render(
        <Form form={form}>
          <Summary />
        </Form>,
      )

      await act(async () => {
        await form.validate().catch(() => {})
      })
      expect(view.getByTestId('summary').textContent).toBe('1/1/1/false')

      act(() => { form.reset() })
      expect(view.getByTestId('summary').textContent).toBe('0/0/0/false')
    })
  })

  describe('#38: watch.each dry-run scout buffers and discards writes', () => {
    it('does not execute form.setValue or mutate shared componentProps during init/push scout', () => {
      const sharedStyle = { color: 'blue' }
      let engineRef: ReturnType<typeof createEngine<{ rows: { a: number; b: number; tags: string[] }[]; side: string }>> | undefined
      const engine = createEngine({
        initialValues: {
          rows: [{ a: 1, b: 0, tags: ['x'] }],
          side: 'init',
        },
        fields: {
          'rows.*.b': { componentProps: { style: sharedStyle } },
        },
        effects: [
          defineEffects<{ rows: { a: number; b: number; tags: string[] }[]; side: string }>(({ draft, watch }) => {
            watch.each(draft.rows, (row) => {
              const a = row.a.$value
              ;(row.b.$componentProps as any).style.color = 'red'
              if (!row.tags.$value.includes(`v${a}`)) row.tags.$value.push(`v${a}`)
              if (engineRef) engineRef.setValue('side', `changed-${a}`)
            })
          }),
        ],
      })
      engineRef = engine

      // Init scout must not mutate shared declared style or row arrays
      expect(sharedStyle.color).toBe('blue')
      expect(engine.binding('rows.0.b').componentProps).toEqual({ style: { color: 'blue' } })
      expect(engine.getValue('rows.0.tags')).toEqual(['x'])
      expect(engine.getValue('side')).toBe('init')
      expect(engine.edited).toBe(false)

      // Pushing a new row scouts it without committing form.setValue or mutating declared style
      engine.pushArray('rows', { a: 2, b: 0, tags: ['y'] })
      expect(sharedStyle.color).toBe('blue')
      expect(engine.getValue('side')).toBe('init')
      expect(engine.edited).toBe(false)
      expect(engine.getValue('rows.1.tags')).toEqual(['y'])

      // Real trigger on row 1 applies writes cleanly without mutating sharedStyle
      engine.setValue('rows.1.a', 3)
      expect(sharedStyle.color).toBe('blue')
      expect(engine.binding('rows.1.b').componentProps).toEqual({ style: { color: 'red' } })
      expect(engine.binding('rows.0.b').componentProps).toEqual({ style: { color: 'blue' } })
      expect(engine.getValue('rows.1.tags')).toEqual(['y', 'v3'])
      expect(engine.getValue('side')).toBe('changed-3')
    })
  })

  describe('#40: dynamic-key watch(fn) re-tracks after initial reactions and form.reset()', () => {
    it('follows the key derived during createForm initial flush', () => {
      const seen: number[] = []
      const form = createForm({
        initialValues: { activeKey: 'a' as 'a' | 'b', extra: { a: 1, b: 2 } },
        effects: [
          defineEffects<{ activeKey: 'a' | 'b'; extra: { a: number; b: number } }>(({ reaction, watch }) => {
            reaction((d) => { d.activeKey.$value = 'b' })
            watch((d) => d.extra[d.activeKey.$value].$value, (d) => {
              seen.push(d.extra[d.activeKey.$value].$value)
            })
          }),
        ],
      })

      expect(form.getValue('activeKey')).toBe('b')
      expect(seen).toEqual([])

      // Editing stale inactive key 'a' must NOT trigger
      form.setValue('extra.a', 10)
      expect(seen).toEqual([])

      // Editing active key 'b' MUST trigger
      form.setValue('extra.b', 20)
      expect(seen).toEqual([20])
    })

    it('re-tracks after form.reset() and form.reset(record) backfill', () => {
      const seen: number[] = []
      const form = createForm({
        initialValues: { activeKey: 'a' as 'a' | 'b', extra: { a: 1, b: 2 } },
        effects: [
          defineEffects<{ activeKey: 'a' | 'b'; extra: { a: number; b: number } }>(({ watch }) => {
            watch((d) => d.extra[d.activeKey.$value].$value, (d) => {
              seen.push(d.extra[d.activeKey.$value].$value)
            })
          }),
        ],
      })

      form.setValue('activeKey', 'b')
      expect(seen).toEqual([2])
      seen.length = 0

      // reset() restores activeKey to 'a'
      form.reset()
      expect(seen).toEqual([])
      form.setValue('extra.b', 200)
      expect(seen).toEqual([])
      form.setValue('extra.a', 100)
      expect(seen).toEqual([100])
      seen.length = 0

      // reset(record) switches activeKey to 'b'
      form.reset({ activeKey: 'b', extra: { a: 10, b: 20 } })
      expect(seen).toEqual([])
      form.setValue('extra.a', 11)
      expect(seen).toEqual([])
      form.setValue('extra.b', 22)
      expect(seen).toEqual([22])
    })
  })

  describe('#28: dispose() cancels asyncDebounceMs timers and aborts in-flight validations', () => {
    it('cancels pending asyncDebounceMs validation timer on useForm unmount', async () => {
      vi.useFakeTimers()
      let calls = 0
      let form!: FormInstance<{ name: string }>

      function App() {
        form = useForm({
          initialValues: { name: '' },
          asyncDebounceMs: 100,
          validateTrigger: ['onChange'],
          fields: {
            name: {
              rules: {
                validator: async () => {
                  calls++
                  return true
                },
              },
            },
          },
        })
        return (
          <Form form={form}>
            <Field name="name" component={[Input]} />
          </Form>
        )
      }

      const view = render(<App />)
      act(() => form.setValue('name', 'hello'))
      view.unmount()
      await act(async () => { vi.advanceTimersByTime(150) })
      expect(calls).toBe(0)
    })

    it('aborts in-flight async validator signal on useForm unmount', () => {
      let aborted = false
      let form!: FormInstance<{ name: string }>

      function App() {
        form = useForm({
          initialValues: { name: '' },
          validateTrigger: ['onChange'],
          fields: {
            name: {
              rules: {
                validator: async (_v, ctx) => {
                  ctx.signal?.addEventListener('abort', () => { aborted = true })
                  return new Promise(() => {})
                },
              },
            },
          },
        })
        return (
          <Form form={form}>
            <Field name="name" component={[Input]} />
          </Form>
        )
      }

      const view = render(<App />)
      act(() => form.setValue('name', 'world'))
      expect(aborted).toBe(false)
      view.unmount()
      expect(aborted).toBe(true)
    })
  })
})
