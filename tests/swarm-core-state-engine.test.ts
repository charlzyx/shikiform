import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createForm, defineEffects, EnumSource, ShikiUsageError, type ValidateCtx } from '@shikiform/core'
import { createEngine, engineOf } from '@shikiform/core/internal'
import { FormEngine } from '../packages/core/src/engine/form-engine'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe.each(['development', 'production'] as const)('swarm core-state-engine regressions (%s)', (mode) => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', mode)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  describe('1. FieldStore.parents consistency after row removal & subtree deletion', () => {
    it('bumps deeply nested templated row fields on ancestor flag writes after removeArray + pushArray', () => {
      const engine = createEngine({
        initialValues: {
          rows: [{ user: { name: 'A' } }, { user: { name: 'B' } }],
        },
        fields: {
          'rows.*.user.name': { required: true },
        },
      })

      engine.removeArray('rows', 1)
      engine.pushArray('rows', { user: { name: 'C' } })

      const spy = vi.fn()
      engine.subscribePath('rows.1.user.name', spy)

      engine.batch((d) => {
        d.rows[1].$disabled = true
      })

      expect(spy).toHaveBeenCalledTimes(1)
      expect(engine.binding('rows.1.user.name').disabled).toBe(true)
    })

    it('bumps deeply nested recreated fields after subtree delete and restores full ancestor chain', () => {
      const engine = createEngine<any>({
        initialValues: { a: { b: { c: { name: 'init' } } } },
      })

      engine.blur('a.b.c.name')
      engine.batch((d) => {
        delete d.$value.a
      })
      engine.setValue('a', { b: { c: { name: '' } } })
      engine.blur('a.b.c.name')

      const spy = vi.fn()
      engine.subscribePath('a.b.c.name', spy)

      engine.batch((d) => {
        d.a.$disabled = true
      })

      expect(spy).toHaveBeenCalledTimes(1)
      expect(engine.binding('a.b.c.name').disabled).toBe(true)
    })
  })

  describe('2. Notifier monotonic version floor & emit() snapshot iteration', () => {
    it('never repeats or decreases path, dep, or structure versions across prunePath and recreation', () => {
      const engine = createEngine<any>({
        initialValues: {
          rows: [{ items: ['x'], name: 'A' }, { items: ['y'], name: 'B' }],
          extra: { k: 'v1' },
        },
        fields: { 'rows.*.name': { required: true } },
      })

      engine.setValue('rows.1.name', 'B2')
      engine.setValue('rows.1.name', 'B3')
      engine.pushArray('rows.1.items', 'z')
      const pathBefore = engine.getPathVersion('rows.1.name')
      const depBefore = engine.getDepVersion('rows.1.name:value')
      const structBefore = engine.getStructureVersion('rows.1.items')
      expect(pathBefore).toBeGreaterThan(0)
      expect(depBefore).toBeGreaterThan(0)
      expect(structBefore).toBeGreaterThan(0)

      // Unsubscribed: removing row 1 prunes its version map entries
      engine.removeArray('rows', 1)
      expect(engine.getPathVersion('rows.1.name')).toBeGreaterThan(pathBefore)
      expect(engine.getDepVersion('rows.1.name:value')).toBeGreaterThanOrEqual(depBefore)
      expect(engine.getStructureVersion('rows.1.items')).toBeGreaterThanOrEqual(structBefore)

      // Recreating row 1 must produce strictly higher versions than before removal
      engine.pushArray('rows', { items: ['w'], name: 'C' })
      engine.pushArray('rows.1.items', 'w2')
      expect(engine.getPathVersion('rows.1.name')).toBeGreaterThan(pathBefore)
      expect(engine.getDepVersion('rows.1.name:value')).toBeGreaterThan(depBefore)
      expect(engine.getStructureVersion('rows.1.items')).toBeGreaterThan(structBefore)

      // Same for dynamic object key deletion
      engine.setValue('extra.k', 'v2')
      const extraVerBefore = engine.getPathVersion('extra.k')
      engine.batch((d) => {
        delete d.extra.$value.k
      })
      const extraVerAfterDelete = engine.getPathVersion('extra.k')
      expect(extraVerAfterDelete).toBeGreaterThan(extraVerBefore)
      engine.setValue('extra.k', 'v3')
      expect(engine.getPathVersion('extra.k')).toBeGreaterThan(extraVerAfterDelete)
    })

    it('invokes dep and path listeners at most once per emit() even when re-subscribing synchronously', () => {
      const engine = createEngine({ initialValues: { a: 1 } })

      let depCalls = 0
      let unsubDep = () => {}
      const onDep = () => {
        depCalls += 1
        unsubDep()
        unsubDep = engine.subscribeDep('a:value', onDep)
      }
      unsubDep = engine.subscribeDep('a:value', onDep)

      let pathCalls = 0
      let unsubPath = () => {}
      const onPath = () => {
        pathCalls += 1
        unsubPath()
        unsubPath = engine.subscribePath('a', onPath)
      }
      unsubPath = engine.subscribePath('a', onPath)

      engine.setValue('a', 2)
      expect(depCalls).toBe(1)
      expect(pathCalls).toBe(1)

      unsubDep()
      unsubPath()
    })
  })

  describe('3. Non-external $value writes & parent-object setValue validation/structure/template sync', () => {
    it('aborts in-flight async validation when a watch/batch/enumPolicy changes a primitive leaf value', async () => {
      const badCheck = deferred<string | undefined>()
      let aborted = false
      const form = createForm({
        initialValues: { province: 'p1', city: 'bad' as string | undefined },
        fields: {
          city: {
            rules: {
              validator: (val: string | undefined, ctx: ValidateCtx) => {
                if (val === 'bad') {
                  ctx.signal?.addEventListener('abort', () => { aborted = true })
                  return badCheck.promise
                }
                return undefined
              },
            },
          },
        },
        effects: [
          defineEffects<{ province: string; city: string | undefined }>(({ watch, draft }) => {
            watch(draft.province, (d) => {
              d.city.$value = 'good'
            })
          }),
        ],
      })
      const engine = engineOf(form)

      // Start async validation on 'bad' via blur (default validateTrigger is ['onBlur', 'onSubmit'])
      engine.blur('city')
      expect(engine.binding('city').validating).toBe(true)

      // Watch writes d.city.$value = 'good' while 'bad' check is in flight
      form.setValue('province', 'p2')
      expect(aborted).toBe(true)

      // Late resolution of 'bad' must NOT land an error on 'good'
      badCheck.resolve('Invalid city')
      await setImmediate()

      expect(form.getValue('city')).toBe('good')
      expect(form.errors).toEqual([])
      expect(form.canSubmit).toBe(true)
    })

    it('rechecks shown errors on primitive leaf writes from batch and enumPolicy: clear', async () => {
      const form = createForm({
        initialValues: { city: 'bad' as string | undefined },
        enumPolicy: 'clear',
        fields: {
          city: {
            enum: ['bad', 'good'],
            rules: { minLength: 4, message: 'Too short' },
          },
        },
      })
      await expect(form.validate()).rejects.toEqual([{ path: 'city', messages: ['Too short'] }])
      expect(form.canSubmit).toBe(false)

      // enumPolicy: 'clear' clears 'bad' -> undefined (empty values pass minLength when not required)
      form.batch((d) => {
        d.city.$enum = ['good', 'better']
      })
      await setImmediate()

      expect(form.getValue('city')).toBeUndefined()
      expect(form.errors).toEqual([])
      expect(form.canSubmit).toBe(true)
    })

    it('notifies nested array structure, updates templates, and clears removed/fixed child errors on parent setValue', async () => {
      const engine = createEngine({
        initialValues: {
          group: {
            rows: [{ name: '' }, { name: '' }],
          },
          user: { city: '', zip: '' },
        },
        fields: {
          'group.rows.*.name': { required: true },
          'user.city': { required: true },
        },
        validate: (values) => {
          const errs: Record<string, string> = {}
          if (!values.user.zip) errs['user.zip'] = 'Zip required'
          return errs
        },
      })

      const structSpy = vi.fn()
      engine.subscribeStructure('group.rows', structSpy)

      await expect(engine.validate()).rejects.toHaveLength(4)
      expect(engine.canSubmit).toBe(false)

      // Replace `group` shrinking nested `rows` from 2 invalid rows to 1 valid row
      engine.setValue('group', { rows: [{ name: 'Valid Row' }] })
      await setImmediate()

      expect(structSpy).toHaveBeenCalledTimes(1)
      expect(engine.errors.filter((e) => e.path.startsWith('group.'))).toEqual([])

      // Replace `user` fixing both declared rule error and form-level schema error
      engine.setValue('user', { city: 'Shanghai', zip: '200000' })
      await setImmediate()

      expect(engine.errors).toEqual([])
      expect(engine.canSubmit).toBe(true)

      // Replace `group` growing nested `rows` to 2 rows -> item template applies to new index 1
      engine.setValue('group', { rows: [{ name: 'Row 0' }, { name: '' }] })
      expect(engine.query('group.rows.1.name').$required).toBe(true)
      await expect(engine.validate()).rejects.toEqual([{ path: 'group.rows.1.name', messages: ['必填'] }])
    })
  })

  describe('4. EnumSource debounce notifications, fallback cleanup, and sync static/cached SSR options', () => {
    it('emits loading: true notification when debounced EnumSource timer fires', async () => {
      vi.useFakeTimers()
      const gate = deferred<{ label: string; value: string }[]>()
      const source = EnumSource.from(() => gate.promise, { debounce: 50 })

      const engine = createEngine({
        initialValues: { city: '' },
        fields: { city: { enum: source.with('q1') } },
      })

      const loadingStates: boolean[] = []
      engine.subscribePath('city', () => {
        loadingStates.push(engine.binding('city').loading)
      })

      expect(engine.binding('city').loading).toBe(false)
      await vi.advanceTimersByTimeAsync(50)
      expect(engine.binding('city').loading).toBe(true)
      expect(loadingStates).toContain(true)

      gate.resolve([{ label: 'Hangzhou', value: 'hz' }])
      await vi.advanceTimersByTimeAsync(0)
      expect(engine.binding('city').loading).toBe(false)
      expect(engine.binding('city').options).toEqual([{ label: 'Hangzhou', value: 'hz' }])
    })

    it('clears stale options immediately when setEnum(undefined) or releaseJsxEnum falls back to uncached/failing EnumBinding', async () => {
      vi.useFakeTimers()
      const failingSource = EnumSource.from(
        async () => {
          throw new Error('network down')
        },
        { debounce: 40 },
      )

      const engine = createEngine({
        initialValues: { city: 'rx' as string | undefined },
        enumPolicy: 'clear',
        fields: { city: { enum: failingSource.with('init') } },
      })

      // Pin static options via reaction/batch
      engine.batch((d) => {
        d.city.$enum = [{ label: 'Reaction', value: 'rx' }]
      })
      expect(engine.binding('city').options).toEqual([{ label: 'Reaction', value: 'rx' }])
      expect(engine.getValue('city')).toBe('rx')

      // Drop reaction layer -> falls back to debounced failingSource; options & invalid value must clear immediately!
      engine.batch((d) => {
        d.city.$enum = undefined
      })
      expect(engine.binding('city').options).toEqual([])
      expect(engine.getValue('city')).toBeUndefined()

      // Even after debounced load fails, dropped reaction options must stay cleared
      await vi.advanceTimersByTimeAsync(50)
      expect(engine.binding('city').options).toEqual([])
      expect(engine.binding('city').loading).toBe(false)

      // Same for releaseJsxEnum
      const lease = engine.applyJsxEnum('city', [{ label: 'JSX', value: 'jsx' }])
      engine.setValue('city', 'jsx')
      expect(engine.binding('city').options).toEqual([{ label: 'JSX', value: 'jsx' }])

      engine.releaseJsxEnum('city', lease)
      expect(engine.binding('city').options).toEqual([])
      expect(engine.getValue('city')).toBeUndefined()

      await vi.advanceTimersByTimeAsync(50)
      expect(engine.binding('city').options).toEqual([])
    })

    it('populates EnumSource.from(staticArray) and warm-cached EnumSource synchronously under SSR (deferEnumLoads) and same-pass $enum reads', async () => {
      const staticSource = EnumSource.from<void>([{ label: 'Static A', value: 'a' }])
      const asyncSource = EnumSource.from(async (k: string) => [{ label: `Cached ${k}`, value: k }])
      // Pre-warm cache for 'warm'
      await asyncSource.load('warm', new AbortController().signal)

      // deferEnumLoads = true (SSR mode)
      const ssrEngine = new FormEngine(
        {
          initialValues: { s: '', c: '', j: '' },
          fields: {
            s: { enum: staticSource },
            c: { enum: asyncSource.with('warm') },
          },
        },
        true,
      )

      expect(ssrEngine.binding('s').options).toEqual([{ label: 'Static A', value: 'a' }])
      expect(ssrEngine.binding('c').options).toEqual([{ label: 'Cached warm', value: 'warm' }])
      expect(ssrEngine.binding('j', undefined, { enum: asyncSource.with('warm') }).options).toEqual([
        { label: 'Cached warm', value: 'warm' },
      ])
      expect(ssrEngine.binding('j', undefined, { enum: staticSource }).options).toEqual([
        { label: 'Static A', value: 'a' },
      ])

      // Same-pass read after d.x.$enum = CachedSource.with('warm') / staticSource
      let seenCached: unknown
      let seenStatic: unknown
      ssrEngine.batch((d) => {
        d.j.$enum = asyncSource.with('warm')
        seenCached = d.j.$enum
        d.s.$enum = staticSource
        seenStatic = d.s.$enum
      })
      expect(seenCached).toEqual([{ label: 'Cached warm', value: 'warm' }])
      expect(seenStatic).toEqual([{ label: 'Static A', value: 'a' }])
    })
  })

  describe('5. Baseline formDirty exception safety, scoped reset("rows.0") migration, & reset(record) watch suppression', () => {
    it('invalidates formDirty incremental cache if an op throws after mutating store.values', () => {
      const engine = createEngine({ initialValues: { a: 'orig', b: 'orig' } })
      expect(engine.dirty).toBe(false)

      const store = (engine as any).store
      const scheduler = (engine as any).scheduler

      expect(() => {
        scheduler.applyWrites(
          'watch:custom',
          [
            {
              key: 'a:value',
              apply: () => {
                store.values = { ...store.values, a: 'mutated' }
                throw new Error('boom mid-apply')
              },
            },
          ],
          store.values,
        )
      }).toThrow('boom mid-apply')

      expect(engine.getValue('a')).toBe('mutated')
      expect(engine.dirty).toBe(true)
    })

    it('migrates shifted row models, schema errors, each deps, and UI nodes on scoped form.reset("rows.0") splice', async () => {
      const seenEach: string[] = []
      const engine = createEngine({
        initialValues: { rows: [] as { name: string }[] },
        fields: { 'rows.*.name': { required: true } },
        effects: [
          defineEffects<{ rows: { name: string }[] }>(({ reaction, draft }) => {
            reaction.each(draft.rows, (row, { index }) => {
              seenEach.push(`${index}:${row.name.$value}`)
            })
          }),
        ],
      })

      engine.pushArray('rows', { name: 'RowA' })
      engine.pushArray('rows', { name: '' })
      engine.batch((d) => {
        d.rows[1].$ui('badge').$title = 'RowB-Badge'
      })

      // Validate so rows.1.name has a shown required error locking canSubmit = false
      await expect(engine.validate()).rejects.toEqual([{ path: 'rows.1.name', messages: ['必填'] }])
      expect(engine.canSubmit).toBe(false)

      const structSpy = vi.fn()
      engine.subscribeStructure('rows', structSpy)

      // Resetting 'rows.0' when initialValues had rows: [] splices index 0 out, shifting Row B from rows.1 -> rows.0
      engine.reset('rows.0')

      expect(engine.getValue('rows')).toEqual([{ name: '' }])
      expect(structSpy).toHaveBeenCalledTimes(1)
      expect(engine.errors).toEqual([{ path: 'rows.0.name', messages: ['必填'] }])
      expect(engine.uiBinding('rows.0', 'badge', undefined, 'node').title).toBe('RowB-Badge')

      // Fixing rows.0.name clears the migrated error and unlocks canSubmit!
      engine.setValue('rows.0.name', 'RowB-Fixed')
      await setImmediate()
      expect(engine.errors).toEqual([])
      expect(engine.canSubmit).toBe(true)
    })

    it('settles derived reactions before arming watches during form.reset(record) so backfilled fields are not clobbered', () => {
      let watchFires = 0
      const form = createForm({
        initialValues: { qty: 1, price: 10, total: 0, note: 'initial-note' },
        effects: [
          defineEffects<{ qty: number; price: number; total: number; note: string }>(({ reaction, watch, draft }) => {
            reaction((d) => {
              d.total.$value = d.qty.$value * d.price.$value
            })
            watch(draft.total, (d) => {
              watchFires += 1
              d.note.$value = 'clobbered'
            })
          }),
        ],
      })

      expect(form.getValue('total')).toBe(10)
      expect(form.getValue('note')).toBe('initial-note')
      expect(watchFires).toBe(0)

      // Backfill a server record whose computed `total` was not pre-populated
      form.reset({ qty: 3, price: 25, total: 0, note: 'backfilled-VIP' })

      expect(form.getValue('total')).toBe(75)
      expect(form.getValue('note')).toBe('backfilled-VIP')
      expect(watchFires).toBe(0)
      expect(form.dirty).toBe(false)

      // Subsequent user edit to qty changes total 75 -> 100 and DOES fire watch
      form.setValue('qty', 4)
      expect(form.getValue('total')).toBe(100)
      expect(form.getValue('note')).toBe('clobbered')
      expect(watchFires).toBe(1)
    })
  })

  describe('6. Post-pass draft/handle safety, readState projection, UiNodes StrictMode, submit-values, fork, & form.$value guards', () => {
    it('guards captured $value/$componentProps drafts and captured handles after batch/reaction/watch returns in dev & keeps prod semantics', () => {
      const engine = createEngine({
        initialValues: { user: { name: 'Alice' }, items: [{ label: 'one' }] },
      })

      let capturedUserDraft: any
      let capturedItemsDraft: any
      let capturedPropsDraft: any
      let capturedHandle: any
      let capturedUiHandle: any

      engine.batch((d) => {
        d.user.$componentProps.placeholder = 'Enter'
        capturedUserDraft = d.user.$value
        capturedItemsDraft = d.items.$value
        capturedPropsDraft = d.user.$componentProps
        capturedHandle = d.user
        capturedUiHandle = d.user.$ui('echo')
      })

      if (mode === 'development') {
        expect(() => { capturedUserDraft.name = 'Evil' }).toThrow(ShikiUsageError)
        expect(() => { capturedItemsDraft.push({ label: 'two' }) }).toThrow(ShikiUsageError)
        expect(() => { capturedPropsDraft.placeholder = 'Evil' }).toThrow(ShikiUsageError)
        expect(() => { capturedHandle.$value = { name: 'Evil' } }).toThrow(ShikiUsageError)
        expect(() => { capturedHandle.$disabled = true }).toThrow(ShikiUsageError)
        expect(() => { capturedUiHandle.$visible = false }).toThrow(ShikiUsageError)

        expect(engine.getValue('user')).toEqual({ name: 'Alice' })
        expect(engine.getValue('items')).toEqual([{ label: 'one' }])
        expect(engine.binding('user').componentProps).toEqual({ placeholder: 'Enter' })
        expect(engine.binding('user').disabled).toBe(false)
        expect(engine.uiBinding('user', 'echo', undefined, 'field').visible).toBe(true)
      } else {
        // Production skips dev open-pass checks per ARCHITECTURE.md §4.1 / effect-write-combinations.test.ts
        expect(() => { capturedItemsDraft.push({ label: 'two' }) }).not.toThrow()
        expect(engine.getValue('items')).toEqual([{ label: 'one' }, { label: 'two' }])
        engine.removeArray('items', 1)
      }

      // Nested batch keeps outer draft open after inner batch finishes
      engine.batch((d) => {
        const outerUser = d.user.$value
        engine.batch((inner) => {
          inner.items.$value.push({ label: 'two' })
        })
        outerUser.name = 'Bob'
      })
      expect(engine.getValue('user.name')).toBe('Bob')
      expect(engine.getValue('items')).toEqual([{ label: 'one' }, { label: 'two' }])
    })

    it('projects $errors, $warnings, $validating, $touched, $edited, and $dirty across same-pass splice and does not leak models on $dirty rollback', async () => {
      const engine = createEngine({
        initialValues: {
          rows: [{ name: 'A' }, { name: 'B' }],
        },
        fields: {
          'rows.*.name': {
            required: true,
            rules: [{ level: 'warning', minLength: 5, message: 'Short warn' }],
          },
        },
      })

      engine.setValue('rows.1.name', 'B2')
      engine.blur('rows.1.name')
      await engine.validate()

      let projected: any
      engine.batch((d) => {
        d.rows.$value.splice(0, 1)
        projected = {
          value: d.rows[0].name.$value,
          touched: d.rows[0].name.$touched,
          edited: d.rows[0].name.$edited,
          dirty: d.rows[0].name.$dirty,
          warnings: d.rows[0].name.$warnings,
          errors: d.rows[0].name.$errors,
          validating: d.rows[0].name.$validating,
        }
      })

      expect(projected).toEqual({
        value: 'B2',
        touched: true,
        edited: true,
        dirty: true,
        warnings: ['Short warn'],
        errors: [],
        validating: false,
      })

      // Rolled-back $dirty read on non-existent field must not leak a FieldModel
      const sizeBefore = (engine as any).store.fields.size
      expect(() => {
        engine.batch((d) => {
          void (d as any).ephemeralGhostField.$dirty
          void (d as any).ephemeralGhostField.$touched
          void (d as any).ephemeralGhostField.$edited
          void (d as any).ephemeralGhostField.$validating
          throw new Error('rollback')
        })
      }).toThrow('rollback')
      expect((engine as any).store.fields.size).toBe(sizeBefore)
    })

    it('preserves unmounted $ui(name) dev warnings across StrictMode mount -> dispose -> remount', async () => {
      vi.useFakeTimers()
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const engine = createEngine({ initialValues: { x: '' } })
        engine.batch((d) => {
          d.x.$ui('missingEcho').$visible = false
        })

        // First mount schedules warning timer, StrictMode cleanup disposes before timer fires, second mount calls markUiReady again
        engine.markUiReady()
        engine.dispose()
        engine.markUiReady()

        await vi.advanceTimersByTimeAsync(10)
        if (mode === 'development') {
          expect(warnSpy).toHaveBeenCalledTimes(1)
          expect(warnSpy.mock.calls[0]?.[0]).toContain('missingEcho')
        } else {
          expect(warnSpy).not.toHaveBeenCalled()
        }
      } finally {
        warnSpy.mockRestore()
      }
    })

    it('strips bracketed omitted children like user["a.b"] during scoped form.validate("user")', async () => {
      const form = createForm<any>({
        initialValues: {
          user: { name: 'Ada', 'a.b': 'secret-token' },
        },
        fields: {
          'user["a.b"]': { omit: true },
        },
      })

      const userResult = await form.validate('user')
      expect(userResult).toEqual({ name: 'Ada' })
      expect('a.b' in userResult).toBe(false)
    })

    it('guards forkOptions(prefix) against __proto__, constructor, and prototype hijacking', () => {
      const engine = createEngine<any>({
        initialValues: { dept: { name: 'R&D' } },
        fields: {
          'dept.__proto__': { required: true },
          'dept.constructor': { required: true },
          'dept.prototype': { required: true },
          'dept.__proto__.isAdmin': { required: true },
          'dept.name': { required: true },
        },
      })

      const forked = engine.forkOptions('dept')
      expect(forked.fields).toBeDefined()
      expect(Object.getPrototypeOf(forked.fields)).toBe(Object.prototype)
      expect(Object.prototype.hasOwnProperty.call(forked.fields, '__proto__')).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(forked.fields, 'constructor')).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(forked.fields, 'prototype')).toBe(false)
      expect((forked.fields as any).required).toBeUndefined()
      expect((Object.prototype as any).isAdmin).toBeUndefined()
      expect(forked.fields).toEqual({ name: { required: true } })
    })

    it('throws clear ShikiUsageError on form.$value / form.$errors in dev and tailors watch(form) / watch(draft.$value) errors', () => {
      const form = createForm({ initialValues: { city: 'Shanghai' } })

      // Non-enumerable in all modes
      expect(Object.keys(form)).not.toContain('$value')

      if (mode === 'development') {
        expect(() => (form as any).$value).toThrow(ShikiUsageError)
        expect(() => (form as any).$value).toThrow(/form\.\$value does not exist: form is a FormInstance/)
        expect(() => (form as any).$errors).toThrow(/form\.\$errors does not exist/)
        expect(() => (form as any).$canSubmit).toThrow(/form\.\$canSubmit does not exist/)
      } else {
        expect((form as any).$value).toBeUndefined()
      }

      // watch(form, ...)
      expect(() =>
        createForm({
          initialValues: { city: 'Shanghai' },
          effects: [
            defineEffects(({ watch }) => {
              watch(form as any, () => {})
            }),
          ],
        }),
      ).toThrow(/Cannot pass form to watch\(\)/)

      // watch(draft.$value, ...)
      expect(() =>
        createForm({
          initialValues: { city: 'Shanghai' },
          effects: [
            defineEffects(({ watch, draft }) => {
              watch(draft.$value as any, () => {})
            }),
          ],
        }),
      ).toThrow(/watch\(\) received a value object instead of a handle or selector/)
    })

    it('preserves live bracketed and empty-key field models across whole-object setValue instead of falsely pruning them', () => {
      const engine = createEngine<any>({
        initialValues: { '': 'v1', user: { 'a.b': 'v1' } },
      })

      engine.blur('[""]')
      engine.blur('user["a.b"]')
      expect(engine.binding('[""]').touched).toBe(true)
      expect(engine.binding('user["a.b"]').touched).toBe(true)

      engine.setValue('', { '': 'v2', user: { 'a.b': 'v2' } })
      expect(engine.binding('[""]').touched).toBe(true)
      expect(engine.binding('user["a.b"]').touched).toBe(true)
      expect(engine.getValue('[""]')).toBe('v2')
      expect(engine.getValue('user["a.b"]')).toBe('v2')
    })

    it('revalidates bracketed child fields and wakes bracketed reaction readers when replacing a parent object', async () => {
      const seen: unknown[] = []
      const form = createForm<any>({
        initialValues: { user: { 'a.b': '' } },
        fields: { 'user["a.b"]': { required: true } },
        effects: [
          defineEffects(({ reaction }) => {
            reaction((d) => {
              seen.push(d.user['a.b'].$value)
            })
          }),
        ],
      })

      await expect(form.validate()).rejects.toMatchObject([{ path: 'user["a.b"]' }])
      expect(form.canSubmit).toBe(false)

      form.setValue('user', { 'a.b': 'fixed' })
      await setImmediate()

      expect(form.errors).toEqual([])
      expect(form.canSubmit).toBe(true)
      expect(seen).toEqual(['', 'fixed'])
    })

    it('clears touched and shown errors on bracketed children during scoped form.reset("user")', async () => {
      const engine = createEngine<any>({
        initialValues: { user: { 'a.b': '' }, other: 'keep' },
        fields: { 'user["a.b"]': { required: true } },
      })

      engine.blur('user["a.b"]')
      await expect(engine.validate('user["a.b"]')).rejects.toMatchObject([{ path: 'user["a.b"]' }])
      expect(engine.binding('user["a.b"]').touched).toBe(true)
      expect(engine.binding('user["a.b"]').errors.length).toBe(1)

      engine.reset('user')
      expect(engine.binding('user["a.b"]').touched).toBe(false)
      expect(engine.binding('user["a.b"]').errors).toEqual([])
      expect(engine.errors).toEqual([])
    })

    it('projects shifted row $errors including bracketed descendant fields in the same batch pass', () => {
      const form = createForm<any>({
        initialValues: {
          rows: [{ 'a.b': 'ok' }, { 'a.b': 'bad' }],
        },
      })

      form.setErrors({ 'rows.1["a.b"]': 'Row 1 bracket error' })
      let projected: string[] = []
      form.batch((d) => {
        d.rows.$value.splice(0, 1)
        projected = d.rows[0].$errors
      })

      expect(projected).toEqual(['Row 1 bracket error'])
    })

    it('decrements store.externalErrorCount to 0 when scoped form.reset(path) clears external errors', () => {
      const engine = createEngine({
        initialValues: { secret: 'init', keep: 'ok' },
      })

      engine.setErrors({ secret: 'Server error' })
      expect((engine as any).store.externalErrorCount).toBe(1)
      expect(engine.canSubmit).toBe(false)

      engine.reset('secret')
      expect((engine as any).store.externalErrorCount).toBe(0)
      expect(engine.errors).toEqual([])
      expect(engine.canSubmit).toBe(true)
    })
  })
})
