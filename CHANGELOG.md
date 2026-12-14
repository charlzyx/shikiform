# Changelog

All notable changes to `@shikiform/core` and `@shikiform/react` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.9.2]

### Added

- **Browser-safe `"development"` export condition**: Emit dedicated ESM `.dev.js` builds for `@shikiform/core` (`.`, `./internal`, sharing a single split dev chunk to preserve cross-entrypoint `createForm` / `FormEngine` identity) and `@shikiform/react` (`.`) so Vite dev, Webpack 5 dev, and Next.js dev keep all `ShikiUsageError` / `ShikiConflictError` guards, dev warnings, and read-only views active in real browsers without `window.process`, while preserving 100% production dead-code elimination on default builds.
- **Complete `@shikiform/core` type re-exports from `@shikiform/react`**: Re-export the remaining 8 public core types (`ArrayPath`, `EnumConfig`, `EnumInput`, `EnumLoadContext`, `EnumPolicy`, `EnumValueOf`, `StandardSchemaV1`, `TypedEnumOption`) directly from `@shikiform/react` so `@shikiform/react` exposes 100% of `@shikiform/core`'s runtime values and types.
- **Actionable `form.$*` / `watch` / `useWatch` dev diagnostics**: Throw targeted `ShikiUsageError` hints in development when accessing `$` draft properties directly on a `FormInstance` (`form.$value`, `form.$errors`, etc.), passing `form` or a value object (`watch(draft.$value, …)`) to `watch()`, or passing `undefined` / non-selector arguments to `useWatch(...)` (`useWatch(form.$value)`), while keeping zero production bundle overhead.

### Fixed

#### Core (`@shikiform/core`)
- **Paths & Security**: Bracket-encode empty string keys `""` as `[""]` in `appendValueKey` and preserve bracket-quoted segments in `normalizePath` so property `""` never overwrites root values; reject unquoted bracket keys containing `.`, `[`, or `]` in `assertUnambiguousWritePath` and decode standard JSON/JS escape sequences in `pathSegments`; guard `comboOptions` / `comboMatch`, `forkOptions`, `arrayLengthAt`, and `expandTemplate` against `__proto__` / `constructor` / `prototype` traversal while preserving safe own-property writes in `setAt` / `deleteAt`.
- **Snapshots, Dirty Tracking & Read-only Views**: Unwrap effect drafts and cycle-safe read-only views in `snapshot()` so cyclic plain objects, arrays, `Map`s, and `Set`s clone cleanly; match bracket-encoded excluded paths via a `pathSegments` trie in `differsExcept` and `buildOmitTrie`; guard non-configurable own properties via shadow shells and target descriptor invariants in `readonly.ts`, and peel read-only views for `Map` and Set-like arguments in ES2025 `Set` methods; report live `length` descriptors and track captured element draft identities across same-pass array mutations in `patch.ts`.
- **Store, Notifier & Engine**: Keep `FieldStore.parents` chains consistent across row removals, subtree deletions, and reindexing (including bracketed descendants); maintain monotonic `Notifier` version floors across `prunePath` and iterate listener snapshots in `emit()`; abort in-flight async checks and re-validate shown errors on non-external leaf and parent-container `$value` writes; emit debounced `EnumSource` loading transitions, clear stale options before uncached fallback loads, and resolve `EnumSource.from(staticArray)` / warm-cached `EnumSource.with(params)` synchronously (including SSR and same-pass `$enum` reads).
- **Reset, Validation & Declarations**: Guard `Baseline.formDirty` cache on mid-apply exceptions, migrate row models/validators/reactions on array-splicing scoped `form.reset('rows.0')`, sync `externalErrorCount` on scoped resets and `inactive.ts`, and settle derived `reaction`s before arming `watch` sources on `form.reset(record)`; prevent `reviveDormant()` from resurrecting out-of-bounds array index declarations; strip stale indexed-prefix item templates, `schemaErrors`, and `warnings` when rows move; track per-mount JSX leases with in-place update support; avoid false `$errors` watch triggers when hiding warning-only fields; refresh stale snapshots on mid-flight rule-change retries; and preserve `canMove` in `TreeOps.entries()` and `FormOptions.trees`.

#### React (`@shikiform/react`)
- **Bindings & Concurrent/Render Safety**: Catch Zombie Child selector errors inside `useWatch` store notifications and upgrade initially empty-deps selectors from `subscribeDebug` to targeted `subscribeDep`; update JSX field leases in place when optional props become `undefined` without dropping `required` or in-flight async validations; commit `connect()` event handlers in layout effects and guard render-phase `onChange` / `onBlur` across React 16.8–19 (`QA-55`); retry failed-submit error focus across frames even when the submit button holds focus; memoize `<FieldKit>` context and deep-merge plain `decoratorProps`; forward `className`, `style`, and HTML attributes on `<Submit asChild>` / `<Reset asChild>`; and use `useIsomorphicLayoutEffect` consistently including `FieldGroup` registration.
- **Pro Hooks**: Normalize relative/bracket paths via `resolveName`, clamp shrinking client pagination, read live `structureKeys` in same-tick actions, reference-count `removing` keys, and prune external removals in `useArrayTable`; use `form.getSubmitValues()` in `useQueryTable` `readParams()`, reset `page` / `selectedKeys` before `readParams()` in `submit()`, sync `page = 1` in `reset()`, and initialize `isFetching: !idle`; synchronize `stateRef` for React 18/19 batching, guard concurrent `confirm()`, pair non-omitted rows by original index in `mergeShadowValues`, and handle `<StrictMode>` mount `open()` in `useShadowForm`; clear `fromRef` on `onDragEnd` and prioritize `dataTransfer` payloads in `dragProps`; and fix dynamic `paths` reactivity / `Object.is` matching / immutable updates in `useLazyCascader` plus dynamic `hidden: true` columns and fresh defaults on `reset()` in `useColumnSettings`.

#### Docs & Packaging
- **Docs Site & Guides**: Add GitHub repository and localized edit-page links on the docs site; document the 8 newly re-exported core types in ZH and EN API references; clarify `form` (`FormInstance`) vs `d` / `draft` (`Draft` handle) in `AGENTS.md` (`/llms.txt`) and ZH/EN `agents.mdx`; and remove stale `@shikiform/react/internal` references in `design/ARCHITECTURE.md` and `CONTRIBUTING.md`.

## [0.9.1]

### Behavior Changes / 行为变化

- **生产模式 `reaction` 内同步 `form.reset()` / `form.submit()` 安全忽略**（`#22-5`）：在 `reaction` 内同步调用 `form.reset()` 或 `form.submit()` 时，开发期仍抛 `ShikiUsageError`，生产期现已安全忽略（`form.submit()` 直接 resolve `undefined`，不执行校验、不调用 `onValid`、不递增 `submitCount`），与 `AGENTS.md`「prod 安全忽略非法写」契约对齐。
- **生产模式 `$ui(name)` 非法键与空名称安全忽略**（`#17`）：生产期通过 `$ui(name)` 读写非白名单键或空/非字符串 UI 节点名时安全忽略（读返回 `undefined`，写为 no-op）。
- **生产模式作用域 Hook 守卫统一抛 `ShikiUsageError`**（`#22-P3-8`）：`useIndex`、`useRecord`、`useArrayField`、`useTreeField`、`useShadowForm` 在生产期脱离上下文调用时，与 `useField` / `useFieldDecorator` 一致，统一抛出 `ShikiUsageError`（保留精简生产文案）。

### Fixed

#### Core (`@shikiform/core`)
- **Security & Stability**: Guard cyclic references with `WeakSet`/`WeakMap` cycle detection in `patchValues`, `$componentProps`/`$decoratorProps` `deepMerge`/`deepSame`, `reaction.each`/`watch.each`, and `resetRowIds` (throws `ShikiUsageError` in development, safely stops recursion in production while preserving shared DAG references) (`#16-5`).
- **Security**: Isolate non-own `constructor`/`prototype`/`__proto__` reads in `createPatchDraft` and restrict `getAt` to own properties so prototype chain properties are never read (`#16-10`).
- **Dev Read-only Views**: Wrap non-extensible (frozen/sealed) objects and arrays via a non-frozen shadow Proxy target so nested frozen children keep view identity (`getValue('a').child === getValue('a.child')`) and reject mutations in development; peel read-only views in all 7 ES2025 `Set` methods (`union`, `intersection`, `difference`, `symmetricDifference`, `isSubsetOf`, `isSupersetOf`, `isDisjointFrom`) to match production (`#19`).
- **Dev Read-only Views**: Cache bound `Map`/`Set`/`Date` and array mutator method references per view (`bag.get === bag.get`, `at.getTime === at.getTime`, `rows.push === rows.push`) and document Proxy internal-slot / `toRaw()` identity semantics (`#22-6`).
- **Effects & Reactivity**: Expire captured drafts when async `watch` / `watch.each` callbacks reject (`#42-1`); mark `:dirty` on `$omit` changes and emit meta/`:errors` updates when re-activating fields carrying `externalErrors` (`#42-2`); apply cached `EnumSource.with(params)` synchronously on `$enum` without debounce or loading flicker (`#42-3`); validate write ownership before applying buffered operations on conflicting reactions so failed passes never mutate store state (`#42-4`).
- **Performance & Memory**: Strip omitted paths in a single copy pass in `submitValueAt` (`#15`); index `WriteJournal.stageState` deduplication to O(1) (`#16-7`); apply item templates incrementally with cached normalized specs in `Declarations` (`#16-6`); evict expired entries and cap `EnumSource` cache at 500 LRU entries, and reclaim dropped dynamic field/notifier entries (`#16-8`); short-circuit `clearExternalAround` via `externalErrorCount` and incrementally cache `formDirty` (`#16-11`).
- **Types**: Replace global DOM `AbortSignal` with a structural `AbortSignalLike` in `@shikiform/core` `.d.ts` so consumers using `lib: ["ES2022"], types: [], skipLibCheck: false` compile cleanly while remaining bidirectionally compatible with DOM and `@types/node` `AbortSignal` (`#29-8`).

#### React (`@shikiform/react`)
- **SSR & Hydration**: Propagate `<ObjectField>` JSX `visible`/`disabled`/`readOnly`/`omit` flags via context so SSR (`renderToString`) matches `hydrateRoot` with zero hydration warnings and without unmounting subtrees when toggling flags (`#44-8`).
- **Concurrent Rendering**: Move `stabilizeJsxRules` ref updates in `useField` and array/tree registration in `useArrayAt`/`useTreeAt` into commit effects so suspended transitions never pollute committed state (`#44-9`, `#44-12`).
- **Pro Hooks**: Reset `isPlaceholderData` to `false` when `useBuiltinQuery` rejects while keeping previous data (`#44-11`); dispose the shadow form engine when `useShadowForm.confirm` closes successfully (`#44-12`).

#### Docs & Packaging
- **API Reference & Guard**: Expand `scripts/check-api-reference.mjs` to enforce coverage of every public value and type export of `@shikiform/core` and `@shikiform/react` in both ZH and EN API references; complete missing API entries, 0.9.0 re-exports, and dedicated `connect`/`mapProps`/`comboMatch`/`comboOptions` reference sections (`#29-7`).
- **Documentation**: Document `format: 'url'` protocol behavior with an `http(s)` custom `pattern` example (`#16-9`), dev read-only view internal-slot / `toRaw()` identity semantics (`#22-6`), cyclic/deep nesting limits (`#16-5`), and production guard behaviors (`#22-5`, `#17`, `#22-P3-8`).
- **Package READMEs**: Enrich `packages/core/README{,.en}.md` and `packages/react/README{,.en}.md` with positioning, installation, type-checked minimal examples, absolute docs links, and 0.9.0 migration links (`#29-10`).

## [0.9.0]

### Breaking Changes / 迁移

- **移除 `@shikiform/react/internal` 子路径**（`#55`）：删除未对外承诺的 `@shikiform/react/internal` 入口；文档签名引用的 `DragProps` 类型已提升至 `@shikiform/react` 公开导出，其余内部符号不再对外暴露。
- **`ENUM_COLORS` 改为中性语义色与标准 CSS 色相名**（`#55`）：移除 Ant Design 预设色名（自定义颜色字符串仍原样透传）：
  - `processing` → `info`（`'blue'`）
  - `error` → `danger`（`'red'`）
  - `warning`：`'gold'` → `'yellow'`
  - `default`（`'#d9d9d9'`）→ `neutral`（`'gray'`）
  - 移除 `volcano`、`magenta`、`gold`、`lime`；标准色相集为 `blue` / `green` / `yellow` / `orange` / `red` / `purple` / `cyan` / `teal` / `pink` / `indigo` / `gray`（`PALETTE` 同步更新）。
- **`TableDensity` 改为中性密度值**（`#55`）：`useColumnSettings().density`、`setDensity` 及 `FormMessages.density` 参数同步变更：
  - `'large'` → `'comfortable'`
  - `'middle'`（默认）→ `'standard'`（默认）
  - `'small'` → `'compact'`
  - `zhCN.density` / `enUS.density` 同步映射为 `宽松 / 标准 / 紧凑` 与 `Comfortable / Standard / Compact`。
- **`TableSorterLike` 重命名为 `SortChangeLike`**（`#55`）：`@shikiform/react` 类型导出更名，字段 `{ columnKey?, field?, order? }` 不变。
- **`moveNode` / `useTreeField().move` 坐标语义统一为当前树坐标**（`#36`）：`from` 与 `to` 均以移动前的当前树为坐标系（`to.slice(0, -1)` 指向当前树的目标父节点，若 `from` 位于目标父节点祖先之前会自动扣减移除偏移；同父级内 `to[to.length - 1]` 仍为最终下标）。此前 `[A, B, C]` 调用 `move([0], [1, 0])` 落入 `C`，现改为落入 `B`（落入 `C` 应传 `[2, 0]`）；同时支持直接移入无 `children` 字段的叶子父节点。
- **包元数据与运行环境**（`#29`）：`@shikiform/react` 从 `peerDependencies` 移除实际零引用的 `react-dom`（仅保留 `react`）；两包声明 `engines.node: ">=18"`。

### Added

- **`@shikiform/react` 重导出常用核心工具与类型**（`#11`）：直接从 `@shikiform/react` 导出 `snapshot`、`toRaw`、`pathOf`、`posOf`、`moveNode`、`comboMatch`、`comboOptions` 及类型 `DragProps`、`ComboOption`、`ComboRow`、`TreeMoveResult`，React 项目无需再额外安装 `@shikiform/core`。

### Fixed

#### Core (`@shikiform/core`)
- **Security**: Fix O(n²) ReDoS backtracking in the built-in `format: 'email'` regular expression (`#12`).
- **Security**: Guard against `__proto__` / prototype hijacking in `deepMerge`, `applyPatch`, `assignPatched`, `setAt` / `deleteAt` array branches, `setIn`, and `declarations.entries`, and exclude built-in prototypes from `isPatchable` (`#13`).
- **Performance**: Coalesce per-field `scheduler.flush()` calls during `Validator.runPass` to eliminate O(n²) flush and meta listener storms (`#14`).
- **Lifecycle**: Clear pending debounce timers and abort in-flight async validations on `Validator.dispose` / `FormEngine.dispose` (`#28`).
- **Reactivity**: Flush `$submitting` / `$submitCount` / `$canSubmit` / `$touched` / `$validating` derivations properly, and read root `$validating` from `store.validating` (`#32`).
- **Reactivity**: Notify `:errors`, `:warnings`, `:touched`, `:edited`, and `:validating` readers on `form.reset()` (`#33`).
- **State**: Remove keys absent from `initialValues` via `deleteAt` on `form.reset(path)` instead of writing explicit `undefined` (`#34`).
- **Drafts**: Unwrap draft and read-only views in draft array `indexOf`, `includes`, and `lastIndexOf` (`#35`).
- **Trees**: Unify `moveTree` / `moveNode` coordinates, allow moving into childless leaf parents, and clone via `copyData` for dev read-only view compatibility (`#36`).
- **Trees & Arrays**: Track id-less tree nodes by shared object identity in `TreeOps`, clear ancestor external errors on array/tree structural operations, and re-check tree-level own rules (`#37`).
- **Effects**: Buffer and discard staged writes during `watch.each` dry-run dependency tracking (`#38`).
- **Declarations**: Normalize UI specs via `normalizeUiSpec` in `applyUi` so item templates do not overwrite exact tuple props (`#39`).
- **Effects**: Re-track dynamic `watch(sourceFn)` dependencies after initial flush and `reset` (`#40`).
- **Cross-instance & Runtime**: Use `Symbol.for` branding for development read-only views and `EnumSource` so separate package instances interoperate cleanly (`#11`); guard `process.env.NODE_ENV` accesses for non-Node runtimes (browser native ESM / Deno / Edge) and improve production dead-code elimination (`#18`, `#22`).

#### React (`@shikiform/react`)
- **Cross-instance**: Match `SubmitSupersededError` by `code === 'superseded'` as well as `instanceof` in `<Form>` / `<Submit>` (`#11`).
- **UI Nodes**: Subscribe `<UI>` to its enclosing scope path's `visible`, `disabled`, and `readOnly` dependencies (`#23`).
- **Query Table**: Eliminate render-phase form writes in `useQueryTable` (`#24`).
- **Context Isolation**: Reset `FieldGroup`, `Array`, `Tree`, `Field`, and `UiNode` contexts inside nested `<Form>` instances (`#25`).
- **Lifecycle**: Properly release JSX field, flag, and enum leases on array row moves and unmounts (`#26`).
- **Trees & Pro Hooks**: Reuse engine object identity in `<TreeField>` (`#27`), guard `useArrayTable.remove` against unmounted state, and stabilize `typed().ArrayField` / `TreeField` render callbacks (`#44`).

#### Packaging, Tests & CI
- **Package Metadata**: Add `repository`, `homepage`, `bugs`, `keywords`, and `engines.node` (`>=18`) to both packages (`#29`).
- **Tests**: Sync `tests/docs-contract.test.ts` and `tests/site-runtime.test.tsx` with direct live tutorial examples (`#10`).
- **CI & Release**: Add Node 18/20/22 compatibility matrix, React 16.8/17/18/19 compatibility matrix, `NODE_ENV=production` Vitest pass, and `publint` + `@arethetypeswrong/cli` checks to `.github/workflows/ci.yml`; enforce clean git tree, version/lockfile sync, tag verification, and forced `build:lib` freshness in `scripts/release.mjs`.
