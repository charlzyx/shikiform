# Changelog

All notable changes to `@shikiform/core` and `@shikiform/react` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

#### Core (`@shikiform/core`)
- **Security**: Fix O(n²) ReDoS backtracking in the built-in `format: 'email'` regular expression (`#12`).
- **Security**: Guard against `__proto__` / prototype hijacking in `deepMerge`, `applyPatch`, `assignPatched`, `setAt` array writes, and `declarations.entries`, and exclude built-in prototypes from `isPatchable` (`#13`).
- **Performance**: Coalesce per-field `scheduler.flush()` calls during `Validator.runPass` to eliminate O(n²) flush and meta listener storms (`#14`).
- **Lifecycle**: Clear pending debounce timers and abort in-flight async validations on `Validator.dispose` / `FormEngine.dispose` (`#28`).
- **Reactivity**: Flush `$submitting` / `$submitCount` / `$canSubmit` / `$touched` / `$validating` derivations properly, and read root `$validating` from `store.validating` (`#32`).
- **Reactivity**: Notify `:errors`, `:warnings`, `:touched`, and `:edited` readers on `form.reset()` (`#33`).
- **State**: Remove keys absent from `initialValues` via `deleteAt` on `form.reset(path)` instead of writing explicit `undefined` (`#34`).
- **Drafts**: Unwrap draft elements in draft array `indexOf`, `includes`, and `lastIndexOf` (`#35`).
- **Trees**: Fix `moveTree` coordinate handling, leaf child creation, and `moveNode` cloning semantics (`#36`).
- **Trees & Arrays**: Fallback to object identity for keyless tree nodes in `TreeOps`, clear external errors on array/tree structural operations, and re-check tree-level own rules (`#37`).
- **Effects**: Discard staged writes during `watch.each` dry-run dependency tracking (`#38`).
- **Declarations**: Normalize UI specs via `normalizeUiSpec` in `applyUi` (`#39`).
- **Effects**: Re-track `watch(sourceFn)` dependencies after initial flush and `reset` (`#40`).
- **Cross-instance & Runtime**: Use `Symbol.for` branding for development read-only views and `EnumSource` so separate package instances interoperate cleanly (`#11`); guard `process.env.NODE_ENV` accesses for non-Node runtimes (browser native ESM / Deno / Edge) and improve production dead-code elimination (`#18`, `#22`).

#### React (`@shikiform/react`)
- **Cross-instance**: Re-export `snapshot`, `toRaw`, `pathOf`, `posOf`, `moveNode`, `comboMatch`, `comboOptions`, `DragProps`, and `ComboOption` from `@shikiform/react`; match `SubmitSupersededError` by `code === 'superseded'` as well as `instanceof` in `<Form>` / `<Submit>` (`#11`).
- **UI Nodes**: Subscribe `<UI>` to its enclosing scope path's `visible`, `disabled`, and `readOnly` dependencies (`#23`).
- **Query Table**: Eliminate render-phase form writes in `useQueryTable` (`#24`).
- **Context Isolation**: Reset `FieldGroup`, `Array`, `Tree`, `Field`, and `UiNode` contexts inside nested `<Form>` instances (`#25`).
- **Lifecycle**: Properly release JSX field leases on array row moves and unmounts (`#26`).
- **Trees & Pro Hooks**: Reuse engine object identity in `<TreeField>`, guard `useArrayTable.remove` against unmounted state, and stabilize `typed().ArrayField` / `TreeField` render callbacks (`#27`).

#### Packaging, Tests & CI
- **Package Metadata**: Add `repository`, `homepage`, `bugs`, `keywords`, and `engines.node` (`>=18`) to both packages, and remove the unused `react-dom` peer dependency from `@shikiform/react` (`#11`).
- **Tests**: Sync `tests/docs-contract.test.ts` and `tests/site-runtime.test.tsx` with direct live tutorial examples (`#10`).
- **CI & Release**: Add Node 18/20/22 compatibility matrix, React 16.8/17/18/19 compatibility matrix, `NODE_ENV=production` Vitest pass, and `publint` + `@arethetypeswrong/cli` checks to `.github/workflows/ci.yml`; enforce clean git tree, version/lockfile sync, tag verification, and forced `build:lib` freshness in `scripts/release.mjs`.
