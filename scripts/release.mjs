#!/usr/bin/env node
/** Validate the two public npm packages using a publish dry run. */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv.length > 2) {
  console.error('Usage: npm run release. See CONTRIBUTING.md for the publish procedure.')
  process.exit(1)
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const registry = 'https://registry.npmjs.org/'
const [core, react] = ['core', 'react'].map((name) => {
  const dir = path.join(root, 'packages', name)
  const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
  if (manifest.name !== `@shikiform/${name}` || manifest.private) {
    throw new Error(`Expected a public @shikiform/${name} manifest`)
  }
  return { dir, manifest }
})
const version = core.manifest.version
if (react.manifest.version !== version || react.manifest.dependencies?.[core.manifest.name] !== version) {
  throw new Error('Core, React and the React dependency on Core must use the same exact version.')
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
  const entrypoints = ['.', './internal'].flatMap((key) => {
    const entry = manifest.exports?.[key]
    return [entry?.import?.default, entry?.import?.types, entry?.require?.default, entry?.require?.types, entry?.default]
  })
  const expected = ['./LICENSE', './internal/package.json', manifest.main, manifest.module, manifest.types, ...entrypoints]
  for (const file of expected) {
    if (!file || !files.has(file)) {
      throw new Error(`${manifest.name}: missing packed entry ${file ?? '(undeclared)'}. Run npm run build:lib and check the manifest.`)
    }
  }
  console.log(`${packed.filename}  ${packed.integrity}`)
}
console.log('\nDry-run finished. Nothing was published.')
