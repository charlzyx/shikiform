import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CORE_DIR = path.join(ROOT, 'packages/core')
const TSUP = path.join(ROOT, 'node_modules', '.bin', 'tsup')
const TSC = path.join(ROOT, 'node_modules', '.bin', 'tsc')
const TYPE_ROOTS = [path.join(ROOT, 'node_modules', '@types')]

let tmpRoot = ''
let distDir = ''

function runTsc(name: string, compilerOptions: Record<string, unknown>, source: string) {
  const dir = mkdtempSync(path.join(tmpRoot, `${name}-`))
  const tsconfig = path.join(dir, 'tsconfig.json')
  const entry = path.join(dir, 'index.ts')
  writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        paths: {
          '@shikiform/core': [path.join(distDir, 'index.d.ts')],
          '@shikiform/core/internal': [path.join(distDir, 'internal.d.ts')],
        },
        ...compilerOptions,
      },
      files: ['index.ts'],
    }),
  )
  writeFileSync(entry, source)
  return spawnSync(TSC, ['-p', tsconfig], { cwd: dir, encoding: 'utf8' })
}

describe('@shikiform/core .d.ts without DOM/@types/node globals (#29-8)', { timeout: 30_000 }, () => {
  beforeAll(() => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'shikiform-core-dts-'))
    distDir = path.join(tmpRoot, 'dist')
    const built = spawnSync(TSUP, ['--dts-only', '--out-dir', distDir], {
      cwd: CORE_DIR,
      encoding: 'utf8',
    })
    expect(built.status, built.stdout + built.stderr).toBe(0)
  }, 30_000)

  afterAll(() => {
    if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('compiles with lib:["ES2022"], types:[], skipLibCheck:false', () => {
    const result = runTsc(
      'es2022',
      { lib: ['ES2022'], types: [] },
      `
        import { createForm, EnumSource, type EnumLoadContext, type FormInstance, type Rule, type ValidateCtx } from '@shikiform/core'
        import type { FormEngine } from '@shikiform/core/internal'

        const src = EnumSource.from(async (id: string, ctx: EnumLoadContext) => {
          ctx.signal.throwIfAborted()
          return [{ label: id, value: id }]
        })
        const rule: Rule<string> = {
          validator: (_v, ctx: ValidateCtx) => (ctx.signal?.aborted ? 'aborted' : null),
        }
        const form: FormInstance<{ name: string }> = createForm({
          initialValues: { name: '' },
          fields: { name: { rules: rule } },
        })
        export type E = FormEngine<{ name: string }>
        export { form, src }
      `,
    )
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })

  it('remains bidirectionally compatible with DOM AbortSignal and fetch()', () => {
    const result = runTsc(
      'dom',
      { lib: ['ES2022', 'DOM'], types: [] },
      `
        import { createForm, EnumSource, type Rule } from '@shikiform/core'

        const src = EnumSource.from(async (q: string, { signal }) => {
          await fetch('/api?q=' + q, { signal })
          return [{ label: q, value: q }]
        })
        void src.load('a', new AbortController().signal)
        const rule: Rule<string> = {
          validator: async (v, { signal }) => {
            await fetch('/check?v=' + v, { signal })
            return null
          },
        }
        const form = createForm({
          initialValues: { name: '' },
          fields: { name: { rules: rule } },
        })
        export { form, src }
      `,
    )
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })

  it('remains bidirectionally compatible with @types/node AbortSignal and fetch()', () => {
    const result = runTsc(
      'node',
      { lib: ['ES2022'], types: ['node'], typeRoots: TYPE_ROOTS },
      `
        import { createForm, EnumSource, type Rule } from '@shikiform/core'

        const src = EnumSource.from(async (q: string, { signal }) => {
          await fetch('https://example.com?q=' + q, { signal })
          return [{ label: q, value: q }]
        })
        void src.load('a', new AbortController().signal)
        const rule: Rule<string> = {
          validator: async (v, { signal }) => {
            await fetch('https://example.com?v=' + v, { signal })
            return null
          },
        }
        const form = createForm({
          initialValues: { name: '' },
          fields: { name: { rules: rule } },
        })
        export { form, src }
      `,
    )
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })
})
