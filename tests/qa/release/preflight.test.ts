import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const npmTimeout = 30_000
let work: string

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'shikiform-release-preflight-'))
  mkdirSync(join(work, 'scripts'))
  copyFileSync(join(root, 'scripts/release.mjs'), join(work, 'scripts/release.mjs'))
  for (const name of ['core', 'react']) {
    const dir = join(work, 'packages', name)
    const pkg = JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8'))
    pkg.scripts = { prepack: 'node -e "require(\'node:fs\').writeFileSync(\'prepack-ran\', \'1\')"' }
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg))
    for (const file of ['LICENSE', 'internal/package.json', 'dist/index.js', 'dist/index.cjs',
      'dist/index.d.ts', 'dist/index.d.cts', 'dist/internal.js', 'dist/internal.cjs',
      'dist/internal.d.ts', 'dist/internal.d.cts']) {
      const target = join(dir, file)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, '\n')
    }
  }
})

afterEach(() => rmSync(work, { recursive: true, force: true }))

function preflight(...args: string[]) {
  const result = spawnSync(process.execPath, [join(work, 'scripts/release.mjs'), ...args], {
    cwd: work,
    encoding: 'utf8',
    env: {
      ...process.env,
      npm_config_offline: 'true',
      npm_config_cache: join(work, 'npm-cache'),
      npm_config_update_notifier: 'false',
    },
    timeout: npmTimeout,
  })
  if (result.error) throw result.error
  return result
}

it('validates both publish dry runs without running lifecycle scripts or writing tarballs', () => {
  const result = preflight()
  expect(result.stderr).not.toMatch(/Error:/)
  expect(result.status).toBe(0)
  for (const name of ['core', 'react']) {
    expect(result.stdout).toMatch(new RegExp(`shikiform-${name}-.+\\.tgz\\s+sha512-`))
    const dir = join(work, 'packages', name)
    expect(existsSync(join(dir, 'prepack-ran'))).toBe(false)
    expect(readdirSync(dir).some((file) => file.endsWith('.tgz'))).toBe(false)
  }
}, npmTimeout + 5_000)

it('rejects a missing CommonJS declaration even when the ESM runtime exists', () => {
  rmSync(join(work, 'packages/react/dist/index.d.cts'))
  const result = preflight()
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('@shikiform/react: missing packed entry ./dist/index.d.cts')
}, npmTimeout + 5_000)

it('rejects mismatched dependency versions before invoking npm', () => {
  const file = join(work, 'packages/react/package.json')
  const pkg = JSON.parse(readFileSync(file, 'utf8'))
  pkg.dependencies['@shikiform/core'] = `^${pkg.version}`
  writeFileSync(file, JSON.stringify(pkg))
  const result = preflight()
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('use the same exact version')
  expect(result.stdout).toBe('')
})

it('rejects the publish option', () => {
  const result = preflight('--publish')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('Usage: npm run release')
})
