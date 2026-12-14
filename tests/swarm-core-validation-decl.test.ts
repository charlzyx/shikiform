import { describe, expect, it, vi } from 'vitest'
import { createForm, defineEffects, type FormOptions, type StandardSchemaV1, type ValidateCtx } from '@shikiform/core'
import { createEngine, engineOf } from '../packages/core/src/engine/create'
import { fieldErrorsOf } from './field-errors'

function gate() {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

const JSX_LEASE = Symbol.for('shikiform.jsxLease')

describe('swarm core-validation-decl regressions', () => {
  describe('1. reviveDormant() on empty/shorter arrays & hasOwn template traversal', () => {
    it('does not resurrect exact-index declarations onto an empty array after removeArray', async () => {
      const form = createEngine<{ tags: string[] }>({
        initialValues: { tags: ['hello'] },
        fields: { 'tags.0': { required: true } },
      })
      form.removeArray('tags', 0)
      expect(form.getValue('tags')).toEqual([])

      // Reading draft state on the absent index must not prematurely resurrect the dormant declaration either.
      form.batch((d) => {
        expect(d.tags[0].$touched).toBe(false)
      })

      await expect(form.submit()).resolves.toEqual({ tags: [] })
      expect(form.errors).toEqual([])

      // Once an element exists at index 0 again, the dormant exact declaration revives.
      form.pushArray('tags', '')
      await expect(form.submit()).rejects.toEqual([{ path: 'tags.0', messages: ['必填'] }])
      form.setValue('tags.0', 'world')
      await expect(form.submit()).resolves.toEqual({ tags: ['world'] })
    })

    it('does not resurrect exact-index declarations onto a shorter non-empty array or sparse hole', async () => {
      const form = createEngine<{ tags: string[] }>({
        initialValues: { tags: ['a', 'b'] },
        fields: { 'tags.1': { required: true, omit: true } },
      })
      expect(form.getSubmitValues()).toEqual({ tags: ['a'] })

      form.removeArray('tags', 1)
      expect(form.getValue('tags')).toEqual(['a'])
      await expect(form.submit()).resolves.toEqual({ tags: ['a'] })

      // Sparse delete creating a hole at index 0 must not revive a dormant declaration on that hole.
      const sparseForm = createEngine<{ tags: string[] }>({
        initialValues: { tags: ['only'] },
        fields: { 'tags.0': { required: true } },
      })
      sparseForm.removeArray('tags', 0)
      sparseForm.pushArray('tags', 'temp')
      sparseForm.setValue('tags.0', '')
      await expect(sparseForm.submit()).rejects.toEqual([{ path: 'tags.0', messages: ['必填'] }])
      sparseForm.removeArray('tags', 0)
      await expect(sparseForm.submit()).resolves.toEqual({ tags: [] })
    })

    it('never traverses prototype or built-in length properties in arrayLengthAt or expandTemplate', async () => {
      const form = createEngine<any>({
        initialValues: {
          user: {},
          items: ['ok'],
          rows: [{}],
        },
        fields: {
          'user.toString.*': { required: true },
          'user.constructor.*': { required: true },
          'items.length.*': { required: true },
          'rows.*.toString.*': { required: true },
          'rows.*.constructor.*': { required: true },
          'rows.0.toString.*': { required: true },
        },
      })
      expect(await fieldErrorsOf(form.validate())).toEqual([])
      await expect(form.submit()).resolves.toEqual({
        user: {},
        items: ['ok'],
        rows: [{}],
      })
    })
  })

  describe('2. indexed-prefix item templates across move / swap / tree operations', () => {
    it('keeps indexed-prefix templates (rows.0.tags.*) scoped to index 0 after swapArray and moveArray', async () => {
      const form = createEngine({
        initialValues: {
          rows: [
            { id: 'r0', tags: [''] },
            { id: 'r1', tags: [''] },
          ],
        },
        fields: {
          'rows.0.tags.*': {
            required: true,
            title: 'First Row Tag',
            omit: true,
            enum: ['alpha', 'beta'],
          },
        },
      })

      expect(form.binding('rows.0.tags.0').title).toBe('First Row Tag')
      expect(form.binding('rows.0.tags.0').required).toBe(true)
      expect(form.binding('rows.0.tags.0').omit).toBe(true)
      expect(form.binding('rows.1.tags.0').title).toBeUndefined()
      expect(form.binding('rows.1.tags.0').required).toBe(false)

      form.swapArray('rows', 0, 1)

      // Row r1 now sits at rows.0 and receives rows.0.tags.*; moved row r0 at rows.1 is stripped of it.
      expect(form.binding('rows.0.tags.0').title).toBe('First Row Tag')
      expect(form.binding('rows.0.tags.0').required).toBe(true)
      expect(form.binding('rows.0.tags.0').omit).toBe(true)
      expect(form.binding('rows.0.tags.0').options).toEqual([
        { label: 'alpha', value: 'alpha' },
        { label: 'beta', value: 'beta' },
      ])

      expect(form.binding('rows.1.tags.0').title).toBeUndefined()
      expect(form.binding('rows.1.tags.0').required).toBe(false)
      expect(form.binding('rows.1.tags.0').omit).toBe(false)
      expect(form.binding('rows.1.tags.0').options).toEqual([])

      const errors = await fieldErrorsOf(form.validate())
      expect(errors).toEqual([{ path: 'rows.0.tags.0', messages: ['必填'] }])

      // Fix rows.0.tags.0 and moveArray back: only rows.0.tags.0 is omitted & required.
      form.setValue('rows.0.tags.0', 'alpha')
      form.moveArray('rows', 0, 1)
      // Now r0 (with tags: ['']) is back at rows.0, and r1 (with tags: ['alpha']) is at rows.1.
      expect(await fieldErrorsOf(form.validate())).toEqual([{ path: 'rows.0.tags.0', messages: ['必填'] }])
      expect(form.getSubmitValues()).toEqual({
        rows: [
          { id: 'r0', tags: [] },
          { id: 'r1', tags: ['alpha'] },
        ],
      })
    })

    it('re-evaluates fallback wildcard templates (rows.*.tags.*) when a row leaves rows.0.tags.*', async () => {
      const form = createEngine({
        initialValues: {
          rows: [
            { id: 'r0', tags: ['ab'] },
            { id: 'r1', tags: ['ab'] },
          ],
        },
        fields: {
          'rows.0.tags.*': {
            required: true,
            title: 'First Row Tag',
            disabled: false,
            rules: [{ minLength: 5, message: 'Row 0 min 5' }],
          },
          'rows.*.tags.*': {
            required: false,
            title: 'Any Row Tag',
            disabled: false,
            rules: [{ minLength: 2, message: 'Any row min 2' }],
          },
        },
      })

      expect(form.binding('rows.0.tags.0').title).toBe('First Row Tag')
      expect(form.binding('rows.1.tags.0').title).toBe('Any Row Tag')
      expect(await fieldErrorsOf(form.validate())).toEqual([{ path: 'rows.0.tags.0', messages: ['Row 0 min 5'] }])

      form.swapArray('rows', 0, 1)

      expect(form.binding('rows.0.tags.0').title).toBe('First Row Tag')
      expect(form.binding('rows.0.tags.0').required).toBe(true)
      expect(form.binding('rows.1.tags.0').title).toBe('Any Row Tag')
      expect(form.binding('rows.1.tags.0').required).toBe(false)
      // Moved row at rows.1 now passes minLength: 2, while new row at rows.0 fails minLength: 5.
      expect(form.binding('rows.1.tags.0').errors).toEqual([])
      expect(await fieldErrorsOf(form.validate())).toEqual([{ path: 'rows.0.tags.0', messages: ['Row 0 min 5'] }])
    })

    it('strips indexed tree branch templates when a child node moves to another parent', async () => {
      type Node = { id: string; name: string; children: Node[] }
      const form = createEngine<{ menus: Node[] }>({
        initialValues: {
          menus: [
            { id: 'p0', name: 'P0', children: [{ id: 'c0', name: '', children: [] }] },
            { id: 'p1', name: 'P1', children: [] },
          ],
        },
        trees: { menus: { childrenKey: 'children', rowKey: 'id' } },
        fields: {
          'menus.0.children.*.name': { required: true, title: 'First Branch Child' },
        },
      })
      expect(form.binding('menus.0.children.0.name').title).toBe('First Branch Child')
      expect(form.moveTree('menus', [0, 0], [1, 0]).ok).toBe(true)
      expect(form.binding('menus.1.children.0.name').title).toBeUndefined()
      expect(form.binding('menus.1.children.0.name').required).toBe(false)
      expect(await fieldErrorsOf(form.validate())).toEqual([])
    })
  })

  describe('3. stripDeclaration clears field-level schemaErrors and warnings on moved rows', () => {
    const emailStandardSchema: StandardSchemaV1<string> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (val) =>
          typeof val === 'string' && val.includes('@')
            ? { value: val }
            : { issues: [{ message: 'Invalid email via schema' }] },
      },
    }

    it('clears field-level Standard Schema errors and warning messages when rows.0.contact moves to rows.1.contact', async () => {
      const form = createEngine({
        initialValues: {
          rows: [
            { id: 'r0', contact: 'not-an-email' },
            { id: 'r1', contact: 'ok@example.com-long-enough' },
          ],
        },
        fields: {
          'rows.0.contact': {
            rules: [
              emailStandardSchema,
              { minLength: 20, level: 'warning', message: 'Row 0 warn' },
            ],
          },
        },
      })

      expect(await fieldErrorsOf(form.validate())).toEqual([
        { path: 'rows.0.contact', messages: ['Invalid email via schema'] },
      ])
      expect(form.binding('rows.0.contact').warnings).toEqual(['Row 0 warn'])
      expect(form.canSubmit).toBe(false)

      form.swapArray('rows', 0, 1)

      // Moved row r0 at rows.1.contact lost its exact declaration, so both schemaErrors and warnings must clear immediately.
      expect(form.binding('rows.1.contact').errors).toEqual([])
      expect(form.binding('rows.1.contact').warnings).toEqual([])
      form.batch((d) => {
        expect(d.rows[1].contact.$errors).toEqual([])
        expect(d.rows[1].contact.$warnings).toEqual([])
      })
      expect(form.errors).toEqual([])
      expect(form.canSubmit).toBe(true)

      await expect(form.submit()).resolves.toEqual({
        rows: [
          { id: 'r1', contact: 'ok@example.com-long-enough' },
          { id: 'r0', contact: 'not-an-email' },
        ],
      })
    })

    it('also clears nested relative issues from an object-level Standard Schema when that declared row moves', async () => {
      const addrSchema: StandardSchemaV1<{ city: string }> = {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: (val) =>
            (val as { city?: string })?.city
              ? { value: val as { city: string } }
              : { issues: [{ path: ['city'], message: 'City required on row 0' }] },
        },
      }
      const form = createEngine({
        initialValues: {
          rows: [
            { id: 'r0', addr: { city: '' } },
            { id: 'r1', addr: { city: 'Shanghai' } },
          ],
        },
        fields: {
          'rows.0.addr': { rules: addrSchema },
        },
      })

      expect(await fieldErrorsOf(form.validate())).toEqual([
        { path: 'rows.0.addr.city', messages: ['City required on row 0'] },
      ])
      expect(form.canSubmit).toBe(false)

      form.swapArray('rows', 0, 1)

      expect(form.errors).toEqual([])
      expect(form.canSubmit).toBe(true)
      await expect(form.submit()).resolves.toEqual({
        rows: [
          { id: 'r1', addr: { city: 'Shanghai' } },
          { id: 'r0', addr: { city: '' } },
        ],
      })
    })
  })

  describe('4. overlapping JSX leases & in-place lease updates', () => {
    it('preserves active JSX rules, required, and flags when an overlapping mount releases', async () => {
      const form = createEngine({ initialValues: { email: 'ab' } })

      // Old tab/step still exiting while new tab/step has already mounted on the same path:
      const exitingLease = form.mountJsxField('email', {
        required: true,
        omit: true,
        rules: [{ minLength: 5, message: 'Min 5' }],
      })
      const activeLease = form.mountJsxField('email', {
        required: true,
        omit: true,
        rules: [{ minLength: 3, message: 'Min 3' }],
      })

      // Exiting mount unmounts AFTER active mount acquired its lease:
      form.releaseJsxField('email', exitingLease)

      expect(form.binding('email').required).toBe(true)
      expect(form.binding('email').omit).toBe(true)
      expect(form.getSubmitValues()).toEqual({})
      expect(await fieldErrorsOf(form.validate())).toEqual([{ path: 'email', messages: ['Min 3'] }])

      // Releasing the active mount finally restores the unmounted baseline.
      form.releaseJsxField('email', activeLease)
      expect(form.binding('email').required).toBe(false)
      expect(form.binding('email').omit).toBe(false)
      expect(form.getSubmitValues()).toEqual({ email: 'ab' })
      expect(await fieldErrorsOf(form.validate())).toEqual([])
    })

    it('isolates overlapping flag-only leases (<ObjectField omit> alongside useField({ disabled }))', () => {
      const form = createEngine({ initialValues: { addr: { city: 'SH' } } })
      const objectLease = form.mountJsxField('addr', { omit: true })
      const hookLease = form.mountJsxField('addr', { disabled: true })

      expect(form.binding('addr').omit).toBe(true)
      expect(form.binding('addr').disabled).toBe(true)
      expect(form.getSubmitValues()).toEqual({})

      // Releasing hookLease's flags keeps objectLease's omit: true intact.
      form.releaseJsxFlags('addr', hookLease)
      expect(form.binding('addr').disabled).toBe(false)
      expect(form.binding('addr').omit).toBe(true)
      expect(form.getSubmitValues()).toEqual({})

      // Releasing objectLease's flags clears omit.
      form.releaseJsxFlags('addr', objectLease)
      expect(form.binding('addr').omit).toBe(false)
      expect(form.getSubmitValues()).toEqual({ addr: { city: 'SH' } })
    })

    it('supports in-place lease updates via Symbol.for("shikiform.jsxLease") and migrates .path across row moves', async () => {
      const held = gate()
      let aborted = false
      const asyncRule = {
        validator: (_v: unknown, ctx: ValidateCtx) => {
          ctx.signal?.addEventListener('abort', () => { aborted = true })
          return held.promise.then(() => null)
        },
      }
      const form = createEngine({
        initialValues: { rows: [{ id: 'a', email: 'x' }, { id: 'b', email: 'y' }] },
      })

      const lease1 = form.mountJsxField('rows.0.email', {
        required: true,
        disabled: false,
        omit: true,
        rules: [asyncRule],
      }) as { path: string }
      const otherLease = form.mountJsxField('rows.0.email', { visible: true }) as { path: string }

      const validating = form.validate('rows.0.email')
      expect(form.binding('rows.0.email').validating).toBe(true)

      // Update lease1 in place: drop `omit` (undefined) without calling releaseJsxField or aborting `asyncRule`!
      const updated = form.mountJsxField('rows.0.email', {
        required: true,
        disabled: false,
        omit: undefined,
        rules: [asyncRule],
        [JSX_LEASE]: lease1,
      } as any)
      expect(updated).toBe(lease1)
      expect(aborted).toBe(false)
      expect(form.binding('rows.0.email').omit).toBe(false)
      expect(form.binding('rows.0.email').required).toBe(true)

      // Move row 0 -> row 1: both lease tokens expose the live migrated `.path`
      form.moveArray('rows', 0, 1)
      expect(lease1.path).toBe('rows.1.email')
      expect(otherLease.path).toBe('rows.1.email')

      form.releaseJsxFlags(otherLease.path, otherLease)
      expect(form.binding('rows.1.email').required).toBe(true)
      expect(aborted).toBe(false)

      held.open()
      await validating

      form.releaseJsxField(lease1.path, lease1)
      expect(form.binding('rows.1.email').required).toBe(false)
    })
  })

  describe('5. inactive.ts warning-only fields & externalErrorCount consistency', () => {
    it('does not trigger $errors watchers when hiding or disabling a field that only has warnings', async () => {
      let formErrorsTriggered = 0
      let fieldErrorsTriggered = 0
      let formWarningsTriggered = 0

      const form = createEngine({
        initialValues: { note: 'hi' },
        fields: {
          note: {
            rules: [{ minLength: 5, level: 'warning', message: 'Short note warning' }],
          },
        },
        effects: [
          defineEffects<{ note: string }>(({ watch }) => {
            watch((d) => d.$errors, () => { formErrorsTriggered += 1 })
            watch((d) => d.note.$errors, () => { fieldErrorsTriggered += 1 })
            watch((d) => d.$warnings, () => { formWarningsTriggered += 1 })
          }),
        ],
      })

      await form.validate()
      expect(form.binding('note').warnings).toEqual(['Short note warning'])
      expect(form.errors).toEqual([])
      expect(formErrorsTriggered).toBe(0)
      expect(fieldErrorsTriggered).toBe(0)
      expect(formWarningsTriggered).toBe(1)

      // Hiding a warning-only field clears warnings without dirtying :errors or note:errors!
      form.batch((d) => {
        d.note.$visible = false
      })
      expect(form.binding('note').warnings).toEqual([])
      expect(formWarningsTriggered).toBe(2)
      expect(formErrorsTriggered).toBe(0)
      expect(fieldErrorsTriggered).toBe(0)
    })

    it('decrements store.externalErrorCount when hiding or disabling a field with externalErrors', () => {
      const form = createEngine({
        initialValues: { secret: 'bad', other: 'ok' },
      })
      const store = (form as any).store

      form.setErrors({ secret: 'Server rejected secret' })
      expect(store.externalErrorCount).toBe(1)
      expect(form.canSubmit).toBe(false)

      form.batch((d) => {
        d.secret.$disabled = true
      })
      expect(store.externalErrorCount).toBe(0)
      expect(form.errors).toEqual([])
      expect(form.canSubmit).toBe(true)

      // Re-enabling secret must not resurrect the cleared external error.
      form.batch((d) => {
        d.secret.$disabled = false
      })
      expect(store.externalErrorCount).toBe(0)
      expect(form.errors).toEqual([])
      expect(form.canSubmit).toBe(true)
    })
  })

  describe('6. validator stale-snapshot retry & noteReplacement on shownErrors', () => {
    it('retries mid-flight rule changes against a fresh store.values snapshot when the field value changed', async () => {
      const started = gate()
      const held = gate()
      const seenByReplacement: unknown[] = []

      const form = createEngine({
        initialValues: { code: 'stale' },
        fields: {
          code: {
            rules: {
              validator: async () => {
                started.open()
                await held.promise
                return 'old rule error'
              },
            },
          },
        },
      })

      const checking = form.validate('code')
      await started.promise

      // Reaction/batch updates BOTH value AND rules while the scoped check is in flight:
      form.batch((d) => {
        d.code.$value = 'fresh'
        d.code.$rules = [
          {
            validator: async (val) => {
              seenByReplacement.push(val)
              return val === 'fresh' ? null : `saw stale ${String(val)}`
            },
          },
        ]
      })

      held.open()
      await expect(checking).resolves.toBe('fresh')
      expect(seenByReplacement).toEqual(['fresh'])
      expect(form.errors).toEqual([])
    })

    it('re-validates and clears shown child errors when a parent object or array is replaced', async () => {
      const form = createEngine({
        initialValues: {
          user: { name: '', email: 'invalid' },
        },
        fields: {
          'user.name': { required: true },
          'user.email': { rules: { format: 'email' } },
        },
      })

      const initialErrors = await fieldErrorsOf(form.validate())
      expect(initialErrors.map((e) => e.path).sort()).toEqual(['user.email', 'user.name'])
      expect(form.canSubmit).toBe(false)

      // Replacing parent subtree via setValue clears stale shown errors on descendants once settled.
      form.setValue('user', { name: 'Ada', email: 'ada@example.com' })
      // Wait a microtask for validateDetached passes to complete
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()

      expect(form.errors).toEqual([])
      expect(form.canSubmit).toBe(true)
    })

    it('re-validates a replaced object field itself (field.path === path) without double-running its validator', async () => {
      const checkSpy = vi.fn((val: unknown) =>
        (val as { ok?: boolean })?.ok ? null : 'Profile incomplete',
      )
      const form = createEngine<{ profile: { ok: boolean } }>({
        initialValues: { profile: { ok: false } },
        fields: {
          profile: {
            rules: { validator: (val: unknown) => checkSpy(val) },
          },
        },
      })

      expect(await fieldErrorsOf(form.validate())).toEqual([
        { path: 'profile', messages: ['Profile incomplete'] },
      ])
      expect(form.canSubmit).toBe(false)
      checkSpy.mockClear()

      // 1. Draft replacement inside batch (no descendant fields in store.parents!)
      form.batch((d) => {
        d.profile.$value = { ok: true }
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()

      expect(checkSpy).toHaveBeenCalledTimes(1)
      expect(form.errors).toEqual([])
      expect(form.canSubmit).toBe(true)

      // 2. Make invalid again, then replace via external setValue: still runs validator exactly once
      form.setValue('profile', { ok: false })
      expect(await fieldErrorsOf(form.validate())).toEqual([
        { path: 'profile', messages: ['Profile incomplete'] },
      ])
      checkSpy.mockClear()

      form.setValue('profile', { ok: true })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()

      expect(checkSpy).toHaveBeenCalledTimes(1)
      expect(form.errors).toEqual([])
      expect(form.canSubmit).toBe(true)
    })
  })

  describe('7. preserve canMove across FormOptions.trees and TreeOps.entries() / forkOptions()', () => {
    type MenuNode = { uid: string; title: string; items?: MenuNode[] }
    type Values = { section: { menus: MenuNode[] } }

    it('accepts canMove in FormOptions.trees and preserves it through forkOptions for shadow forms', () => {
      const canMove: NonNullable<NonNullable<FormOptions<Values>['trees']>['section.menus']>['canMove'] = ({ to }) =>
        to.length > 1 ? 'Cannot nest deeper than root' : null

      const host = createForm<Values>({
        initialValues: {
          section: {
            menus: [
              { uid: 'm1', title: 'One', items: [] },
              { uid: 'm2', title: 'Two', items: [] },
            ],
          },
        },
        trees: {
          'section.menus': {
            childrenKey: 'items',
            rowKey: 'uid',
            canMove,
          },
        },
      })

      const hostEngine = engineOf(host)
      expect(hostEngine.moveTree('section.menus', [1], [0, 0])).toEqual({
        ok: false,
        reason: 'Cannot nest deeper than root',
      })

      const forked = hostEngine.forkOptions('section')
      expect(forked.trees?.menus).toEqual({
        childrenKey: 'items',
        rowKey: 'uid',
        canMove,
      })

      const shadowEngine = createEngine(forked)
      expect(shadowEngine.moveTree('menus', [1], [0, 0])).toEqual({
        ok: false,
        reason: 'Cannot nest deeper than root',
      })
      expect(shadowEngine.moveTree('menus', [1], [0])).toEqual({ ok: true })
      expect(shadowEngine.getValue('menus').map((m: MenuNode) => m.uid)).toEqual(['m2', 'm1'])
    })
  })
})
