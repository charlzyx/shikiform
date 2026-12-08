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
                  return undefined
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
                validator: async (_v: unknown, ctx: { signal?: AbortSignal }) => {
                  ctx.signal?.addEventListener('abort', () => { aborted = true })
                  return new Promise<undefined>(() => {})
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

  describe('#32: reactive $submitting, $submitCount, $canSubmit, $touched, and $validating', () => {
    it('runs reaction and watch reading $submitting / $submitCount / $canSubmit during submit()', async () => {
      let releaseSubmit!: () => void
      const gate = new Promise<void>((r) => { releaseSubmit = r })
      const submittingSeen: boolean[] = []
      const submitCountSeen: number[] = []
      const watchSubmitting: boolean[] = []

      const engine = createEngine({
        initialValues: { note: '' },
        effects: [
          defineEffects<{ note: string }>(({ reaction, watch }) => {
            reaction((d) => {
              submittingSeen.push(d.$submitting)
              d.note.$disabled = d.$submitting
            })
            reaction((d) => {
              submitCountSeen.push(d.$submitCount)
            })
            watch((d) => d.$submitting, (d) => {
              watchSubmitting.push(d.$submitting)
            })
          }),
        ],
      })

      expect(submittingSeen).toEqual([false])
      expect(submitCountSeen).toEqual([0])
      expect(engine.binding('note').disabled).toBe(false)

      const p = engine.submit(async () => { await gate })
      await Promise.resolve()
      await Promise.resolve()

      expect(engine.submitting).toBe(true)
      expect(submittingSeen).toContain(true)
      expect(submitCountSeen).toContain(1)
      expect(watchSubmitting).toContain(true)
      expect(engine.binding('note').disabled).toBe(true)

      releaseSubmit()
      await p

      expect(engine.submitting).toBe(false)
      expect(submittingSeen.at(-1)).toBe(false)
      expect(watchSubmitting.at(-1)).toBe(false)
      expect(engine.binding('note').disabled).toBe(false)
    })

    it('updates reaction, watch, and React useWatch for $touched on blur and $validating during async validation', async () => {
      let releaseVal!: () => void
      const valGate = new Promise<void>((r) => { releaseVal = r })
      const touchedSeen: boolean[] = []
      const fieldValidatingSeen: boolean[] = []
      const rootValidatingSeen: boolean[] = []

      const form = createForm({
        initialValues: { email: 'a@b.com', user: 'ada' },
        fields: {
          user: {
            rules: {
              validator: async () => {
                await valGate
                return undefined
              },
            },
          },
        },
        effects: [
          defineEffects<{ email: string; user: string }>(({ reaction }) => {
            reaction((d) => { touchedSeen.push(d.email.$touched) })
            reaction((d) => { fieldValidatingSeen.push(d.user.$validating) })
            reaction((d) => { rootValidatingSeen.push(d.$validating) })
          }),
        ],
      })

      function Probe() {
        const touched = useWatch((d) => d.email.$touched)
        const fieldValidating = useWatch((d) => d.user.$validating)
        const rootValidating = useWatch((d) => d.$validating)
        return (
          <div data-testid="probe">
            {String(touched)}/{String(fieldValidating)}/{String(rootValidating)}
          </div>
        )
      }

      const view = render(
        <Form form={form}>
          <Field name="email" component={[Input]} />
          <Probe />
        </Form>,
      )

      expect(view.getByTestId('probe').textContent).toBe('false/false/false')

      // Blur email -> $touched updates immediately in both reaction and isolated useWatch
      const input = view.container.querySelector('input')!
      act(() => { input.focus(); input.blur() })
      expect(touchedSeen).toEqual([false, true])
      expect(view.getByTestId('probe').textContent).toBe('true/false/false')

      // Start async validation -> both field $validating and root $validating flip to true
      let validatePromise!: Promise<unknown>
      act(() => { validatePromise = form.validate() })
      await act(async () => { await Promise.resolve() })
      expect(fieldValidatingSeen).toEqual([false, true])
      expect(rootValidatingSeen).toEqual([false, true])
      expect(view.getByTestId('probe').textContent).toBe('true/true/true')

      // Finish async validation -> both flip back to false
      await act(async () => {
        releaseVal()
        await validatePromise
      })
      expect(fieldValidatingSeen).toEqual([false, true, false])
      expect(rootValidatingSeen).toEqual([false, true, false])
      expect(view.getByTestId('probe').textContent).toBe('true/false/false')
    })
  })

  describe('#14: runPass batches sync field validation flushes instead of flushing per failing field', () => {
    it('broadcasts meta O(1) times and settles 2000 failing fields in linear time', async () => {
      const count = 2000
      const initialValues: Record<string, string> = {}
      const fields: Record<string, { required: boolean }> = {}
      for (let i = 0; i < count; i++) {
        initialValues[`f${i}`] = ''
        fields[`f${i}`] = { required: true }
      }
      const reactionCalls = vi.fn()
      const form = createForm({
        initialValues,
        fields,
        effects: [
          defineEffects<Record<string, string>>(({ reaction }) => {
            reaction((d) => {
              reactionCalls(d.$errors.length)
            })
          }),
        ],
      })
      reactionCalls.mockClear()

      let metaCalls = 0
      form.subscribeMeta(() => {
        metaCalls++
        void form.canSubmit
      })

      const t0 = performance.now()
      const errors = await form.validate().catch((e) => e)
      const ms = performance.now() - t0

      expect(Array.isArray(errors)).toBe(true)
      expect(errors).toHaveLength(count)
      expect(form.canSubmit).toBe(false)
      // Start of pass (validating=true) + end of pass (validating=false & errors settled), NOT count + 2
      expect(metaCalls).toBeLessThanOrEqual(3)
      // Reaction observing d.$errors ran once for the whole batch, not once per failing field
      expect(reactionCalls).toHaveBeenCalledTimes(1)
      expect(reactionCalls).toHaveBeenLastCalledWith(count)
      expect(ms).toBeLessThan(200)
    })
  })
})
