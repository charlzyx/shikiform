#!/usr/bin/env node
/** Guard documentation discoverability against every real public value and type export (ZH + EN). */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
function option(flag, fallback) {
  const index = args.indexOf(flag)
  if (index < 0) return fallback
  if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing ${flag} value`)
  return path.resolve(args[index + 1])
}
const docs = option('--docs-dir', path.join(root, 'docs-site', 'src', 'content', 'docs'))
const manifestFile = option('--manifest', path.join(docs, 'reference', 'exports.json'))
for (const arg of args.filter((arg) => arg.startsWith('--'))) {
  if (!['--docs-dir', '--manifest', '--list'].includes(arg)) throw new Error(`Unknown option ${arg}`)
}

const entries = {
  '@shikiform/core': 'packages/core/src/index.ts',
  '@shikiform/react': 'packages/react/src/index.ts',
}
const detailedSelectors = {
  '@shikiform/core': (name) => ['createForm', 'defineEffects', 'comboMatch', 'comboOptions'].includes(name),
  '@shikiform/react': (name) =>
    /^use[A-Z]/.test(name) || ['typed', 'connect', 'mapProps', 'enumItems', 'ENUM_COLORS'].includes(name),
}

const program = ts.createProgram(Object.values(entries).map((file) => path.join(root, file)), {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  skipLibCheck: true,
  noEmit: true,
  baseUrl: root,
  paths: {
    '@shikiform/core': ['packages/core/src/index.ts'],
    '@shikiform/core/internal': ['packages/core/src/internal.ts'],
    '@shikiform/react': ['packages/react/src/index.ts'],
  },
})
const checker = program.getTypeChecker()
const actual = {}
for (const [module, file] of Object.entries(entries)) {
  const source = program.getSourceFile(path.join(root, file))
  const symbol = source && checker.getSymbolAtLocation(source)
  if (!symbol) throw new Error(`Cannot inspect ${module}`)
  const values = []
  const types = []
  for (const exported of checker.getExportsOfModule(symbol)) {
    const target = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported
    if (target.flags & ts.SymbolFlags.Value) values.push(exported.name)
    else types.push(exported.name)
  }
  values.sort()
  types.sort()
  const isDetailed = detailedSelectors[module]
  actual[module] = {
    values,
    types,
    detailed: values.filter(isDetailed),
  }
}

if (args.includes('--list')) {
  process.stdout.write(`${JSON.stringify(actual, null, 2)}\n`)
  process.exit(0)
}

/** Collect identifier tokens that appear in fenced code blocks, inline code spans, or headings. */
function collectDocumentedSymbols(markdown) {
  const tokens = new Set()
  const addTokens = (snippet) => {
    for (const match of snippet.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)) tokens.add(match[0])
  }
  const lines = markdown.split(/\r?\n/)
  let fence = null
  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/)
    if (!fence && fenceMatch) {
      fence = { char: fenceMatch[1][0], length: fenceMatch[1].length }
      continue
    }
    if (fence) {
      const closeMatch = line.match(/^\s*(`{3,}|~{3,})\s*$/)
      if (closeMatch && closeMatch[1][0] === fence.char && closeMatch[1].length >= fence.length) {
        fence = null
        continue
      }
      addTokens(line)
      continue
    }
    if (/^#{1,6}\s+/.test(line)) addTokens(line)
    for (const inline of line.matchAll(/(`+)([^`]*?)\1/g)) addTokens(inline[2])
  }
  return tokens
}

const errors = []

// 1. Check detailed reference sections in both ZH and EN reference pages.
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
if (Object.keys(manifest).sort().join('|') !== Object.keys(entries).sort().join('|')) {
  errors.push('Reference module set does not match public modules')
}
for (const [module, info] of Object.entries(actual)) {
  const mapped = manifest[module] ?? {}
  for (const name of info.detailed) {
    if (!mapped[name]) errors.push(`Missing reference for ${module}:${name}`)
  }
  for (const name of Object.keys(mapped)) {
    if (!info.detailed.includes(name)) errors.push(`Not a public export in this scope: ${module}:${name}`)
  }
  for (const name of info.detailed.filter((item) => mapped[item])) {
    const target = mapped[name]
    if (typeof target !== 'string' || !/^reference\/[a-z-]+\.mdx$/.test(target)) {
      errors.push(`Invalid reference path for ${module}:${name}`)
      continue
    }
    for (const rel of [target, `en/${target}`]) {
      let source
      try { source = readFileSync(path.join(docs, rel), 'utf8') }
      catch { errors.push(`Missing reference page ${rel}`); continue }
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const heading = new RegExp(`^## ${escaped}(?:\\s.*)?$`, 'm')
      const start = source.search(heading)
      if (start < 0) { errors.push(`Missing named section ${rel}#${name}`); continue }
      const after = source.slice(start).split('\n').slice(1).join('\n')
      const section = after.split(/^## /m)[0]
      if (!/```tsx?(?:\s|\n)/.test(section)) errors.push(`Missing signature code in ${rel}#${name}`)
      if (section.replace(/\s/g, '').length < 100) errors.push(`Reference is only an index entry: ${rel}#${name}`)
    }
  }
}

// 2. Check every public value export and exported type in both ZH and EN API reference pages.
for (const rel of ['api.mdx', 'en/api.mdx']) {
  let source
  try { source = readFileSync(path.join(docs, rel), 'utf8') }
  catch { errors.push(`Missing API reference page ${rel}`); continue }
  const symbols = collectDocumentedSymbols(source)
  for (const [module, info] of Object.entries(actual)) {
    for (const name of info.values) {
      if (!symbols.has(name)) errors.push(`Missing value export in ${rel} for ${module}:${name}`)
    }
    for (const name of info.types) {
      if (!symbols.has(name)) errors.push(`Missing type export in ${rel} for ${module}:${name}`)
    }
  }
}

if (errors.length) throw new Error(errors.join('\n'))
const core = actual['@shikiform/core']
const react = actual['@shikiform/react']
const detailedCount = Object.values(actual).reduce((sum, info) => sum + info.detailed.length, 0)
console.log(
  `API reference coverage passed: ${core.values.length} core values, ${core.types.length} core types, ` +
    `${react.values.length} react values, ${react.types.length} react types (ZH + EN), and ${detailedCount} detailed reference sections`,
)
