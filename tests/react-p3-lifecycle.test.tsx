// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { startTransition, Suspense, useState } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { engineOf } from '@shikiform/core/internal'
import {
  ArrayField,
  createForm,
  EnumSource,
  Field,
  Form,
  TreeField,
  useShadowForm,
  useTreeField,
} from '@shikiform/react'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useShadowForm.confirm disposes shadow engine on close (#44-12)', () => {
  it('aborts in-flight EnumSource load and calls engine.dispose() when confirm closes', async () => {
    let loaderStarted = false
    let enumAborted = false
    const CityEnum = EnumSource.from((_params: { q: string }, { signal }) => {
      loaderStarted = true
      return new Promise<{ label: string; value: string }[]>(() => {
        signal.addEventListener('abort', () => {
          enumAborted = true
        })
      })
    })

    const { result } = renderHook(() =>
      useShadowForm<{ name: string; city: string }>({
        initialValues: { name: 'Ada', city: '' },
        fields: {
          city: { enum: CityEnum.with({ q: 'a' }) },
        },
      }),
    )

    await act(async () => {
      await result.current.open()
    })
    const activeEngine = engineOf(result.current.form)
    const disposeSpy = vi.spyOn(activeEngine, 'dispose')
    expect(result.current.visible).toBe(true)
    expect(loaderStarted).toBe(true)
    expect(enumAborted).toBe(false)

    await act(async () => {
      const outcome = await result.current.confirm()
      expect(outcome).toEqual({ ok: true, values: { name: 'Ada', city: '' } })
    })

    expect(result.current.visible).toBe(false)
    expect(disposeSpy).toHaveBeenCalledTimes(1)
    expect(enumAborted).toBe(true)
  })
})

describe('useArrayAt / useTreeAt register in commit phase (#44-12)', () => {
  it('suspended transition rendering <ArrayField rowKey> does not pollute committed array registration', async () => {
    const form = createForm({
      initialValues: {
        rows: [
          { id: 'id-1', uid: 'u-1', name: 'A' },
          { id: 'id-2', uid: 'u-2', name: 'B' },
        ],
      },
    })
    let release!: () => void
    let ready = false
    const pending = new Promise<void>((resolve) => {
      release = () => {
        ready = true
        resolve()
      }
    })

    function ArrayView({ mode }: { mode: 'id' | 'uid' }) {
      const rowKey = mode === 'id' ? 'id' : 'uid'
      return (
        <ArrayField name="rows" rowKey={rowKey}>
          {(row) => {
            if (mode === 'uid' && !ready) throw pending
            return <span data-testid={`row-${row.index}`}>{row.key}</span>
          }}
        </ArrayField>
      )
    }

    function App() {
      const [mode, setMode] = useState<'id' | 'uid'>('id')
      return (
        <Form form={form}>
          <button type="button" onClick={() => startTransition(() => setMode('uid'))}>switch</button>
          <Suspense fallback="loading">
            <ArrayView mode={mode} />
          </Suspense>
        </Form>
      )
    }

    const view = render(<App />)
    expect(engineOf(form).structureKeys('rows').map((k) => k.key)).toEqual(['id-1', 'id-2'])

    await act(async () => {
      fireEvent.click(view.getByText('switch'))
    })
    // Still committed on 'id' mode; suspended 'uid' render must not overwrite array rowKey registration.
    expect(view.getByTestId('row-0').textContent).toBe('id-1')
    expect(engineOf(form).structureKeys('rows').map((k) => k.key)).toEqual(['id-1', 'id-2'])

    // After the transition commits, 'uid' registration takes effect.
    await act(async () => {
      release()
      await pending
    })
    expect(view.getByTestId('row-0').textContent).toBe('u-1')
    expect(engineOf(form).structureKeys('rows').map((k) => k.key)).toEqual(['u-1', 'u-2'])
  })

  it('suspended transition rendering <TreeField> does not leave uncommitted tree registration', async () => {
    const form = createForm({
      initialValues: {
        menu: [{ id: '1', title: 'Root' }],
        altMenu: [{ uid: 'x1', title: 'Alt', items: [{ uid: 'x2', title: 'Child' }] }],
      },
    })
    let release!: () => void
    let ready = false
    const pending = new Promise<void>((resolve) => {
      release = () => {
        ready = true
        resolve()
      }
    })

    function TreeView({ showAlt }: { showAlt: boolean }) {
      if (!showAlt) {
        return (
          <TreeField name="menu">
            {(node) => <div data-testid="main-node">{node.key}{node.children}</div>}
          </TreeField>
        )
      }
      return (
        <TreeField name="altMenu" childrenKey="items" rowKey="uid">
          {(node) => {
            if (!ready) throw pending
            return <div data-testid="alt-node">{node.key}{node.children}</div>
          }}
        </TreeField>
      )
    }

    function App() {
      const [showAlt, setShowAlt] = useState(false)
      return (
        <Form form={form}>
          <button type="button" onClick={() => startTransition(() => setShowAlt(true))}>switch</button>
          <Suspense fallback="loading">
            <TreeView showAlt={showAlt} />
          </Suspense>
        </Form>
      )
    }

    const view = render(<App />)
    expect(engineOf(form).treeRoot('menu.0')).toBe('menu')
    expect(engineOf(form).treeRoot('altMenu.0')).toBeUndefined()

    await act(async () => {
      fireEvent.click(view.getByText('switch'))
    })
    // Still committed on 'menu'; suspended 'altMenu' must not be registered on the engine.
    expect(view.getByTestId('main-node').textContent).toBe('1')
    expect(engineOf(form).treeRoot('altMenu.0')).toBeUndefined()

    // Once committed, 'altMenu' is registered with its custom keys.
    await act(async () => {
      release()
      await pending
    })
    expect(engineOf(form).treeRoot('altMenu.0')).toBe('altMenu')
    expect(engineOf(form).treeConfig('altMenu')).toMatchObject({ childrenKey: 'items', rowKey: 'uid' })
  })

  it('renders <ArrayField rowKey> and <TreeField childrenKey/rowKey> accurately during SSR without render-time registration', () => {
    const form = createForm({
      initialValues: {
        rows: [{ uid: 'r1', name: 'Row 1' }],
        tree: [{ uid: 't1', title: 'Top', items: [{ uid: 't2', title: 'Sub' }] }],
      },
    })

    function NodeLabel() {
      const { record, pos } = useTreeField<{ title: string }>()
      return <span data-pos={pos.join('.')}>{record.title}</span>
    }

    const html = renderToString(
      <Form form={form} id="ssr-struct">
        <ArrayField name="rows" rowKey="uid">
          {(row) => (
            <div data-key={row.key}>
              <Field name="name">{(f) => <em>{String(f.value)}</em>}</Field>
            </div>
          )}
        </ArrayField>
        <TreeField name="tree" childrenKey="items" rowKey="uid">
          {(node) => (
            <div data-tkey={node.key}>
              <NodeLabel />
              {node.children}
            </div>
          )}
        </TreeField>
      </Form>,
    )

    expect(html).toContain('data-key="r1"')
    expect(html).toContain('<em>Row 1</em>')
    expect(html).toContain('data-tkey="t1"')
    expect(html).toContain('data-tkey="t2"')
    expect(html).toContain('data-pos="0.0">Sub</span>')
    // Render did not mutate engine's tree registration map during SSR.
    expect(engineOf(form).treeRoot('tree.0')).toBeUndefined()
  })
})
