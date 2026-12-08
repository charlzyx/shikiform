import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { beforeAll, describe, expect, it } from 'vitest'

const coreEntry = fileURLToPath(new URL('../../../packages/core/src/index.ts', import.meta.url))
const productionEntry = `
  import { createForm, toRaw } from ${JSON.stringify(coreEntry)}
  const form = createForm({ initialValues: { user: { name: 'Ada' }, rows: [1] } })
  if (form.values !== toRaw(form.values)) throw new Error('development read-only view is enabled')
  form.batch(d => {
    d.user.$value.name = 'Grace'
    d.rows.$value.push(2)
  })
  console.log(JSON.stringify(await form.submit()))
`

describe('core-only Vite production bundle', () => {
  let code: string
  let modules: string[]

  beforeAll(async () => {
    const input = 'virtual:release-smoke'
    const result = await build({
      configFile: false,
      logLevel: 'silent',
      mode: 'production',
      define: { 'process.env.NODE_ENV': '"production"' },
      build: { target: 'esnext', modulePreload: false, write: false, rollupOptions: { input } },
      plugins: [{
        name: 'release-smoke',
        resolveId(id) { if (id === input) return `\0${input}` },
        load(id) { if (id === `\0${input}`) return productionEntry },
      }],
    })
    if (Array.isArray(result) || !('output' in result)) throw new Error('Expected a single Rollup output')
    const entry = result.output.find(chunk => chunk.type === 'chunk' && chunk.isEntry)
    if (!entry || entry.type !== 'chunk') throw new Error('Missing production entry chunk')
    code = entry.code
    modules = Object.keys(entry.modules)
  })

  it('submits draft edits with production semantics and no React modules', () => {
    expect(modules.some(id => /[\\/]core[\\/]src[\\/]engine[\\/]form-engine\.ts$/.test(id))).toBe(true)
    expect(modules.filter(id => /[\\/](react|react-dom|@tanstack)[\\/]/.test(id))).toEqual([])
    const result = execFileSync(process.execPath, ['--input-type=module'], {
      input: code,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development' },
      timeout: 5_000,
    })
    expect(JSON.parse(result)).toEqual({ user: { name: 'Grace' }, rows: [1, 2] })
  })

  it('QA-7 removes the development-only flag readback message from the production bundle', () => {
    expect(code.includes('after writing it in the same')).toBe(false)
  })
})

it('QA-8 both publishable packages declare MIT and ship the repository license', () => {
  const license = readFileSync(new URL('../../../LICENSE', import.meta.url), 'utf8')
  expect(license).toContain('Copyright (c) 2026 charlzyx')
  for (const name of ['core', 'react']) {
    const json = readFileSync(new URL(`../../../packages/${name}/package.json`, import.meta.url), 'utf8')
    const manifest = JSON.parse(json) as { license?: string }
    expect.soft(manifest.license, `@shikiform/${name} license`).toBe('MIT')
    expect.soft(readFileSync(new URL(`../../../packages/${name}/LICENSE`, import.meta.url), 'utf8')).toBe(license)
  }
})

it('QA-9 both packages publish dual ESM/CJS exports and @shikiform/react supports React 16.8–19 with zero shim deps', () => {
  for (const name of ['core', 'react']) {
    const manifest = JSON.parse(
      readFileSync(new URL(`../../../packages/${name}/package.json`, import.meta.url), 'utf8'),
    ) as {
      type?: string
      sideEffects?: boolean
      files?: string[]
      main?: string
      module?: string
      types?: string
      homepage?: string
      repository?: { type?: string; url?: string; directory?: string }
      bugs?: { url?: string }
      keywords?: string[]
      engines?: { node?: string }
      exports?: Record<string, { import?: { types?: string; default?: string }; require?: { types?: string; default?: string } }>
      dependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
    }
    expect(manifest.type).toBe('module')
    expect(manifest.sideEffects).toBe(false)
    expect(manifest.homepage).toBe('https://shikiform.pages.dev')
    expect(manifest.repository).toEqual({
      type: 'git',
      url: 'git+https://github.com/charlzyx/shikiform.git',
      directory: `packages/${name}`,
    })
    expect(manifest.bugs).toEqual({ url: 'https://github.com/charlzyx/shikiform/issues' })
    expect(manifest.keywords?.length).toBeGreaterThan(0)
    expect(manifest.engines?.node).toBe('>=18')
    expect(manifest.main).toBe('./dist/index.cjs')
    expect(manifest.module).toBe('./dist/index.js')
    expect(manifest.types).toBe('./dist/index.d.ts')
    expect(manifest.exports?.['.']?.import?.default).toBe('./dist/index.js')
    expect(manifest.exports?.['.']?.require?.default).toBe('./dist/index.cjs')
    expect(manifest.exports?.['.']?.import?.types).toBe('./dist/index.d.ts')
    expect(manifest.exports?.['.']?.require?.types).toBe('./dist/index.d.cts')
    if (name === 'core') {
      expect(manifest.files).toContain('internal')
      const internalProxy = JSON.parse(
        readFileSync(new URL(`../../../packages/${name}/internal/package.json`, import.meta.url), 'utf8'),
      ) as { main?: string; module?: string; types?: string }
      expect(internalProxy.main).toBe('../dist/internal.cjs')
      expect(internalProxy.module).toBe('../dist/internal.js')
      expect(internalProxy.types).toBe('../dist/internal.d.ts')
      expect(manifest.exports?.['./internal']?.import?.default).toBe('./dist/internal.js')
      expect(manifest.exports?.['./internal']?.require?.default).toBe('./dist/internal.cjs')
    } else {
      expect(manifest.files).not.toContain('internal')
      expect(manifest.exports?.['./internal']).toBeUndefined()
      expect(manifest.peerDependencies?.react).toBe('^16.8.0 || ^17 || ^18 || ^19')
      expect(manifest.peerDependencies?.['react-dom']).toBeUndefined()
      expect(manifest.dependencies?.['use-sync-external-store']).toBeUndefined()
      expect(manifest.dependencies?.['@tanstack/react-virtual']).toBeUndefined()
    }
  }
})
