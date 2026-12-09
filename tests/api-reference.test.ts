import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const directories: string[] = []
const script = path.resolve('scripts/check-api-reference.mjs')
const realDocs = path.resolve('docs-site/src/content/docs')

function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shikiform-reference-'))
  directories.push(dir)
  cpSync(path.join(realDocs, 'api.mdx'), path.join(dir, 'api.mdx'))
  cpSync(path.join(realDocs, 'reference'), path.join(dir, 'reference'), { recursive: true })
  mkdirSync(path.join(dir, 'en'), { recursive: true })
  cpSync(path.join(realDocs, 'en/api.mdx'), path.join(dir, 'en/api.mdx'))
  cpSync(path.join(realDocs, 'en/reference'), path.join(dir, 'en/reference'), { recursive: true })
  return dir
}

function check(dir: string) {
  return spawnSync(process.execPath, [script, '--docs-dir', dir], { encoding: 'utf8' })
}

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// Each case spawns a full TypeScript program (~3s alone); under a loaded parallel run it can pass 5s.
describe('public API reference coverage (ZH + EN)', { timeout: 30_000 }, () => {
  it('covers every public core/react value and type export in ZH + EN and maps detailed sections', () => {
    const result = check(realDocs)
    expect(result.status, result.stderr).toBe(0)
    const manifest = JSON.parse(readFileSync(path.join(realDocs, 'reference/exports.json'), 'utf8'))
    const detailedCount = Object.values(manifest).reduce((sum: number, scope) => sum + Object.keys(scope as object).length, 0)
    expect(detailedCount).toBeGreaterThanOrEqual(22)
    expect(result.stdout).toContain(`${detailedCount} detailed reference sections`)
    expect(result.stdout).toContain('core values')
    expect(result.stdout).toContain('react types')
  })

  it('fails when a detailed Hook or core utility disappears from exports.json', () => {
    const dir = fixture()
    const file = path.join(dir, 'reference/exports.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    delete manifest['@shikiform/react'].useField
    delete manifest['@shikiform/core'].comboOptions
    writeFileSync(file, JSON.stringify(manifest))
    const result = check(dir)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Missing reference for @shikiform/react:useField')
    expect(result.stderr).toContain('Missing reference for @shikiform/core:comboOptions')
  })

  it('rejects an invented export in exports.json', () => {
    const dir = fixture()
    const file = path.join(dir, 'reference/exports.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    manifest['@shikiform/react'].useRow = 'reference/react-hooks.mdx'
    writeFileSync(file, JSON.stringify(manifest))
    const result = check(dir)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Not a public export in this scope: @shikiform/react:useRow')
  })

  it('fails when a detailed section heading is missing in ZH or EN reference pages', () => {
    const dir = fixture()
    const zhFile = path.join(dir, 'reference/react-hooks.mdx')
    writeFileSync(zhFile, readFileSync(zhFile, 'utf8').replace(/^## useField$/m, '## A broken heading'))
    const enFile = path.join(dir, 'en/reference/react-hooks.mdx')
    writeFileSync(enFile, readFileSync(enFile, 'utf8').replace(/^## mapProps$/m, '## Broken mapProps heading'))
    const result = check(dir)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Missing named section reference/react-hooks.mdx#useField')
    expect(result.stderr).toContain('Missing named section en/reference/react-hooks.mdx#mapProps')
  })

  it('fails when a public value export or type export is removed from ZH or EN api.mdx', () => {
    const dir = fixture()
    const zhApi = path.join(dir, 'api.mdx')
    writeFileSync(zhApi, readFileSync(zhApi, 'utf8').replaceAll('ComboRow', 'RemovedType'))
    const enApi = path.join(dir, 'en/api.mdx')
    writeFileSync(
      enApi,
      readFileSync(enApi, 'utf8')
        .replaceAll('FieldKit', 'RemovedComponent')
        .replaceAll('SortChangeLike', 'RemovedSorter'),
    )
    const result = check(dir)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Missing type export in api.mdx for @shikiform/core:ComboRow')
    expect(result.stderr).toContain('Missing type export in api.mdx for @shikiform/react:ComboRow')
    expect(result.stderr).toContain('Missing value export in en/api.mdx for @shikiform/react:FieldKit')
    expect(result.stderr).toContain('Missing type export in en/api.mdx for @shikiform/react:SortChangeLike')
  })

  it('ignores plain-prose mentions outside code spans, code blocks, and headings', () => {
    const dir = fixture()
    const enApi = path.join(dir, 'en/api.mdx')
    const stripped = readFileSync(enApi, 'utf8').replace(/`[^`]*\bFieldKit\b[^`]*`/g, 'FieldKit')
    writeFileSync(enApi, stripped)
    const result = check(dir)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Missing value export in en/api.mdx for @shikiform/react:FieldKit')
  })
})
