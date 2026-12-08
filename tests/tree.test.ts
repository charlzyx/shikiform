import { describe, expect, it } from 'vitest'
import { createForm, moveNode, pathOf, posOf } from '@shikiform/core'
import { isPosPrefix } from '../packages/core/src/shared/tree-ops'
import { createEngine } from '../packages/core/src/engine/create'
import { fieldErrorsOf } from './field-errors'

interface Node {
  id: string
  name: string
  children: Node[]
}

describe('tree move', () => {
  const initial = (): Node[] => [
    { id: 'a', name: 'A', children: [{ id: 'a1', name: '', children: [] }] },
    { id: 'b', name: 'B', children: [{ id: 'b1', name: 'B1', children: [] }] },
  ]

  it('round-trips pos and path', () => {
    expect(pathOf('nodes', [0, 2, 1])).toBe('nodes.0.children.2.children.1')
    expect(posOf('nodes', 'nodes.0.children.2.children.1')).toEqual([0, 2, 1])
    expect(isPosPrefix([0, 1], [0, 1, 2])).toBe(true)
    expect(isPosPrefix([0, 1], [0, 2])).toBe(false)
  })

  it('moves a node across parents and keeps its error', async () => {
    const form = createEngine<{ nodes: Node[] }>({ initialValues: { nodes: initial() } })
    form.registerTree('nodes', { childrenKey: 'children', rowKey: 'id' })
    form.registerField('nodes.*.children.*.name', { required: true })
    await fieldErrorsOf(form.validate('nodes.0.children.0.name'))
    expect(form.errors.some((error) => error.path === 'nodes.0.children.0.name')).toBe(true)
    const moved = form.moveTree('nodes', [0, 0], [1, 1])
    expect(moved.ok).toBe(true)
    const nodes = form.getValue('nodes')
    expect(nodes[0]!.children).toEqual([])
    expect(nodes[1]!.children.map((node) => node.id)).toEqual(['b1', 'a1'])
    expect(form.errors.some((error) => error.path === 'nodes.1.children.1.name')).toBe(true)
  })

  it('push, insert, remove, and replace keep field state with the node id', async () => {
    const form = createEngine<{ nodes: Node[] }>({ initialValues: { nodes: initial() } })
    form.registerTree('nodes', { childrenKey: 'children', rowKey: 'id' })
    form.registerField('nodes.*.children.*.name', { required: true })
    await fieldErrorsOf(form.validate('nodes.0.children.0.name'))
    const paths = () => form.errors.map((error) => error.path)
    expect(paths()).toContain('nodes.0.children.0.name')

    form.pushTree('nodes', { id: 'c', name: 'C', children: [] })
    expect(form.getValue('nodes').map((node) => node.id)).toEqual(['a', 'b', 'c'])
    expect(paths()).toContain('nodes.0.children.0.name')

    form.pushTree('nodes', { id: 'b2', name: '', children: [] }, [1])
    expect(form.getValue('nodes.1.children').map((node) => node.id)).toEqual(['b1', 'b2'])
    expect(paths()).toContain('nodes.0.children.0.name')

    form.insertTree('nodes', [0, 0], { id: 'a0', name: 'A0', children: [] })
    expect(form.getValue('nodes.0.children').map((node) => node.id)).toEqual(['a0', 'a1'])
    expect(paths()).not.toContain('nodes.0.children.0.name')
    expect(paths()).toContain('nodes.0.children.1.name')

    form.removeTree('nodes', [0, 0])
    expect(form.getValue('nodes.0.children').map((node) => node.id)).toEqual(['a1'])
    expect(paths()).toContain('nodes.0.children.0.name')
    expect(paths()).not.toContain('nodes.0.children.1.name')

    form.replaceTree('nodes', [0, 0], { id: 'a2', name: 'A2', children: [] })
    expect(form.getValue('nodes.0.children.0.id')).toBe('a2')
    expect(paths()).not.toContain('nodes.0.children.0.name')
  })

  it('push creates a children array when the parent has none, and a missing parent is a no-op', () => {
    const form = createEngine<{ nodes: { id: string; children?: { id: string }[] }[] }>({
      initialValues: { nodes: [{ id: 'a' }] },
    })
    form.registerTree('nodes', { rowKey: 'id' })
    form.pushTree('nodes', { id: 'a1' }, [0])
    expect(form.getValue('nodes.0.children')).toEqual([{ id: 'a1' }])
    form.pushTree('nodes', { id: 'gone' }, [3])
    expect(form.getValue('nodes')).toEqual([{ id: 'a', children: [{ id: 'a1' }] }])
    form.insertTree('nodes', [], { id: 'nope' })
    expect(form.getValue('nodes').map((node) => node.id)).toEqual(['a'])
  })

  it('refuses a move into a descendant', () => {
    const form = createEngine<{ nodes: Node[] }>({ initialValues: { nodes: initial() } })
    form.registerTree('nodes', { childrenKey: 'children', rowKey: 'id' })
    const refused = form.moveTree('nodes', [0], [0, 0])
    expect(refused.ok).toBe(false)
    expect(form.getValue('nodes.0.id')).toBe('a')
  })

  it('moves a node into its immediate next sibling at any depth (#36)', () => {
    const two = [
      { id: 'A', children: [] as any[] },
      { id: 'B', children: [] as any[] },
    ]
    const moved = moveNode(two, [0], [1, 0])
    expect(moved.ok).toBe(true)
    expect(moved.tree).toEqual([{ id: 'B', children: [{ id: 'A', children: [] }] }])

    // With 3 roots [A, B, C]: [0] -> [1, 0] moves A under B (not C), and [0] -> [2, 0] moves A under C.
    const three = [
      { id: 'A', children: [] as any[] },
      { id: 'B', children: [] as any[] },
      { id: 'C', children: [] as any[] },
    ]
    const underB = moveNode(three, [0], [1, 0])
    expect(underB.ok).toBe(true)
    expect(underB.tree!.map((n: any) => n.id)).toEqual(['B', 'C'])
    expect(underB.tree![0].children.map((n: any) => n.id)).toEqual(['A'])

    const underC = moveNode(three, [0], [2, 0])
    expect(underC.ok).toBe(true)
    expect(underC.tree!.map((n: any) => n.id)).toEqual(['B', 'C'])
    expect(underC.tree![1].children.map((n: any) => n.id)).toEqual(['A'])

    // Nested sibling: [0, 0] -> [0, 1, 0] moves A1 under A2.
    const nested = [{ id: 'A', children: [{ id: 'A1', children: [] }, { id: 'A2', children: [] }] }]
    const movedNested = moveNode(nested, [0, 0], [0, 1, 0])
    expect(movedNested.ok).toBe(true)
    expect(movedNested.tree).toEqual([
      { id: 'A', children: [{ id: 'A2', children: [{ id: 'A1', children: [] }] }] },
    ])

    // Moving into self or descendant is still refused.
    expect(moveNode(two, [0], [0, 0]).ok).toBe(false)
    expect(moveNode(two, [0], [0]).ok).toBe(false)
  })

  it('creates a missing children array when moving into a leaf parent and accepts dev readonly views (#36)', () => {
    const form = createEngine<{ menus: { id: string; children?: any[] }[] }>({
      initialValues: { menus: [{ id: 'a' }, { id: 'b' }] },
    })
    form.registerTree('menus')
    expect(form.moveTree('menus', [1], [0, 0])).toEqual({ ok: true })
    expect(form.getValue('menus')).toEqual([{ id: 'a', children: [{ id: 'b' }] }])

    // Also works moving [0] into leaf [1] without a pre-existing children array.
    const leafForm = createEngine<{ menus: { id: string; children?: any[] }[] }>({
      initialValues: { menus: [{ id: 'a' }, { id: 'b' }] },
    })
    leafForm.registerTree('menus')
    expect(leafForm.moveTree('menus', [0], [1, 0])).toEqual({ ok: true })
    expect(leafForm.getValue('menus')).toEqual([{ id: 'b', children: [{ id: 'a' }] }])

    // moveNode on a dev readonly view from form.getValue() succeeds without DataCloneError.
    const publicForm = createForm({
      initialValues: { menus: [{ id: 'a', children: [] }, { id: 'b', children: [] }] },
    })
    const res = moveNode(publicForm.getValue('menus'), [0], [1])
    expect(res.ok).toBe(true)
    expect(res.tree!.map((n: any) => n.id)).toEqual(['b', 'a'])
  })

  it('migrates and drops field errors for id-less tree nodes across remove, move, and nested push (#37)', async () => {
    // Removing the only invalid id-less node unblocks submit.
    const single = createEngine<{ menus: { name: string; children?: { name: string }[] }[] }>({
      initialValues: { menus: [{ name: '' }] },
      fields: { 'menus.*.name': { required: true } },
    })
    single.registerTree('menus')
    await fieldErrorsOf(single.validate())
    expect(single.canSubmit).toBe(false)
    single.removeTree('menus', [0])
    expect(single.errors).toEqual([])
    expect(single.canSubmit).toBe(true)
    await expect(single.submit()).resolves.toEqual({ menus: [] })

    // Removing invalid node [0] does not leak its error onto surviving valid node [1] (now [0]).
    const pair = createEngine<{ menus: { name: string; children?: { name: string }[] }[] }>({
      initialValues: { menus: [{ name: '' }, { name: 'Valid' }] },
      fields: { 'menus.*.name': { required: true } },
    })
    pair.registerTree('menus')
    await fieldErrorsOf(pair.validate())
    pair.removeTree('menus', [0])
    expect(pair.errors).toEqual([])
    expect(pair.canSubmit).toBe(true)

    // Moving an id-less node (even after editing one of its cells) keeps its error and touched state.
    const moved = createEngine<{ menus: { name: string; note: string; children?: { name: string }[] }[] }>({
      initialValues: { menus: [{ name: '', note: 'a' }, { name: 'Valid', note: 'b' }] },
      fields: { 'menus.*.name': { required: true } },
    })
    moved.registerTree('menus')
    moved.blur('menus.0.name')
    moved.setValue('menus.0.note', 'edited')
    await fieldErrorsOf(moved.validate())
    expect(moved.binding('menus.0.name').errors).toEqual(['必填'])
    moved.pushTree('menus', { name: 'child' }, [0])
    // Pushing a child under id-less parent [0] preserves parent [0]'s error.
    expect(moved.binding('menus.0.name').errors).toEqual(['必填'])
    expect(moved.moveTree('menus', [0], [1]).ok).toBe(true)
    expect(moved.binding('menus.0.name').errors).toEqual([])
    expect(moved.binding('menus.1.name').errors).toEqual(['必填'])
    expect(moved.binding('menus.1.name').touched).toBe(true)
  })

  it('clears tree and ancestor externalErrors and rechecks tree-level own rules on tree edits (#37)', async () => {
    const form = createEngine<{ group: { menus: { id: string; name: string }[] } }>({
      initialValues: { group: { menus: [] } },
      fields: {
        'group.menus': {
          rules: { validator: (v: unknown) => (Array.isArray(v) && v.length > 0 ? undefined : '至少一个节点') },
        },
      },
    })
    form.registerTree('group.menus')
    await fieldErrorsOf(form.validate())
    expect(form.binding('group.menus').errors).toEqual(['至少一个节点'])

    form.setErrors({ '': '表单错误', group: '分组错误', 'group.menus': '树服务端错误' })
    form.pushTree('group.menus', { id: '1', name: 'Home' })
    await Promise.resolve()
    expect(form.errors).toEqual([])
    expect(form.canSubmit).toBe(true)
  })
})
