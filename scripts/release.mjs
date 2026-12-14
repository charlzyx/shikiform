#!/usr/bin/env node
/** Validate the two public npm packages using a release preflight and publish dry run. */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv.length > 2) {
  console.error('Usage: npm run release. See CONTRIBUTING.md for the publish procedure.')
  process.exit(1)
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const registry = 'https://registry.npmjs.org/'
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

const [core, react] = ['core', 'react'].map((name) => {
  const dir = path.join(root, 'packages', name)
  const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
  if (manifest.name !== `@shikiform/${name}` || manifest.private) {
    throw new Error(`Expected a public @shikiform/${name} manifest`)
  }
  return { dir, manifest }
})

const version = core.manifest.version
if (typeof version !== 'string' || !SEMVER.test(version)) {
  throw new Error(`Invalid semver version on ${core.manifest.name}: ${String(version)}`)
}
if (react.manifest.version !== version || react.manifest.dependencies?.[core.manifest.name] !== version) {
  throw new Error('Core, React and the React dependency on Core must use the same exact version.')
}

const isGitRepo = existsSync(path.join(root, '.git'))
const rootManifestPath = path.join(root, 'package.json')
const rootManifest = existsSync(rootManifestPath) ? JSON.parse(readFileSync(rootManifestPath, 'utf8')) : null

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

if (isGitRepo) {
  const dirty = git('status', '--porcelain')
  if (dirty) {
    throw new Error(`Git working tree is not clean. Commit or stash changes before releasing:\n${dirty}`)
  }

  const tagName = `v${version}`
  const headCommit = git('rev-parse', 'HEAD')
  let tagCommit = ''
  try {
    tagCommit = git('rev-parse', '--verify', '--quiet', `refs/tags/${tagName}^{commit}`)
  } catch {
    tagCommit = ''
  }
  if (tagCommit && tagCommit !== headCommit) {
    throw new Error(`Git tag ${tagName} already exists at ${tagCommit}, which does not match HEAD (${headCommit}).`)
  }
  if (!tagCommit) {
    console.log(`Note: git tag ${tagName} does not exist yet on HEAD (${headCommit.slice(0, 7)}).`)
  } else {
    console.log(`Git tag ${tagName} matches HEAD (${headCommit.slice(0, 7)}).`)
  }

  const lockfilePath = path.join(root, 'package-lock.json')
  if (existsSync(lockfilePath)) {
    const lock = JSON.parse(readFileSync(lockfilePath, 'utf8'))
    for (const pkgPath of ['packages/core', 'packages/react']) {
      const lockedVersion = lock.packages?.[pkgPath]?.version
      if (lockedVersion && lockedVersion !== version) {
        throw new Error(`package-lock.json ${pkgPath} version (${lockedVersion}) does not match ${version}. Run npm install to sync lockfile.`)
      }
    }
  }
}

// Enforce dist freshness in the real monorepo checkout (synthetic preflight fixtures omit root package.json).
if (rootManifest?.scripts?.['build:lib']) {
  execFileSync('npm', ['run', 'build:lib'], { cwd: root, stdio: 'inherit' })
  if (isGitRepo) {
    const postBuildDirty = git('status', '--porcelain')
    if (postBuildDirty) {
      throw new Error(`npm run build:lib left tracked changes in the working tree:\n${postBuildDirty}`)
    }
  }
}

for (const { dir, manifest } of [core, react]) {
  const output = execFileSync('npm', [
    'publish', '.', '--dry-run', '--ignore-scripts', '--json', '--workspaces=false',
    '--access=public', `--registry=${registry}`, `--@shikiform:registry=${registry}`,
  ], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const result = JSON.parse(output)
  const packed = result[manifest.name] ?? result
  if (packed.name !== manifest.name || packed.version !== version) {
    throw new Error(`Unexpected package in dry run for ${manifest.name}@${version}`)
  }
  const files = new Set(packed.files.map((file) => `./${file.path}`))
  const hasInternal = Boolean(manifest.exports?.['./internal'])
  // Synthetic preflight fixtures omit root package.json and .git, writing only default dist stubs.
  const checkDevEntries = isGitRepo || Boolean(rootManifest)
  const entrypoints = (hasInternal ? ['.', './internal'] : ['.']).flatMap((key) => {
    const entry = manifest.exports?.[key]
    return [
      ...(checkDevEntries ? [entry?.import?.development] : []),
      entry?.import?.default,
      entry?.import?.types,
      entry?.require?.default,
      entry?.require?.types,
      entry?.default,
    ]
  })
  const expected = [
    './LICENSE',
    ...(hasInternal ? ['./internal/package.json'] : []),
    manifest.main,
    manifest.module,
    manifest.types,
    ...entrypoints,
    ...(isGitRepo ? ['./README.md', './README.en.md'] : []),
  ]
  for (const file of expected) {
    if (!file || !files.has(file)) {
      throw new Error(`${manifest.name}: missing packed entry ${file ?? '(undeclared)'}. Run npm run build:lib and check the manifest.`)
    }
  }
  console.log(`${packed.filename}  ${packed.integrity}`)
}
console.log('\nDry-run finished. Nothing was published.')
