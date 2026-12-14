import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import ts from 'typescript'
import { build } from 'vite'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type {
  ArrayPath as CoreArrayPath,
  EnumConfig as CoreEnumConfig,
  EnumInput as CoreEnumInput,
  EnumLoadContext as CoreEnumLoadContext,
  EnumPolicy as CoreEnumPolicy,
  EnumValueOf as CoreEnumValueOf,
  StandardSchemaV1 as CoreStandardSchemaV1,
  TypedEnumOption as CoreTypedEnumOption,
} from '@shikiform/core'
import type {
  ArrayPath as ReactArrayPath,
  EnumConfig as ReactEnumConfig,
  EnumInput as ReactEnumInput,
  EnumLoadContext as ReactEnumLoadContext,
  EnumPolicy as ReactEnumPolicy,
  EnumValueOf as ReactEnumValueOf,
  StandardSchemaV1 as ReactStandardSchemaV1,
  TypedEnumOption as ReactTypedEnumOption,
} from '@shikiform/react'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ESBUILD = path.join(ROOT, 'node_modules', '.bin', 'esbuild')
const TSUP = path.join(ROOT, 'node_modules', '.bin', 'tsup')
const CORE_DIR = path.join(ROOT, 'packages/core')
const REACT_DIR = path.join(ROOT, 'packages/react')
const DIST_LOCK_DIR = path.join(
  tmpdir(),
  `shikiform-dist-build-lock-${createHash('sha1').update(ROOT).digest('hex').slice(0, 16)}`,
)
const REQUIRED_DIST_FILES = [
  path.join(CORE_DIR, 'dist/index.js'),
  path.join(CORE_DIR, 'dist/index.dev.js'),
  path.join(CORE_DIR, 'dist/index.cjs'),
  path.join(CORE_DIR, 'dist/index.d.ts'),
  path.join(CORE_DIR, 'dist/index.d.cts'),
  path.join(CORE_DIR, 'dist/internal.js'),
  path.join(CORE_DIR, 'dist/internal.dev.js'),
  path.join(CORE_DIR, 'dist/internal.cjs'),
  path.join(CORE_DIR, 'dist/internal.d.ts'),
  path.join(CORE_DIR, 'dist/internal.d.cts'),
  path.join(REACT_DIR, 'dist/index.js'),
  path.join(REACT_DIR, 'dist/index.dev.js'),
  path.join(REACT_DIR, 'dist/index.cjs'),
  path.join(REACT_DIR, 'dist/index.d.ts'),
  path.join(REACT_DIR, 'dist/index.d.cts'),
]

function ensureBuiltDist(): void {
  const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  const isComplete = () => REQUIRED_DIST_FILES.every((file) => existsSync(file))
  const deadline = Date.now() + 150_000

  while (Date.now() < deadline) {
    if (!existsSync(DIST_LOCK_DIR) && isComplete()) return
    try {
      mkdirSync(DIST_LOCK_DIR)
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err
      try {
        if (Date.now() - statSync(DIST_LOCK_DIR).mtimeMs > 120_000) {
          rmSync(DIST_LOCK_DIR, { recursive: true, force: true })
          continue
        }
      } catch {
        // Lock was just released by the builder worker; loop and re-check.
      }
      sleep(50)
      continue
    }

    try {
      if (!isComplete()) {
        execFileSync(TSUP, [], { cwd: CORE_DIR, encoding: 'utf8' })
        execFileSync(TSUP, [], { cwd: REACT_DIR, encoding: 'utf8' })
      }
      return
    } finally {
      rmSync(DIST_LOCK_DIR, { recursive: true, force: true })
    }
  }

  throw new Error('Timed out waiting for packages/{core,react}/dist build lock')
}

type AssertEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : never

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('swarm/pkg-env-surface regression suite', () => {
  beforeAll(() => {
    ensureBuiltDist()
  }, 150_000)

  it('orders package.json exports conditions strictly: types -> development -> default inside import, leaving require & top-level default intact', () => {
    const corePkg = JSON.parse(readFileSync(path.join(CORE_DIR, 'package.json'), 'utf8'))
    const reactPkg = JSON.parse(readFileSync(path.join(REACT_DIR, 'package.json'), 'utf8'))

    for (const [label, entry, devTarget, defTarget, dtsTarget, cjsDts, cjsDef] of [
      ['core "."', corePkg.exports['.'], './dist/index.dev.js', './dist/index.js', './dist/index.d.ts', './dist/index.d.cts', './dist/index.cjs'],
      ['core "./internal"', corePkg.exports['./internal'], './dist/internal.dev.js', './dist/internal.js', './dist/internal.d.ts', './dist/internal.d.cts', './dist/internal.cjs'],
      ['react "."', reactPkg.exports['.'], './dist/index.dev.js', './dist/index.js', './dist/index.d.ts', './dist/index.d.cts', './dist/index.cjs'],
    ] as const) {
      expect(Object.keys(entry), `${label} top-level keys`).toEqual(['import', 'require', 'default'])
      expect(Object.keys(entry.import), `${label} import condition order`).toEqual(['types', 'development', 'default'])
      expect(entry.import.types).toBe(dtsTarget)
      expect(entry.import.development).toBe(devTarget)
      expect(entry.import.default).toBe(defTarget)
      expect(Object.keys(entry.require), `${label} require condition order`).toEqual(['types', 'default'])
      expect(entry.require.types).toBe(cjsDts)
      expect(entry.require.default).toBe(cjsDef)
      expect(entry.default).toBe(defTarget)
    }
  })

  it('resolves the development export condition in Vite development mode and keeps all dev guards active without window.process', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'shikiform-vite-dev-cond-'))
    tempDirs.push(dir)
    symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction')
    const entry = path.join(dir, 'entry.mjs')
    writeFileSync(
      entry,
      [
        `import * as core from '@shikiform/core'`,
        `import * as internal from '@shikiform/core/internal'`,
        `globalThis.__SHIKI_VITE_DEV__ = { core, internal }`,
      ].join('\n'),
    )
    const result = await build({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      mode: 'development',
      resolve: { conditions: ['development', 'browser', 'module', 'import'] },
      build: {
        target: 'esnext',
        minify: false,
        modulePreload: false,
        write: false,
        rollupOptions: {
          input: entry,
          output: { format: 'iife', name: 'ViteDevApp' },
        },
      },
    })
    const outputs = Array.isArray(result) ? result : [result]
    const first = outputs[0]
    if (!first || !('output' in first)) throw new Error('Expected Rollup output')
    const chunk = first.output.find((item) => item.type === 'chunk' && item.isEntry)
    if (!chunk || chunk.type !== 'chunk') throw new Error('Missing entry chunk')

    const ctx = vm.createContext({
      console,
      setTimeout,
      clearTimeout,
      AbortController,
      structuredClone,
      Promise,
    })
    ctx.globalThis = ctx
    vm.runInContext(chunk.code, ctx)

    const verdict = vm.runInContext(
      `(() => {
        if (typeof process !== 'undefined') throw new Error('Expected no global process')
        const { core, internal } = globalThis.__SHIKI_VITE_DEV__
        const form = core.createForm({ initialValues: { qty: 1, user: { name: 'Ada' } } })
        const sameCreateForm = core.createForm === internal.createForm
        const hasEngine = Boolean(internal.engineOf(form))
        const isView = form.values !== core.toRaw(form.values)

        let threwUsage = false
        try {
          form.values.qty = 42
        } catch (e) {
          threwUsage = e instanceof core.ShikiUsageError
        }

        let threwMisspelled = false
        try {
          form.batch((d) => { void d.qty.$valeu })
        } catch (e) {
          threwMisspelled = e instanceof core.ShikiUsageError
        }

        return { sameCreateForm, hasEngine, isView, threwUsage, threwMisspelled }
      })()`,
      ctx,
    )

    expect(verdict).toEqual({
      sameCreateForm: true,
      hasEngine: true,
      isView: true,
      threwUsage: true,
      threwMisspelled: true,
    })
  })

  it('preserves 100% production DCE when bundling built package default exports with NODE_ENV=production', () => {
    const entrySource = [
      `import { createForm, defineEffects, snapshot, toRaw } from '@shikiform/core'`,
      `const f = createForm({ initialValues: { a: 1 }, effects: [defineEffects(({ reaction }) => { reaction((d) => { d.b.$value = d.a.$value }) })] })`,
      `console.log(f.getSubmitValues(), snapshot(f.values), toRaw(f.values))`,
    ].join('\n')
    const prodBundle = execFileSync(
      ESBUILD,
      ['--bundle', '--format=esm', '--conditions=import,production', '--tsconfig-raw={}', '--define:process.env.NODE_ENV="production"', '--minify'],
      { cwd: ROOT, input: entrySource, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
    )
    for (const devString of [
      'is read-only here',
      'is written by two reactions',
      'process.cwd',
      'process.env',
      'typeof process',
    ]) {
      expect(prodBundle, `built default export leaked "${devString}"`).not.toContain(devString)
    }
  })

  it('re-exports every single @shikiform/core public value and type from @shikiform/react (including all 8 previously missing types)', () => {
    type SampleForm = { items: { id: string }[]; status: 'a' | 'b' }
    const checks: [
      AssertEqual<ReactArrayPath<SampleForm>, CoreArrayPath<SampleForm>>,
      AssertEqual<ReactEnumConfig<{ q: string }>, CoreEnumConfig<{ q: string }>>,
      AssertEqual<ReactEnumInput, CoreEnumInput>,
      AssertEqual<ReactEnumLoadContext, CoreEnumLoadContext>,
      AssertEqual<ReactEnumPolicy, CoreEnumPolicy>,
      AssertEqual<ReactEnumValueOf<SampleForm['status']>, CoreEnumValueOf<SampleForm['status']>>,
      AssertEqual<ReactStandardSchemaV1<string, number>, CoreStandardSchemaV1<string, number>>,
      AssertEqual<ReactTypedEnumOption<'a' | 'b'>, CoreTypedEnumOption<'a' | 'b'>>,
    ] = [true, true, true, true, true, true, true, true]
    expect(checks).toHaveLength(8)

    const entries = {
      core: path.join(ROOT, 'packages/core/src/index.ts'),
      react: path.join(ROOT, 'packages/react/src/index.ts'),
    }
    const program = ts.createProgram(Object.values(entries), {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX,
      skipLibCheck: true,
      noEmit: true,
      baseUrl: ROOT,
      paths: {
        '@shikiform/core': ['packages/core/src/index.ts'],
        '@shikiform/core/internal': ['packages/core/src/internal.ts'],
        '@shikiform/react': ['packages/react/src/index.ts'],
      },
    })
    const checker = program.getTypeChecker()
    const coreSym = checker.getSymbolAtLocation(program.getSourceFile(entries.core)!)!
    const reactSym = checker.getSymbolAtLocation(program.getSourceFile(entries.react)!)!
    const coreExportNames = checker.getExportsOfModule(coreSym).map((s) => s.name)
    const reactExportSet = new Set(checker.getExportsOfModule(reactSym).map((s) => s.name))

    const missingInReact = coreExportNames.filter((name) => !reactExportSet.has(name))
    expect(missingInReact).toEqual([])
  })

  it('rejects missing .dev.js packed entries in scripts/release.mjs when running in a workspace with root package.json', () => {
    const work = mkdtempSync(path.join(tmpdir(), 'shikiform-release-dev-entry-'))
    tempDirs.push(work)
    mkdirSync(path.join(work, 'scripts'))
    copyFileSync(path.join(ROOT, 'scripts/release.mjs'), path.join(work, 'scripts/release.mjs'))
    writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'shikiform-monorepo', private: true }))

    for (const name of ['core', 'react']) {
      const dir = path.join(work, 'packages', name)
      const pkg = JSON.parse(readFileSync(path.join(ROOT, 'packages', name, 'package.json'), 'utf8'))
      mkdirSync(dir, { recursive: true })
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg))
      for (const file of [
        'LICENSE',
        'internal/package.json',
        'dist/index.js',
        'dist/index.dev.js',
        'dist/index.cjs',
        'dist/index.d.ts',
        'dist/index.d.cts',
        'dist/internal.js',
        'dist/internal.dev.js',
        'dist/internal.cjs',
        'dist/internal.d.ts',
        'dist/internal.d.cts',
      ]) {
        const target = path.join(dir, file)
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, '\n')
      }
    }

    const runPreflight = () =>
      spawnSync(process.execPath, [path.join(work, 'scripts/release.mjs')], {
        cwd: work,
        encoding: 'utf8',
        env: {
          ...process.env,
          npm_config_offline: 'true',
          npm_config_cache: path.join(work, 'npm-cache'),
          npm_config_update_notifier: 'false',
        },
        timeout: 30_000,
      })

    const ok = runPreflight()
    expect(ok.status, ok.stderr).toBe(0)

    rmSync(path.join(work, 'packages/core/dist/internal.dev.js'))
    const missingInternalDev = runPreflight()
    expect(missingInternalDev.status).toBe(1)
    expect(missingInternalDev.stderr).toContain('@shikiform/core: missing packed entry ./dist/internal.dev.js')
  }, 35_000)

  it('has no stale @shikiform/react/internal claims in ARCHITECTURE.md or CONTRIBUTING.md and documents form.$value pitfalls in AGENTS.md / agents.mdx', () => {
    const arch = readFileSync(path.join(ROOT, 'design/ARCHITECTURE.md'), 'utf8')
    const contrib = readFileSync(path.join(ROOT, 'CONTRIBUTING.md'), 'utf8')
    expect(arch).not.toMatch(/从\s*`@shikiform\/react\/internal`\s*导出/)
    expect(contrib).not.toContain('@shikiform/react/internal')

    const agentsMd = readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8')
    const processAt = agentsMd.indexOf('This page is the one-screen mental model')
    const bodyAt = agentsMd.indexOf('## 1. Handle vs value')
    expect(processAt).toBeGreaterThan(0)
    expect(bodyAt).toBeGreaterThan(processAt)

    for (const docPath of [
      'AGENTS.md',
      'docs-site/src/content/docs/agents.mdx',
      'docs-site/src/content/docs/en/agents.mdx',
    ]) {
      const content = readFileSync(path.join(ROOT, docPath), 'utf8')
      expect(content, `${docPath} form.$value warning`).toContain('form.$value')
      expect(content, `${docPath} watch(draft.$value) warning`).toContain('watch(draft.$value')
      expect(content, `${docPath} watch(draft, ...) fix`).toContain('watch(draft,')
    }
  })

  it('does not touch packages/core/dist when running tsup --dts-only --out-dir into an external directory', () => {
    const customDir = mkdtempSync(path.join(tmpdir(), 'shikiform-dts-only-out-'))
    tempDirs.push(customDir)
    const customDist = path.join(customDir, 'dist')
    const devEntry = path.join(CORE_DIR, 'dist/index.dev.js')
    const mtimeBefore = statSync(devEntry).mtimeMs

    const built = spawnSync(TSUP, ['--dts-only', '--out-dir', customDist], {
      cwd: CORE_DIR,
      encoding: 'utf8',
      timeout: 30_000,
    })
    expect(built.status, built.stdout + built.stderr).toBe(0)
    expect(existsSync(path.join(customDist, 'index.d.ts'))).toBe(true)
    expect(existsSync(path.join(customDist, 'index.dev.js'))).toBe(false)
    expect(existsSync(devEntry)).toBe(true)
    expect(statSync(devEntry).mtimeMs).toBe(mtimeBefore)
  }, 35_000)
})
