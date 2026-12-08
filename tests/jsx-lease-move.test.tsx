// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { engineOf } from '@shikiform/core/internal'
import { ArrayField, Field, Form, TreeField, useArrayField, useField, useForm, useIndex, useTreeField } from '@shikiform/react'
import { Input } from './fixtures/native-kit'
import type { FormInstance } from '@shikiform/react'
import { fieldErrorsOf } from './field-errors'


afterEach(cleanup)

type Node = { id: string; name: string; children: Node[] }
type Values = { menu: Node[] }

function NodeRow() {
  const { pos, record } = useTreeField<Node>()
  const name = useField<Node, 'name'>('name', { required: true }) // a JSX rule, not a template
  return <div>[{record.id} {pos.join(',')} {name.errors[0] ?? 'ok'}]</div>
}

/** arrays example「树：跨层移动」: a node's error follows its id when another node is moved in front of it. */
describe('JSX validation lease across a tree move', () => {
  it('a sibling shifting onto the old path does not release the moved node rules', async () => {
    let form!: FormInstance<Values>
    function App() {
      form = useForm<Values>({
        initialValues: {
          menu: [
            { id: 'file', name: '文件', children: [{ id: 'new', name: '', children: [] }, { id: 'open', name: '打开', children: [] }] },
            { id: 'edit', name: '编辑', children: [{ id: 'undo', name: '撤销', children: [] }] },
          ],
        },
      })
      return (
        <Form form={form}>
          <TreeField name="menu" rowKey="id">
            {(node) => (
              <>
                <NodeRow />
                {node.children}
              </>
            )}
          </TreeField>
        </Form>
      )
    }
    const view = render(<App />)
    await act(async () => { await fieldErrorsOf(form.validate()) })
    expect(view.container.textContent).toContain('[new 0,0 必填]')
    await act(async () => { engineOf(form).moveTree('menu', [1, 0], [0, 0]) })
    expect(view.container.textContent).toContain('[undo 0,0 ok][new 0,1 必填][open 0,2 ok]')
    expect(form.errors.map((error: { path: string }) => error.path)).toEqual(['menu.0.children.1.name'])
    // the rule is still leased: fixing and clearing the name re-validates as required
    await act(async () => { await fieldErrorsOf(form.validate()) })
    expect(form.errors.map((error: { path: string }) => error.path)).toEqual(['menu.0.children.1.name'])
  })

  it('releases conditional JSX required, readOnly, and enum leases when a row moves and drops those props', () => {
    let form!: FormInstance<{ items: Array<{ id: string; name: string }> }>
    let arrayHandle!: ReturnType<typeof useArrayField>

    function Row() {
      const index = useIndex()
      return (
        <Field
          name="name"
          required={index === 0 ? true : undefined}
          readOnly={index === 0 ? true : undefined}
          enum={index === 0 ? ['only-first'] : undefined}
          component={[Input]}
        />
      )
    }

    function Controls() {
      arrayHandle = useArrayField()
      return null
    }

    function App() {
      form = useForm({
        initialValues: {
          items: [
            { id: 'r1', name: '' },
            { id: 'r2', name: '' },
          ],
        },
      })
      return (
        <Form form={form}>
          <ArrayField name="items" rowKey="id">
            {() => (
              <div>
                <Controls />
                <Row />
              </div>
            )}
          </ArrayField>
        </Form>
      )
    }

    render(<App />)
    act(() => arrayHandle.move(0, 1))

    let r1ReadOnly = true
    let r1Required = true
    let r1Enum: readonly unknown[] = ['stale']
    let r2ReadOnly = false
    let r2Required = false
    let r2Enum: readonly unknown[] = []
    form.batch((d) => {
      r2ReadOnly = d.items[0].name.$readOnly
      r2Required = d.items[0].name.$required
      r2Enum = d.items[0].name.$enum
      r1ReadOnly = d.items[1].name.$readOnly
      r1Required = d.items[1].name.$required
      r1Enum = d.items[1].name.$enum
    })
    expect(r2ReadOnly).toBe(true)
    expect(r2Required).toBe(true)
    expect(r2Enum).toHaveLength(1)
    expect(r1ReadOnly).toBe(false)
    expect(r1Required).toBe(false)
    expect(r1Enum).toHaveLength(0)
  })

  it('releases JSX required lease when a virtualScroll row moves out of the viewport and unmounts', () => {
    let form!: FormInstance<{ rows: Array<{ id: string; name: string }> }>
    let moveFn!: (from: number, to: number) => void

    function Mover() {
      const arr = useArrayField('rows', { rowKey: 'id' })
      moveFn = arr.move
      return null
    }

    function App() {
      const initial = Array.from({ length: 40 }, (_, i) => ({ id: `id-${i}`, name: '' }))
      form = useForm({ initialValues: { rows: initial } })
      return (
        <Form form={form}>
          <Mover />
          <ArrayField name="rows" rowKey="id" virtualScroll={{ height: 100, rowHeight: 40, overscan: 1 }}>
            {() => <Field name="name" required component={[Input]} />}
          </ArrayField>
        </Form>
      )
    }

    render(<App />)
    act(() => moveFn(0, 39))

    let stillRequired = true
    form.batch((d) => {
      stillRequired = d.rows[39].name.$required
    })
    expect(stillRequired).toBe(false)
  })
})
