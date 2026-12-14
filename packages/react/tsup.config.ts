import { readFileSync, rmSync } from 'node:fs'
import { defineConfig, type Options } from 'tsup'

type EsbuildPlugin = NonNullable<Options['esbuildPlugins']>[number]

/**
 * Fold process-guarded NODE_ENV expressions to `"development"` in `.dev.js` so browser dev servers
 * (`vite`, Webpack dev, Next.js dev) run every dev warning and guard without `window.process`.
 */
function devNodeEnvPlugin(): EsbuildPlugin {
  return {
    name: 'shikiform-dev-node-env',
    setup(build) {
      build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, (args) => {
        if (args.path.includes('node_modules')) return undefined
        const source = readFileSync(args.path, 'utf8')
        const next = source
          .replace(
            /\(\s*typeof\s+process\s*===\s*['"]undefined['"]\s*\?\s*['"]production['"]\s*:\s*process\.env\.NODE_ENV\s*\)/g,
            '"development"',
          )
          .replace(
            /\(\s*typeof\s+process\s*!==\s*['"]undefined['"]\s*\?\s*process\.env\.NODE_ENV\s*:\s*['"]production['"]\s*\)/g,
            '"development"',
          )
          .replace(
            /typeof\s+process\s*!==\s*['"]undefined['"]\s*&&\s*process\.env\.NODE_ENV/g,
            '"development"',
          )
        if (next === source) return undefined
        const loader = args.path.endsWith('.tsx')
          ? 'tsx'
          : args.path.endsWith('.jsx')
            ? 'jsx'
            : args.path.endsWith('.js') || args.path.endsWith('.mjs') || args.path.endsWith('.cjs')
              ? 'js'
              : 'ts'
        return { contents: next, loader }
      })
    },
  }
}

const shared: Options = {
  entry: ['src/index.ts'],
  clean: false,
  sourcemap: true,
  splitting: true,
  treeshake: true,
  external: [/^@shikiform\//, 'react', 'react-dom'],
  target: 'es2019',
  tsconfig: 'tsconfig.json',
  esbuildOptions(options) {
    options.jsx = 'transform'
    options.jsxFactory = 'React.createElement'
    options.jsxFragment = 'React.Fragment'
  },
}

export default defineConfig((options) => {
  const outDir = options.outDir ?? 'dist'
  const isDtsOnly = Boolean(
    (options as { dtsOnly?: boolean }).dtsOnly ||
      (typeof options.dts === 'object' && options.dts?.only),
  )
  if (!options.watch) rmSync(outDir, { recursive: true, force: true })
  const defaultBuild: Options = {
    ...shared,
    outDir,
    format: ['esm', 'cjs'],
    dts: options.dts ?? true,
  }
  if (isDtsOnly) return [defaultBuild]
  return [
    defaultBuild,
    {
      ...shared,
      outDir,
      format: ['esm'],
      dts: false,
      outExtension: () => ({ js: '.dev.js' }),
      define: { 'process.env.NODE_ENV': '"development"' },
      esbuildPlugins: [devNodeEnvPlugin()],
    },
  ]
})
