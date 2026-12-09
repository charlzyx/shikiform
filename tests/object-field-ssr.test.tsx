// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createForm, defineEffects, Field, Form, ObjectField, UI, useField } from '@shikiform/react'
import { Input } from './fixtures/native-kit'

afterEach(cleanup)

async function hydrateAndVerify(tree: React.ReactElement, assertAfterHydrate: (host: HTMLElement) => void | Promise<void>) {
  const host = document.createElement('div')
  const html = renderToString(tree)
  host.innerHTML = html
  document.body.append(host)
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const onRecoverableError = vi.fn()
  let root: Root | undefined
  try {
    await act(async () => {
      root = hydrateRoot(host, tree, { onRecoverableError })
    })
    expect(onRecoverableError).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    await assertAfterHydrate(host)
  } finally {
    if (root) act(() => root!.unmount())
    host.remove()
    error.mockRestore()
  }
  return html
}

describe('<ObjectField> JSX flags in SSR and hydration (#44-8)', () => {
  it('propagates visible={false} in renderToString and hydrates without warnings', async () => {
    const makeTree = () => {
      const form = createForm({ initialValues: { address: { city: 'Shanghai', zip: '200000' } } })
      return (
        <Form form={form} id="ssr-vis">
          <ObjectField name="address" visible={false}>
            <Field name="city" component={[Input]} />
            <Field name="zip" visible={true} component={[Input]} />
          </ObjectField>
        </Form>
      )
    }

    const html = renderToString(makeTree())
    expect(html).not.toContain('Shanghai')
    expect(html).toContain('200000')

    await hydrateAndVerify(makeTree(), (host) => {
      const inputs = [...host.querySelectorAll('input')]
      expect(inputs).toHaveLength(1)
      expect(inputs[0]!.value).toBe('200000')
    })
  })

  it('propagates disabled and readOnly (including nested opt-out and <UI> / <Field ui>) in SSR and hydration', async () => {
    function ReadOnlyProbe() {
      const f = useField<string>()
      return <span data-probe={f.path}>{`${f.disabled}:${f.readOnly}:${f.value}`}</span>
    }

    const makeTree = () => {
      const form = createForm({
        initialValues: {
          a: {
            x: '1',
            b: { y: '2' },
          },
          ro: { note: 'locked' },
        },
      })
      return (
        <Form form={form} id="ssr-flags">
          <ObjectField name="a" disabled={true}>
            <Field name="x" component={[Input]} />
            <Field name="x" ui="echo">
              {(f) => <output data-echo>{String(f.disabled)}</output>}
            </Field>
            <UI name="tip">{(ui) => <em data-tip>{String(ui.disabled)}</em>}</UI>
            <ObjectField name="b" disabled={false}>
              <Field name="y" component={[Input]} />
            </ObjectField>
          </ObjectField>
          <ObjectField name="ro" readOnly={true}>
            <Field name="note" component={[ReadOnlyProbe]} />
          </ObjectField>
        </Form>
      )
    }

    const html = renderToString(makeTree())
    expect(html).toContain('disabled=""')
    expect(html).toContain('<output data-echo="true">true</output>')
    expect(html).toContain('<em data-tip="true">true</em>')
    expect(html).toContain('false:true:locked')

    await hydrateAndVerify(makeTree(), (host) => {
      const inputs = [...host.querySelectorAll('input')]
      expect(inputs).toHaveLength(2)
      expect(inputs[0]!.disabled).toBe(true)
      expect(inputs[1]!.disabled).toBe(false)
      expect(host.querySelector('[data-probe="ro.note"]')?.textContent).toBe('false:true:locked')
    })
  })

  it('respects reaction override, child fields declaration, and omit inheritance in SSR and hydration', async () => {
    const form = createForm({
      initialValues: {
        show: false,
        address: { city: 'Shanghai', declaredVisible: 'Beijing' },
        secret: { token: 't1' },
      },
      fields: {
        'address.declaredVisible': { visible: true },
      },
      effects: [
        defineEffects<{ show: boolean; address: { city: string; declaredVisible: string }; secret: { token: string } }>(
          ({ reaction }) => {
            reaction((d) => {
              d.address.$visible = d.show.$value ? true : undefined
            })
          },
        ),
      ],
    })

    let omitFlag: boolean | undefined
    const tree = (
      <Form form={form} id="ssr-precedence">
        <ObjectField name="address" visible={false}>
          <Field name="city" component={[Input]} />
          <Field name="declaredVisible" component={[Input]} />
        </ObjectField>
        <ObjectField name="secret" omit={true}>
          <Field name="token" omit={false}>
            {(f) => {
              omitFlag = f.omit
              return <span>{String(f.omit)}</span>
            }}
          </Field>
        </ObjectField>
      </Form>
    )

    const html = renderToString(tree)
    expect(html).not.toContain('Shanghai')
    expect(html).toContain('Beijing')
    expect(omitFlag).toBe(true)

    await hydrateAndVerify(tree, async (host) => {
      expect(host.querySelector('input[value="Shanghai"]')).toBeNull()
      expect(host.querySelector('input[value="Beijing"]')).not.toBeNull()

      // Reaction overriding <ObjectField visible={false}> to true after hydration must work!
      act(() => form.setValue('show', true))
      expect(host.querySelector('input[value="Shanghai"]')).not.toBeNull()
    })
  })

  it('isolates nested <Form> from enclosing <ObjectField> JSX flags in SSR', () => {
    const outerForm = createForm({ initialValues: { address: { city: 'Shanghai' } } })
    const innerForm = createForm({ initialValues: { address: { city: 'Tokyo' } } })

    const html = renderToString(
      <Form form={outerForm} id="ssr-outer">
        <ObjectField name="address" visible={false} disabled={true}>
          <Field name="city" component={[Input]} />
          <Form form={innerForm} id="ssr-inner">
            <ObjectField name="address">
              <Field name="city" component={[Input]} />
            </ObjectField>
          </Form>
        </ObjectField>
      </Form>,
    )

    expect(html).not.toContain('Shanghai')
    expect(html).toContain('Tokyo')
    expect(html).not.toContain('disabled')
  })

  it('does not unmount or remount children when ObjectField flags toggle between undefined and boolean', () => {
    let mounts = 0
    const form = createForm({ initialValues: { address: { city: 'Shanghai' } } })

    function StatefulChild() {
      const field = useField('city')
      const [local, setLocal] = useState('kept')
      useEffect(() => {
        mounts++
      }, [])
      return (
        <div>
          <span data-testid="state">{`${local}:${field.disabled}`}</span>
          <button type="button" onClick={() => setLocal('edited')}>edit-local</button>
        </div>
      )
    }

    function App() {
      const [locked, setLocked] = useState(false)
      return (
        <Form form={form}>
          <button type="button" onClick={() => setLocked((v) => !v)}>toggle</button>
          <ObjectField name="address" disabled={locked ? true : undefined}>
            <StatefulChild />
          </ObjectField>
        </Form>
      )
    }

    const view = render(<App />)
    expect(mounts).toBe(1)
    expect(view.getByTestId('state').textContent).toBe('kept:false')

    fireEvent.click(view.getByText('edit-local'))
    expect(view.getByTestId('state').textContent).toBe('edited:false')

    fireEvent.click(view.getByText('toggle'))
    expect(mounts).toBe(1)
    expect(view.getByTestId('state').textContent).toBe('edited:true')

    fireEvent.click(view.getByText('toggle'))
    expect(mounts).toBe(1)
    expect(view.getByTestId('state').textContent).toBe('edited:false')
  })
})
