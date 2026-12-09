// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { startTransition, Suspense, useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { createForm, Form, useField } from '@shikiform/react'

afterEach(cleanup)

describe('useField stabilizeJsxRules concurrent safety (#44-9)', () => {
  it('does not pollute committed validator closure during a suspended startTransition, and updates after commit', async () => {
    const form = createForm({ initialValues: { code: 'A' } })
    let release!: () => void
    let ready = false
    const pending = new Promise<void>((resolve) => {
      release = () => {
        ready = true
        resolve()
      }
    })

    function GuardedField({ expected }: { expected: 'A' | 'B' }) {
      const field = useField('code', {
        rules: { validator: (v) => (v === expected ? undefined : `expected ${expected}`) },
      })
      if (expected === 'B' && !ready) throw pending
      return <span data-testid="code">{field.value}</span>
    }

    function App() {
      const [expected, setExpected] = useState<'A' | 'B'>('A')
      return (
        <Form form={form}>
          <button type="button" onClick={() => startTransition(() => setExpected('B'))}>switch</button>
          <Suspense fallback="loading">
            <GuardedField expected={expected} />
          </Suspense>
        </Form>
      )
    }

    const view = render(<App />)
    // Start a transition to 'B' that suspends — committed UI stays on 'A'.
    await act(async () => {
      fireEvent.click(view.getByText('switch'))
    })
    expect(view.getByTestId('code').textContent).toBe('A')

    // Committed validator must still expect 'A', NOT uncommitted 'B'.
    await expect(form.validate()).resolves.toEqual({ code: 'A' })

    // Once the transition resolves and commits, the 'B' validator takes effect.
    await act(async () => {
      release()
      await pending
    })
    await expect(form.validate()).rejects.toMatchObject([{ path: 'code', messages: ['expected B'] }])
  })

  it('keeps wrapper identity across committed re-renders so in-flight async validation is not aborted', async () => {
    const form = createForm({
      initialValues: { code: 'A' },
      validateTrigger: ['onChange'],
    })
    let aborted = false
    let resolveCheck!: (res?: string) => void

    function AsyncField({ tick }: { tick: number }) {
      const field = useField('code', {
        rules: {
          validator: (_v, ctx) => {
            ctx.signal?.addEventListener('abort', () => {
              aborted = true
            })
            return new Promise<string | undefined>((resolve) => {
              resolveCheck = resolve
            })
          },
        },
      })
      return <span data-tick={tick}>{String(field.validating)}</span>
    }

    function App() {
      const [tick, setTick] = useState(0)
      return (
        <Form form={form}>
          <button type="button" onClick={() => setTick((t) => t + 1)}>rerender</button>
          <AsyncField tick={tick} />
        </Form>
      )
    }

    const view = render(<App />)
    act(() => form.setValue('code', 'B'))
    expect(aborted).toBe(false)

    // Unrelated re-render creates a new inline validator closure — must NOT abort the in-flight check.
    fireEvent.click(view.getByText('rerender'))
    expect(aborted).toBe(false)

    await act(async () => {
      resolveCheck(undefined)
    })
    expect(aborted).toBe(false)
  })
})
