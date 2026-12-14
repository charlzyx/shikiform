import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { build } from 'vite'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ESBUILD = path.join(ROOT, 'node_modules', '.bin', 'esbuild')
const TSUP = path.join(ROOT, 'node_modules', '.bin', 'tsup')
const CORE_DIR = path.join(ROOT, 'packages/core')
const REACT_DIR = path.join(ROOT, 'packages/react')
const CORE_SRC = path.join(ROOT, 'packages/core/src/index.ts')
const REACT_SRC = path.join(ROOT, 'packages/react/src/index.ts')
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

/**
 * Cross-worker atomic build guard so concurrent Vitest workers on a fresh CI checkout
 * (where `packages/*\/dist` does not exist yet) build `core` strictly before `react` once.
 */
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

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('process-less runtime safety & production bundle DCE (#18, #22)', () => {
  beforeAll(() => {
    ensureBuiltDist()
  }, 150_000)

  it('runs createForm, effects, validation, and submit in a process-less VM without ReferenceError', async () => {
    // Platform neutral does NOT inject or define process.env.NODE_ENV (mirrors native browser ESM / Deno / Edge).
    const bundled = execFileSync(
      ESBUILD,
      [CORE_SRC, '--bundle', '--platform=neutral', '--format=iife', '--global-name=ShikiCore'],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
    )
    const ctx = vm.createContext({
      console,
      setTimeout,
      clearTimeout,
      AbortController,
      structuredClone,
      Promise,
    })
    vm.runInContext(bundled, ctx)

    const result = await vm.runInContext(
      `(async () => {
        const { createForm, defineEffects, snapshot, toRaw } = ShikiCore
        const form = createForm({
          initialValues: { qty: 2, price: 10, total: 0, meta: { tag: 'a' } },
          fields: { qty: { rules: { min: 1 } } },
          effects: [defineEffects(({ reaction }) => {
            reaction((d) => { d.total.$value = d.qty.$value * d.price.$value })
          })],
        })
        const raw = form.values
        const sameRef = raw === toRaw(raw)
        form.setValue('qty', 3)
        form.batch((d) => { d.meta.$value.tag = 'b' })
        const submitted = await form.submit()
        return { sameRef, total: form.getValue('total'), snap: snapshot(form.values), submitted }
      })()`,
      ctx,
    )

    expect(result).toEqual({
      sameRef: true,
      total: 30,
      snap: { qty: 3, price: 10, total: 30, meta: { tag: 'b' } },
      submitted: { qty: 3, price: 10, total: 30, meta: { tag: 'b' } },
    })
  })

  it('strips dev guards, readonly views, callSite, and unmounted UI warnings in esbuild production builds', () => {
    // First emit an unminified neutral ESM build (like tsup dist/), then bundle as a production app with esbuild.
    const dir = mkdtempSync(path.join(tmpdir(), 'shikiform-dce-'))
    tempDirs.push(dir)
    const coreDist = path.join(dir, 'core.esm.js')
    const reactDist = path.join(dir, 'react.esm.js')
    const appEntry = path.join(dir, 'app.js')

    execFileSync(ESBUILD, [CORE_SRC, '--bundle', '--platform=neutral', '--format=esm', `--outfile=${coreDist}`], {
      cwd: ROOT,
      encoding: 'utf8',
    })
    execFileSync(
      ESBUILD,
      [
        REACT_SRC,
        '--bundle',
        '--platform=neutral',
        '--format=esm',
        '--external:react',
        '--external:@shikiform/core',
        '--external:@shikiform/core/internal',
        `--outfile=${reactDist}`,
      ],
      { cwd: ROOT, encoding: 'utf8' },
    )
    writeFileSync(
      appEntry,
      `import { createForm, defineEffects, snapshot, toRaw } from ${JSON.stringify(coreDist)}\n` +
        `const f = createForm({ initialValues: { a: 1 }, effects: [defineEffects(({ reaction }) => { reaction((d) => { d.b.$value = d.a.$value }) })] })\n` +
        `console.log(f.getSubmitValues(), snapshot(f.values), toRaw(f.values))\n`,
    )

    const coreProd = execFileSync(
      ESBUILD,
      [appEntry, '--bundle', '--format=esm', '--define:process.env.NODE_ENV="production"', '--minify'],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
    )
    const reactProd = execFileSync(
      ESBUILD,
      [
        reactDist,
        '--bundle',
        '--format=esm',
        '--external:react',
        '--external:@shikiform/core',
        '--external:@shikiform/core/internal',
        '--define:process.env.NODE_ENV="production"',
        '--minify',
      ],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
    )

    for (const devString of [
      'is read-only here',
      'setUTCMilliseconds',
      'was written, but no UI named',
      'process.cwd',
      'process.env',
      'typeof process',
      'after writing it in the same',
      'is written by two reactions',
      'Reactions did not settle after 10 passes',
      'was changed after the reaction',
      'runs while defineEffects is registering',
      'is not UI-node state',
      'cannot be written after await',
    ]) {
      expect(coreProd, `core prod bundle leaked "${devString}"`).not.toContain(devString)
    }

    for (const devString of [
      'Multiple <Field>',
      'is outside a <Field>',
      'was removed before confirm',
      'process.env',
      'typeof process',
    ]) {
      expect(reactProd, `react prod bundle leaked "${devString}"`).not.toContain(devString)
    }
  })

  it('strips dev code and process references in Vite production builds', async () => {
    const input = 'virtual:prod-dce-vite'
    const entryCode = `
      import { createForm, defineEffects } from ${JSON.stringify(CORE_SRC)}
      const f = createForm({
        initialValues: { a: 1 },
        effects: [defineEffects(({ reaction }) => { reaction((d) => { d.b.$value = d.a.$value }) })],
      })
      console.log(f.getSubmitValues())
    `
    const result = await build({
      configFile: false,
      logLevel: 'silent',
      mode: 'production',
      define: { 'process.env.NODE_ENV': '"production"' },
      build: { target: 'esnext', minify: 'esbuild', modulePreload: false, write: false, rollupOptions: { input } },
      plugins: [{
        name: 'prod-dce-vite',
        resolveId(id) { if (id === input) return `\0${input}` },
        load(id) { if (id === `\0${input}`) return entryCode },
      }],
    })
    if (Array.isArray(result) || !('output' in result)) throw new Error('Expected Rollup output')
    const chunk = result.output.find((item) => item.type === 'chunk' && item.isEntry)
    if (!chunk || chunk.type !== 'chunk') throw new Error('Missing entry chunk')

    for (const devString of [
      'is read-only here',
      'was written, but no UI named',
      'process.cwd',
      'process.env',
      'typeof process',
      'after writing it in the same',
    ]) {
      expect(chunk.code, `Vite prod bundle leaked "${devString}"`).not.toContain(devString)
    }
  })

  it('activates all dev guards and preserves cross-entrypoint identity in a process-less browser VM via the built "development" condition', () => {
    // Pass stdin with `cwd: ROOT` so esbuild resolves package.json `exports` with `--conditions=development`,
    // matching Vite dev (`vite`), Webpack 5 dev, Next.js dev, and Rollup dev in a real browser with NO `window.process`.
    const entrySource = [
      `import * as core from '@shikiform/core'`,
      `import * as internal from '@shikiform/core/internal'`,
      `export { core, internal }`,
    ].join('\n')
    const bundled = execFileSync(
      ESBUILD,
      [
        '--bundle',
        '--platform=neutral',
        '--conditions=import,development',
        '--tsconfig-raw={}',
        '--format=iife',
        '--global-name=ShikiBrowserDev',
      ],
      { cwd: ROOT, input: entrySource, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
    )

    const ctx = vm.createContext({
      console,
      setTimeout,
      clearTimeout,
      AbortController,
      structuredClone,
      Promise,
    })
    vm.runInContext(bundled, ctx)

    const probe = vm.runInContext(
      `(() => {
        if (typeof process !== 'undefined') throw new Error('Expected process-less browser VM')
        const { core, internal } = ShikiBrowserDev
        const { createForm, defineEffects, toRaw, ShikiUsageError, ShikiConflictError } = core
        const sameCreateForm = createForm === internal.createForm

        const form = createForm({ initialValues: { qty: 2, nested: { tag: 'a' } } })
        const engineResolved = Boolean(internal.engineOf(form)?.binding)
        const readonlyViewActive = form.values !== toRaw(form.values)

        let mutationErrorName = ''
        let mutationErrorMsg = ''
        try {
          form.values.qty = 99
        } catch (err) {
          mutationErrorName = err instanceof ShikiUsageError ? 'ShikiUsageError' : String(err)
          mutationErrorMsg = err.message
        }

        let conflictErrorName = ''
        try {
          createForm({
            initialValues: { a: 1, x: 0 },
            effects: [
              defineEffects(({ reaction }) => {
                reaction((d) => { d.x.$value = d.a.$value })
                reaction((d) => { d.x.$value = d.a.$value + 1 })
              }),
            ],
          })
        } catch (err) {
          conflictErrorName = err instanceof ShikiConflictError ? 'ShikiConflictError' : String(err)
        }

        return {
          sameCreateForm,
          engineResolved,
          readonlyViewActive,
          qtyAfterAttempt: form.values.qty,
          mutationErrorName,
          mutationErrorMsg,
          conflictErrorName,
        }
      })()`,
      ctx,
    )

    expect(probe.sameCreateForm).toBe(true)
    expect(probe.engineResolved).toBe(true)
    expect(probe.readonlyViewActive).toBe(true)
    expect(probe.qtyAfterAttempt).toBe(2)
    expect(probe.mutationErrorName).toBe('ShikiUsageError')
    expect(probe.mutationErrorMsg).toContain('read-only')
    expect(probe.conflictErrorName).toBe('ShikiConflictError')
  })
})
