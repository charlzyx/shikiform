import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const fields = [['u', 'f', 't'], ['u', 'f', 't'], ['0', '1']]
const maxDepth = 2
const unchanged = '...'
const combine = (dimensions) => dimensions.reduce(
  (prefixes, choices) => prefixes.flatMap((prefix) => choices.map((choice) => prefix + choice)), [''],
)
const states = combine(fields)
const patches = combine(fields.map((choices) => ['.', ...choices]))
const overlay = (parent, patch) => [...parent].map((value, index) => patch[index] === '.' ? value : patch[index]).join('')
const set = (record, index, value) => record.slice(0, index) + value + record.slice(index + 1)
const writes = fields.flatMap((choices, index) => choices.map((value) => ({ kind: 'write', index, value })))

function actions(depth) {
  return [
    ...(depth < maxDepth ? [{ kind: 'begin' }] : []),
    ...(depth ? [...writes, { kind: 'commit' }, { kind: 'rollback' }] : []),
  ]
}

// Reference state is a stack of full immutable snapshots.
function stepSnapshots(stack, action) {
  const top = stack.at(-1)
  if (action.kind === 'begin') return [...stack, top]
  if (action.kind === 'write') return [...stack.slice(0, -1), set(top, action.index, action.value)]
  if (action.kind === 'rollback') return stack.slice(0, -1)
  return [...stack.slice(0, -2), top]
}

// Independent state representation. A missing write is distinct from an explicit layer release.
function stepJournal(journal, action) {
  const { base, stack } = journal
  const top = stack.at(-1)
  if (action.kind === 'begin') return { base, stack: [...stack, unchanged] }
  if (action.kind === 'write') return { base, stack: [...stack.slice(0, -1), set(top, action.index, action.value)] }
  if (action.kind === 'rollback') return { base, stack: stack.slice(0, -1) }
  if (stack.length === 1) return { base: overlay(base, top), stack: [] }
  return { base, stack: [...stack.slice(0, -2), overlay(stack.at(-2), top)] }
}

function project({ base, stack }) {
  const frames = [base]
  for (const patch of stack) frames.push(overlay(frames.at(-1), patch))
  return frames
}

let modelStates = 0
let transitions = 0
const stacks = [
  [],
  ...patches.map((outer) => [outer]),
  ...patches.flatMap((outer) => patches.map((inner) => [outer, inner])),
]
for (const base of states) {
  assert.deepEqual(project({ base, stack: [] }), [base])
  for (const stack of stacks) {
    const journal = { base, stack }
    const snapshots = project(journal)
    modelStates++
    for (const action of actions(stack.length)) {
      const result = stepJournal(journal, action)
      assert.deepEqual(project(result), stepSnapshots(snapshots, action), JSON.stringify({ journal, action }))
      transitions++
    }
  }
}
console.log(`Model: ${modelStates} states, ${transitions} inductive transitions`)

// Bundle the current core source in memory so the checker does not use a stale package build.
const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url))],
  write: false, bundle: true, format: 'esm', platform: 'node',
})
const { createForm, ShikiUsageError } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`)
const flags = { u: undefined, f: false, t: true }
const undoInner = new Error('discard inner')
const undoOuter = new Error('discard outer')

function writeState(draft, state) {
  const [root, item, value] = state
  draft.$omit = flags[root]
  draft.item.$omit = flags[item]
  draft.item.$value = Number(value)
}

function payload(state) {
  if (state[0] === 't') return {}
  // Released item effect falls back to the declared omit:true.
  return state[1] === 'f' ? { keep: 1, item: Number(state[2]) } : { keep: 1 }
}

let engineTraces = 0
for (const [index, base] of states.entries()) {
  const outer = states[(index + 7) % states.length]
  for (const inner of states) {
    for (const abortInner of [false, true]) {
      for (const abortOuter of [false, true]) {
        const form = createForm({ initialValues: { keep: 1, item: 0 }, fields: { item: { omit: true } } })
        form.batch((draft) => writeState(draft, base))
        assert.deepEqual(form.getSubmitValues(), payload(base))
        try {
          form.batch((draft) => {
            writeState(draft, outer)
            assert.equal(form.getValue('item'), Number(outer[2]))
            try {
              form.batch((nested) => {
                writeState(nested, inner)
                assert.equal(draft.item.$value, Number(inner[2]))
                assert.deepEqual(form.getSubmitValues(), payload(base))
                if (abortInner) throw undoInner
              })
            } catch (error) {
              if (error !== undoInner) throw error
            }
            assert.equal(draft.item.$value, Number((abortInner ? outer : inner)[2]))
            if (abortOuter) throw undoOuter
          })
        } catch (error) {
          if (error !== undoOuter) throw error
        }
        const expected = abortOuter ? base : abortInner ? outer : inner
        assert.deepEqual(form.getSubmitValues(), payload(expected), JSON.stringify({ base, outer, inner, abortInner, abortOuter }))
        assert.equal(form.getValue('item'), Number(expected[2]))
        engineTraces++
      }
    }
  }
}
if (process.env.NODE_ENV !== 'production') {
  const form = createForm({ initialValues: { item: 1 } })
  assert.throws(() => form.batch((draft) => {
    draft.item.$omit = true
    void draft.item.$omit
  }), ShikiUsageError)
  assert.deepEqual(form.getSubmitValues(), { item: 1 })
}
console.log(`Current engine: ${engineTraces} nested transaction traces and committed omit projection`)

// Two attempts on one field. Resolving an aborted attempt last cannot overwrite the new result.
const resolvers = []
const signals = []
const form = createForm({
  initialValues: { item: 'value' },
  fields: { item: { rules: { validator: (value, context) => new Promise((resolve) => {
    resolvers.push(resolve)
    signals.push(context.signal)
  }) } } },
})
const old = form.validate('item').catch((errors) => errors)
const newer = form.validate('item').catch((errors) => errors)
assert.equal(resolvers.length, 2)
assert.equal(signals[0].aborted, true)
const newErrors = [{ path: 'item', messages: ['new verdict'] }]
resolvers[1]('new verdict')
assert.deepEqual(await newer, newErrors)
resolvers[0]('stale verdict')
await old
assert.deepEqual(form.errors, newErrors)
console.log('Current engine: superseded same-field validator cannot publish after its replacement')
