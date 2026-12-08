# Changelog

All notable changes to `@shikiform/core` and `@shikiform/react` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
