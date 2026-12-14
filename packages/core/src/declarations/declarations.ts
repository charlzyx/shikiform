import { asOptions, toEnumBinding, type EnumBinding, type EnumOption } from '../enum/enum-source'
import { arrayIndex, hasArrayIndex } from '../shared/dense-array'
import { hasOwn } from '../shared/has-own'
import { normalizePath, parentPath } from '../shared/path'
import { FLAG_NAMES, type FlagName } from '../state/flags'
import { normalizeUiSpec, type FieldModel, type UiKey } from '../state/field-model'
import type { FieldStore } from '../state/field-store'
import type { Notifier } from '../state/notifier'
import type { FieldSpec, ValidateTrigger } from '../types'
import { normalizeRules, type Rule, type RulesInput } from '../validation/rules'
import type { Validator } from '../validation/validator'
import {
  arrayLengthAt,
  compareTemplateSpecificity,
  createJsxLease,
  createTemplateEntry,
  expandTemplate,
  isJsxLease,
  isTemplatePath,
  JSX_LEASE,
  leaseHasState,
  reduceJsxLeases,
  rulesFromSpec,
  shallowSame,
  singlePath,
  templateMatches,
  type JsxLease,
  type JsxLeaseToken,
  type TemplateEntry,
} from './templates'

export type { JsxLeaseToken }

export type RegisterSpec = FieldSpec & {
  trigger?: ValidateTrigger[]; validator?: Rule['validator']; warning?: Rule['validator']
  rules?: RulesInput; jsx?: boolean
}

/**
 * Precedence for `rules` / `required`: reaction (`$rules`, `$required`) > JSX mount (lease) >
 * exact declaration (`fields`, `registerField`) > item template (`rows.*.name`).
 * Exact declarations stay on their path across moves and go dormant while their slot is absent (#8).
 */
export class Declarations {
  /** Item templates (`rows.*.name`). Expanded onto every current index. */
  private itemTemplates: TemplateEntry[] = []
  private templateSeq = 0
  /** Active per-mount JSX leases on each field model. */
  private jsxLeases = new WeakMap<FieldModel, JsxLease[]>()
  /** Declarations whose exact row or container is currently absent. */
  private dormantDeclarations = new Map<string, FieldSpec>()
  /** Moved models that lost an exact declaration or stale template; their messages are recomputed after restructure. */
  private strippedPaths = new Set<string>()
  /** Moved models whose stripped rules carried a field-level Standard Schema. */
  private strippedSchemaPaths = new Set<string>()
  /** Paths vacated or dropped during reindex that may need templates re-applied when occupied again. */
  private recheckPaths = new Set<string>()
  /** Hooked by FormEngine so `fields.x.enum: EnumSource | EnumBinding` triggers async loading. */
  onDeclaredEnum?: (path: string, binding: EnumBinding) => void
  onDiscardedEnumLoad?: (field: FieldModel) => void

  constructor(
    private readonly store: FieldStore<any>,
    private readonly notifier: Notifier,
    private readonly validator: Validator,
    private readonly initialFields?: Record<string, FieldSpec | undefined>,
  ) {
    store.onCreate = (path) => {
      const declaration = this.dormantDeclarations.get(path)
      if (declaration && this.canRevive(path)) {
        this.dormantDeclarations.delete(path)
        this.registerField(path, declaration)
      }
    }
    // An array / tree change drops models under rows that disappeared and re-keys models under rows that moved.
    // An exact declaration is path-keyed configuration, not row state: park it on its old path, strip it from a
    // moved model, and re-register it when the path is occupied again (#8, path-scoped since 2026-10-30).
    store.onReindex = (result, oldIds, newIds) => {
      this.validator.reindexSchema(oldIds, newIds)
      const { dropped, moved } = result
      if (dropped.some((model) => model.enumOptions) || moved.some(({ model }) => model.enumOptions)) store.enumVersion += 1
      let skipChanged = false
      for (const model of dropped) {
        if (model.computed || store.own(model.path, 'omit') === true) skipChanged = true
        if (model.externalErrors.length) store.externalErrorCount = Math.max(0, store.externalErrorCount - 1)
        this.validator.discardInflight(model)
        this.onDiscardedEnumLoad?.(model)
        if (model.declaration) this.dormantDeclarations.set(model.path, model.declaration)
        this.notifier.prunePath(model.path)
      }
      if (oldIds.size > newIds.size) {
        const liveRowPaths = new Set(newIds.values())
        for (const oldPath of oldIds.values()) {
          if (!liveRowPaths.has(oldPath)) {
            this.notifier.prunePath(oldPath)
            this.store.parents.delete(oldPath)
          }
        }
      }
      for (const { from, model } of moved) {
        if (model.computed || store.own(model.path, 'omit') === true) skipChanged = true
        const tplChanged = this.templateMembershipChanged(from, model)
        if (model.declaration) {
          this.dormantDeclarations.set(from, model.declaration)
          this.stripDeclaration(model)
        }
        if (tplChanged) this.stripTemplate(model)
      }
      if (skipChanged) store.skipVersion += 1
      if (this.itemTemplates.length && (dropped.length || moved.length)) {
        const occupied = new Set<string>()
        for (const { model } of moved) occupied.add(model.path)
        for (const model of dropped) {
          if (!occupied.has(model.path)) this.recheckPaths.add(model.path)
        }
        for (const { from } of moved) {
          if (!occupied.has(from)) this.recheckPaths.add(from)
        }
      }
    }
    store.onRestructure = () => this.applyItemTemplates()
  }

  private templateMembershipChanged(from: string, model: FieldModel): boolean {
    for (const tpl of this.itemTemplates) {
      const had = tpl.applied.has(model) || templateMatches(tpl.pattern, from)
      if (had !== templateMatches(tpl.pattern, model.path)) return true
    }
    return false
  }

  /** Remove what an exact declaration put on a model that moved off the declared path. Lower layers refill it. */
  private stripDeclaration(field: FieldModel): void {
    const spec = field.declaration!
    field.declaration = undefined
    if (field.declaredRules !== undefined) {
      const hadSchema = !field.rulesFromEffect && field.jsxRules === undefined && field.rules.some((rule) => rule.schema)
      field.declaredRules = undefined
      if (!field.rulesFromEffect && field.jsxRules === undefined) {
        this.validator.setRules(field, [])
        if (hadSchema) this.strippedSchemaPaths.add(field.path)
      }
    }
    if (field.declaredRequired !== undefined) {
      field.declaredRequired = undefined
      if (!field.requiredFromEffect && field.jsxRequired === undefined) this.store.setRequired(field, false)
    }
    const cleared: FlagName[] = []
    for (const name of FLAG_NAMES) {
      if (spec[name] === undefined || field.flags[name].declared === undefined) continue
      field.flags[name].declared = undefined
      cleared.push(name)
    }
    if (cleared.length) this.validator.noteFlags(field.path, cleared)
    if ((spec as RegisterSpec).trigger) field.triggers = undefined
    if (spec.asyncDebounceMs !== undefined) field.asyncDebounceMs = undefined
    if (spec.enum && !field.enumFromEffect && field.jsxEnum === undefined) {
      this.onDiscardedEnumLoad?.(field)
      this.store.setEnumOptions(field, undefined)
    }
    if (field.uiDeclared) {
      const next = { ...field.uiDeclared }
      for (const key of Object.keys(normalizeUiSpec(spec))) delete next[key as keyof typeof next]
      field.uiDeclared = Object.keys(next).length ? next : undefined
    }
    for (const tpl of this.itemTemplates) tpl.applied.delete(field)
    this.strippedPaths.add(field.path)
  }

  /** Remove template-derived state from a moved model whose matching template set changed. */
  private stripTemplate(field: FieldModel): void {
    field.templateApplied = false
    if (!field.rulesFromEffect && field.declaredRules === undefined && field.jsxRules === undefined && field.rules.length) {
      if (field.rules.some((rule) => rule.schema)) this.strippedSchemaPaths.add(field.path)
      this.validator.setRules(field, [])
    }
    if (!field.requiredFromEffect && field.declaredRequired === undefined && field.jsxRequired === undefined && field.required) {
      this.store.setRequired(field, false)
    }
    const cleared: FlagName[] = []
    for (const name of FLAG_NAMES) {
      if (field.declaration?.[name] !== undefined || field.flags[name].declared === undefined) continue
      field.flags[name].declared = undefined
      cleared.push(name)
    }
    if (cleared.length) this.validator.noteFlags(field.path, cleared)
    if (!field.enumFromEffect && field.jsxEnum === undefined && field.declaration?.enum === undefined && (field.enumOptions !== undefined || field.enumLoading)) {
      this.onDiscardedEnumLoad?.(field)
      this.store.setEnumOptions(field, undefined)
    }
    if (field.uiDeclared) {
      const exactUi = field.declaration ? normalizeUiSpec(field.declaration, `fields['${field.path}']`) : undefined
      field.uiDeclared = exactUi && Object.keys(exactUi).length ? exactUi : undefined
    }
    for (const tpl of this.itemTemplates) tpl.applied.delete(field)
    this.strippedPaths.add(field.path)
  }

  private canRevive(path: string): boolean {
    const parent = parentPath(path)
    const container = parent ? this.store.getValue(parent) : this.store.values
    if (container == null || typeof container !== 'object') return false
    if (Array.isArray(container)) {
      const idx = arrayIndex(parent ? path.slice(parent.length + 1) : path)
      return idx !== undefined && hasArrayIndex(container, idx)
    }
    return true
  }

  /** Re-register dormant exact declarations whose parent value (and array index, if in an array) exists again. */
  reviveDormant(): void {
    if (!this.dormantDeclarations.size) return
    for (const [path, declaration] of [...this.dormantDeclarations]) {
      if (!this.canRevive(path)) continue
      this.dormantDeclarations.delete(path)
      this.registerField(path, declaration)
    }
  }

  registerField(path: string, spec: RegisterSpec = {}): void {
    path = normalizePath(path)
    if (isTemplatePath(path)) {
      const index = this.itemTemplates.findIndex((tpl) => tpl.pattern === path)
      const prev = index >= 0 ? this.itemTemplates[index] : undefined
      const entry = createTemplateEntry(path, spec, prev?.order ?? ++this.templateSeq, prev)
      if (index >= 0) this.itemTemplates[index] = entry
      else this.itemTemplates.push(entry)
      for (const other of this.itemTemplates) {
        if (other !== entry && compareTemplateSpecificity(entry, other) < 0) {
          other.applied = new WeakSet()
          other.initialized = false
        }
      }
      this.applyItemTemplates()
      return
    }
    const field = this.store.ensure(path)
    // Undefined options are no-ops here, just as in applyFieldFlags below.
    if (!spec.jsx) {
      const cleaned = Object.fromEntries(Object.entries(spec).filter(([, value]) => value !== undefined))
      if (Object.keys(cleaned).length > 0 && this.dormantDeclarations.has(path)) {
        const dormant = this.dormantDeclarations.get(path)!
        this.dormantDeclarations.delete(path)
        field.declaration = { ...dormant, ...field.declaration, ...cleaned }
      } else if (Object.keys(cleaned).length > 0 || field.declaration !== undefined) {
        field.declaration = { ...field.declaration, ...cleaned }
      }
    }
    this.applyFieldFlags(field, spec, 'explicit')
    this.applyUi(field, spec, 'explicit')
    const rules = rulesFromSpec(spec, field.declaredRules ?? field.rules, `fields['${path}']`)
    if (rules) {
      field.declaredRules = rules.slice()
      if (!field.rulesFromEffect && field.jsxRules === undefined && this.validator.setRules(field, rules)) {
        this.notifier.bumpPath(path)
      }
    }
    if (spec.required !== undefined) {
      field.declaredRequired = spec.required
      if (!field.requiredFromEffect && field.jsxRequired === undefined && this.store.setRequired(field, spec.required)) {
        this.notifier.bumpPath(path)
      }
    }
  }

  mountJsxField(path: string, spec: FieldSpec = {}): JsxLeaseToken {
    path = normalizePath(path)
    const field = this.store.ensure(path)
    let list = this.jsxLeases.get(field)
    if (!list) this.jsxLeases.set(field, (list = []))
    const prev = (spec as Record<symbol, unknown>)[JSX_LEASE]
    let lease: JsxLease
    if (isJsxLease(prev) && prev.field === field) {
      lease = prev
      if (!list.includes(lease)) list.push(lease)
    } else {
      lease = createJsxLease(field)
      list.push(lease)
    }
    const reg = spec as RegisterSpec
    if (reg.trigger) field.triggers = reg.trigger
    if (spec.asyncDebounceMs !== undefined) field.asyncDebounceMs = spec.asyncDebounceMs
    if (spec.enum && !field.enumFromEffect && field.jsxEnum === undefined) {
      const binding = toEnumBinding(spec.enum)
      if (binding) this.onDeclaredEnum?.(field.path, binding)
      else this.store.setEnumOptions(field, asOptions(spec.enum) ?? [])
    }
    const rules = rulesFromSpec(reg, field.declaredRules ?? field.rules, `<Field name="${path}">`)
    lease.rules = rules ? rules.slice() : undefined
    lease.required = spec.required
    lease.flags = {}
    for (const name of FLAG_NAMES) {
      if (typeof spec[name] === 'boolean') lease.flags[name] = spec[name]
    }
    if (!leaseHasState(lease)) {
      const idx = list.indexOf(lease)
      if (idx >= 0) list.splice(idx, 1)
    }
    this.syncJsxLeases(field, true)
    return lease
  }

  mountJsxFlags(path: string, spec: Pick<FieldSpec, FlagName> = {}): JsxLeaseToken {
    const prev = (spec as Record<symbol, unknown>)[JSX_LEASE]
    const next: Record<PropertyKey, unknown> = { visible: spec.visible, disabled: spec.disabled, readOnly: spec.readOnly, omit: spec.omit }
    if (prev !== undefined) next[JSX_LEASE] = prev
    return this.mountJsxField(path, next as FieldSpec)
  }

  /**
   * Restore lower layers after a JSX `<Field>` unmounts. When another overlapping lease still owns validation
   * or flags on the same model, only the released lease is removed and remaining leases stay active.
   */
  releaseJsxField(path: string, lease?: unknown): void {
    path = normalizePath(path)
    let field: FieldModel | undefined
    if (isJsxLease(lease)) {
      field = lease.field
      if (this.store.get(field.path) !== field) return
      const list = this.jsxLeases.get(field)
      if (list) {
        const idx = list.indexOf(lease)
        if (idx >= 0) list.splice(idx, 1)
      }
    } else {
      field = lease !== undefined ? (lease as FieldModel) : this.store.get(path)
      if (!field || this.store.get(field.path) !== field) return
      this.jsxLeases.delete(field)
    }
    this.syncJsxLeases(field, false)
  }

  /** Drop one JSX flag lease (or all JSX flags when `lease` is omitted) and keep any remaining active leases. */
  releaseJsxFlags(path: string, lease?: unknown): void {
    path = normalizePath(path)
    if (isJsxLease(lease)) {
      const field = lease.field
      if (this.store.get(field.path) !== field) return
      lease.flags = {}
      if (!leaseHasState(lease)) {
        const list = this.jsxLeases.get(field)
        const idx = list ? list.indexOf(lease) : -1
        if (list && idx >= 0) list.splice(idx, 1)
      }
      this.syncJsxLeases(field, false)
      return
    }
    const field = lease !== undefined ? (lease as FieldModel) : this.store.get(path)
    if (!field || this.store.get(field.path) !== field) return
    const list = this.jsxLeases.get(field)
    if (list) {
      for (let i = list.length - 1; i >= 0; i--) {
        list[i]!.flags = {}
        if (!leaseHasState(list[i]!)) list.splice(i, 1)
      }
    }
    this.syncJsxLeases(field, false)
  }

  private syncJsxLeases(field: FieldModel, fromMount: boolean): void {
    const path = field.path
    const { rules: nextRules, required: nextRequired, flags: nextFlags } = reduceJsxLeases(this.jsxLeases.get(field) ?? [])
    const changedFlags: FlagName[] = []
    for (const name of FLAG_NAMES) {
      if (field.flags[name].jsx !== nextFlags[name]) {
        field.flags[name].jsx = nextFlags[name]
        changedFlags.push(name)
      }
    }
    if (changedFlags.length) this.validator.noteFlags(path, changedFlags)
    const hadJsxRules = field.jsxRules !== undefined
    const hadJsxRequired = field.jsxRequired !== undefined
    field.jsxActive = nextRules !== undefined || nextRequired !== undefined
    field.jsxRules = nextRules ? nextRules.slice() : undefined
    field.jsxRequired = nextRequired

    let restored = false
    let rulesChanged = false
    let requiredChanged = false
    let template: FieldSpec | undefined
    const readTemplate = () => (template ??= this.templateSpec(path) ?? {})

    if (nextRules !== undefined) {
      if (!field.rulesFromEffect && this.validator.setRules(field, nextRules)) {
        rulesChanged = true
        this.notifier.bumpPath(path)
      }
    } else if (hadJsxRules && !field.rulesFromEffect) {
      restored = true
      const tpl = readTemplate()
      const fallback = field.declaredRules !== undefined
        ? field.declaredRules.slice()
        : tpl.rules !== undefined ? normalizeRules(tpl.rules, `fields['${path}']`) : []
      if (this.validator.setRules(field, fallback)) {
        rulesChanged = true
        this.notifier.bumpPath(path)
      }
    }
    if (nextRequired !== undefined) {
      if (!field.requiredFromEffect && this.store.setRequired(field, nextRequired)) {
        requiredChanged = true
        this.notifier.bumpPath(path)
      }
    } else if (hadJsxRequired && !field.requiredFromEffect) {
      restored = true
      const fallback = field.declaredRequired !== undefined ? field.declaredRequired : (readTemplate().required ?? false)
      if (this.store.setRequired(field, fallback)) {
        requiredChanged = true
        this.notifier.bumpPath(path)
      }
    }
    if (!restored && (fromMount || (!rulesChanged && !requiredChanged))) return
    this.validator.discardInflight(field)
    this.validator.syncRuleMessages(path)
    if (restored || (rulesChanged && field.rules.some((r) => r.validator || r.schema))) {
      queueMicrotask(() => {
        const current = this.store.get(field.path)
        if (!current || (restored && current.jsxActive)) return
        this.validator.validateDetached(field.path)
      })
    }
  }

  /** Declared UI state. An exact declaration replaces per key; templates layer in specificity order beneath it. */
  private applyUi(field: FieldModel, spec: FieldSpec, mode: 'explicit' | 'template', cachedUi?: Partial<Record<UiKey, unknown>>, cachedKeys?: UiKey[]): void {
    const ui = cachedUi ?? normalizeUiSpec(spec, `fields['${field.path}']`)
    const keys = cachedKeys ?? (Object.keys(ui) as UiKey[])
    if (!keys.length) return
    const exactUi = mode === 'template' && field.declaration
      ? normalizeUiSpec(field.declaration, `fields['${field.path}']`)
      : undefined
    const next = { ...field.uiDeclared }
    let changed = false
    for (const key of keys) {
      if (exactUi?.[key] !== undefined) continue
      if (shallowSame(next[key], ui[key])) continue
      next[key] = ui[key]
      changed = true
    }
    if (!changed) return
    field.uiDeclared = next
    this.notifier.bumpPath(field.path)
  }

  private applyFieldFlags(field: FieldModel, spec: FieldSpec & { trigger?: ValidateTrigger[]; jsx?: boolean }, mode: 'explicit' | 'template', tpl?: TemplateEntry): void {
    if (mode === 'explicit') {
      if (spec.trigger) field.triggers = spec.trigger
      if (spec.asyncDebounceMs !== undefined) field.asyncDebounceMs = spec.asyncDebounceMs
      if (spec.enum && !field.enumFromEffect && field.jsxEnum === undefined) {
        const binding = toEnumBinding(spec.enum)
        if (binding) this.onDeclaredEnum?.(field.path, binding)
        else this.store.setEnumOptions(field, asOptions(spec.enum) ?? [])
      }
    } else if (spec.enum && !field.enumFromEffect && field.jsxEnum === undefined && field.declaration?.enum === undefined) {
      // `rows.*.status: { enum }`: templates layer in specificity order where no exact declaration or effect set one.
      if (tpl && !tpl.enumReady) {
        tpl.enumReady = true
        tpl.enumBinding = toEnumBinding(spec.enum)
        if (!tpl.enumBinding) tpl.enumOptions = asOptions(spec.enum) ?? []
      }
      const binding = tpl ? tpl.enumBinding : toEnumBinding(spec.enum)
      if (binding) {
        this.onDeclaredEnum?.(field.path, binding)
      } else {
        this.store.setEnumOptions(field, tpl?.enumOptions ?? asOptions(spec.enum) ?? [])
        this.notifier.bumpPath(field.path)
      }
    }
    const changed: FlagName[] = []
    for (const name of FLAG_NAMES) {
      const value = spec[name]
      if (typeof value !== 'boolean') continue
      if (spec.jsx) {
        if (field.flags[name].jsx === value) continue
        field.flags[name].jsx = value
        changed.push(name)
        continue
      }
      // Templates layer in specificity order where no exact declaration set one. A reaction layer stays on top.
      if (mode === 'template' && field.declaration?.[name] !== undefined) continue
      if (field.flags[name].declared === value) continue
      field.flags[name].declared = value
      changed.push(name)
    }
    if (changed.length) this.validator.noteFlags(field.path, changed)
  }

  /**
   * Copy item templates onto indexes that exist right now, and drop template instances that no longer do.
   * Exact declarations go dormant when their slot leaves and revive when the slot exists again (#8).
   */
  applyItemTemplates(): void {
    this.reviveDormant()
    this.applyTemplates()
    if (this.strippedSchemaPaths.size) {
      const schemaPaths = [...this.strippedSchemaPaths]
      this.strippedSchemaPaths.clear()
      for (const path of schemaPaths) this.validator.clearSchemaMessages(path, true)
    }
    if (!this.strippedPaths.size) return
    const paths = [...this.strippedPaths]
    this.strippedPaths.clear()
    for (const path of paths) {
      const field = this.store.get(path)
      if (!field) continue
      this.notifier.bumpPath(path)
      if (field.errors.length || field.warnings.length) this.validator.syncRuleMessages(path)
    }
  }

  private orderedTemplates(): TemplateEntry[] {
    return this.itemTemplates.length > 1 ? [...this.itemTemplates].sort(compareTemplateSpecificity) : this.itemTemplates
  }

  private applyTemplates(): void {
    if (!this.itemTemplates.length) {
      this.recheckPaths.clear()
      return
    }
    const ordered = this.orderedTemplates()
    const stale: { tpl: TemplateEntry; path: string }[] = []
    const singleRanges = new Map<TemplateEntry, { start: number; end: number }>()

    for (const tpl of ordered) {
      if (tpl.single) {
        const len = arrayLengthAt(this.store.values, tpl.single.prefixParts)
        const prevLen = tpl.single.lastLen
        tpl.single.lastLen = len
        if (len < prevLen) {
          for (let i = len; i < prevLen; i++) stale.push({ tpl, path: singlePath(tpl.single, i) })
        }
        const start = tpl.initialized ? prevLen : 0
        if (start < len) singleRanges.set(tpl, { start, end: len })
      } else {
        const prev = tpl.livePaths!
        const next = new Set(expandTemplate(tpl.pattern, this.store.values))
        tpl.livePaths = next
        for (const path of prev) {
          if (!next.has(path)) stale.push({ tpl, path })
        }
      }
    }

    if (stale.length) {
      for (const { tpl, path } of stale) {
        const field = this.store.get(path)
        if (!field || !field.templateApplied) continue
        if (field.declaredRules !== undefined || field.declaredRequired !== undefined) continue
        if (this.itemTemplates.length > 1 && this.isLiveInOtherTemplate(tpl, path)) continue
        if (field.declaration) this.dormantDeclarations.set(path, field.declaration)
        this.validator.dropField(path)
      }
    }

    const candidates = new Set<string>(this.recheckPaths)
    this.recheckPaths.clear()
    for (const path of this.strippedPaths) candidates.add(path)

    for (const tpl of ordered) {
      if (tpl.single) {
        const range = singleRanges.get(tpl)
        if (range) {
          for (let i = range.start; i < range.end; i++) this.applyTemplateSpec(singlePath(tpl.single, i), tpl)
        }
        if (candidates.size) {
          for (const path of candidates) {
            if (!templateMatches(tpl.pattern, path)) continue
            const idx = Number(path.split('.')[tpl.single.prefixParts.length])
            if (idx < tpl.single.lastLen) this.applyTemplateSpec(path, tpl)
          }
        }
      } else {
        for (const path of tpl.livePaths!) this.applyTemplateSpec(path, tpl)
      }
      tpl.initialized = true
    }
  }

  private isLiveInOtherTemplate(except: TemplateEntry, path: string): boolean {
    for (const other of this.itemTemplates) {
      if (other === except || !templateMatches(other.pattern, path)) continue
      if (other.single) {
        const idx = Number(path.split('.')[other.single.prefixParts.length])
        if (idx < other.single.lastLen) return true
      } else if (other.livePaths?.has(path)) {
        return true
      }
    }
    return false
  }

  private applyTemplateSpec(path: string, tpl: TemplateEntry): void {
    const existing = this.store.get(path)
    if (existing && tpl.applied.has(existing)) return
    const { spec } = tpl
    const field = existing ?? this.store.ensure(path)
    if (field.declaredRules === undefined && field.declaredRequired === undefined) field.templateApplied = true
    this.applyFieldFlags(field, spec, 'template', tpl)
    if (tpl.ui === undefined) {
      tpl.ui = normalizeUiSpec(spec, `fields['${path}']`)
      tpl.uiKeys = Object.keys(tpl.ui) as UiKey[]
    }
    if (tpl.uiKeys!.length) this.applyUi(field, spec, 'template', tpl.ui, tpl.uiKeys)
    if (spec.rules !== undefined && !field.rulesFromEffect && field.declaredRules === undefined && field.jsxRules === undefined) {
      const rules = (tpl.rules ??= normalizeRules(spec.rules, `fields['${path}']`))
      if (this.validator.setRules(field, rules)) {
        this.notifier.bumpPath(path)
      }
    }
    if (
      spec.required !== undefined &&
      !field.requiredFromEffect &&
      field.declaredRequired === undefined &&
      field.jsxRequired === undefined &&
      this.store.setRequired(field, spec.required)
    ) {
      this.notifier.bumpPath(path)
    }
    tpl.applied.add(field)
  }

  private exact(path: string): FieldSpec | undefined {
    return this.store.get(path)?.declaration ?? this.dormantDeclarations.get(path)
  }

  rulesAt(path: string, field: FieldModel | undefined): Rule[] {
    if (field?.path === path || field?.rulesFromEffect || field?.jsxRules !== undefined) return field.rules
    const template = this.templateSpec(path)
    const rules = template?.rules === undefined ? [] : normalizeRules(template.rules, `fields['${path}']`)
    const exact = this.exact(path) as RegisterSpec | undefined
    return exact ? rulesFromSpec(exact, rules, `fields['${path}']`) ?? rules : rules
  }

  requiredAt(path: string): boolean {
    return this.exact(path)?.required ?? this.templateSpec(path)?.required ?? false
  }

  declaredFlag(path: string, name: FlagName): boolean | undefined {
    return this.exact(path)?.[name] ?? this.templateSpec(path)?.[name]
  }

  uiAt(path: string): FieldModel['uiDeclared'] {
    return { ...normalizeUiSpec(this.templateSpec(path) ?? {}), ...normalizeUiSpec(this.exact(path) ?? {}) }
  }

  /** The enum `fields` / `registerField` or an item template gives `path` (what a released `<Field enum>` falls back to). */
  declaredEnum(path: string): EnumOption[] | undefined {
    const spec = this.exact(path)?.enum ?? this.templateSpec(path)?.enum
    if (!spec || toEnumBinding(spec)) return undefined
    return asOptions(spec) ?? []
  }

  /** Async enum binding declared via `fields` or an item template on `path`, if any. */
  declaredEnumBinding(path: string): EnumBinding | undefined {
    const spec = this.exact(path)?.enum ?? this.templateSpec(path)?.enum
    return spec ? toEnumBinding(spec) : undefined
  }

  /** Active exact declarations, dormant declarations, and item templates merged over `options.fields`. */
  entries(): Record<string, FieldSpec> {
    const out: Record<string, FieldSpec> = {}
    const isUnsafe = (key: string) => key === '__proto__' || key === 'constructor' || key === 'prototype'
    const merge = (path: string, spec: FieldSpec) => {
      if (isUnsafe(path)) return
      out[path] = hasOwn(out, path) ? { ...out[path], ...spec } : { ...spec }
    }
    for (const [rawPath, spec] of Object.entries(this.initialFields ?? {})) {
      if (spec) merge(normalizePath(rawPath), spec)
    }
    for (const [path, spec] of this.dormantDeclarations) {
      if (Object.keys(spec).length > 0 || hasOwn(out, path)) merge(path, spec)
    }
    for (const [path, model] of this.store.fields) {
      if (model.declaration && (Object.keys(model.declaration).length > 0 || hasOwn(out, path))) {
        merge(path, model.declaration)
      }
    }
    for (const { pattern, spec } of this.itemTemplates) {
      merge(pattern, spec)
    }
    return out
  }

  /** Merged template spec matching `path` in specificity order (more specific wins per key). */
  private templateSpec(path: string): FieldSpec | undefined {
    let merged: FieldSpec | undefined
    for (const tpl of this.orderedTemplates()) {
      if (!templateMatches(tpl.pattern, path)) continue
      const cleaned = Object.fromEntries(Object.entries(tpl.spec).filter(([, value]) => value !== undefined)) as FieldSpec
      merged = merged ? { ...merged, ...cleaned } : cleaned
    }
    return merged
  }
}
