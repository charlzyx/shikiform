/**
 * Vite 插件：
 * 1. `virtual:shikiform-demo-imports` — 可编辑示例允许 import 的包 → 懒加载映射；
 * 2. `*?shikiform-demo` — build 时用 esbuild 编译 preview 围栏源码，SSR/首屏直出。
 */
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { transformWithEsbuild } from 'vite'
import { demoId, docsRoot as DOCS, previewBlocks } from './demo-shared.mjs'

const SITE_UI = path.resolve(import.meta.dirname, '../ui')
const SITE_PACKAGE = path.resolve(import.meta.dirname, '../../package.json')

/** 扫描教程练习文件：01-start → { starter, solution }。 */
async function tutorialPairs(locale = '') {
  const directory = path.join(DOCS, locale, 'tutorial', '_files')
  const names = new Set()
  try {
    for (const name of await readdir(directory)) {
      if (name.endsWith('.tsx')) names.add(name.replace(/\.solution\.tsx$/, '').replace(/\.tsx$/, ''))
    }
  } catch {
    return {}
  }
  const pairs = {}
  for (const name of names) {
    pairs[locale ? `${locale}-${name}` : name] = {
      starter: await readFile(path.join(directory, `${name}.tsx`), 'utf8'),
      solution: await readFile(path.join(directory, `${name}.solution.tsx`), 'utf8').catch(() => ''),
    }
  }
  return pairs
}

/** 虚拟模块：教程练习的起始代码和参考写法。 */
export function shikiformTutorials() {
  const virtualId = 'virtual:shikiform-tutorials'
  const resolved = '\0' + virtualId
  return {
    name: 'shikiform-tutorials',
    resolveId(source) {
      if (source === virtualId) return resolved
    },
    async load(source) {
      if (source !== resolved) return
      const pairs = { ...await tutorialPairs(), ...await tutorialPairs('en') }
      return `export default ${JSON.stringify(pairs)}\n`
    },
  }
}


const DEMO_IMPORTS = [
  'react', 'react/jsx-runtime',
  '@shikiform/react', '@shikiform/core',
  '@site/ui',
  'zod',
  '@ui-sdk/react/button', '@ui-sdk/react/input', '@ui-sdk/react/number-input',
  '@ui-sdk/react/textarea', '@ui-sdk/react/select', '@ui-sdk/react/combobox',
  '@ui-sdk/react/checkbox', '@ui-sdk/react/radio', '@ui-sdk/react/switch',
  '@ui-sdk/react/slider', '@ui-sdk/react/date-picker', '@ui-sdk/react/dialog',
  '@ui-sdk/react/drawer', '@ui-sdk/react/popover', '@ui-sdk/react/tabs',
  '@ui-sdk/react/tooltip', '@ui-sdk/react/pagination', '@ui-sdk/react/separator',
  '@ui-sdk/react/toolbar', '@ui-sdk/react/field', '@ui-sdk/react/label',
]

/** 递归列出 docs 下的 .mdx 文件（相对路径）。 */
async function mdxFiles(dir, prefix = '') {
  const entries = await readdir(path.join(dir, prefix), { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...await mdxFiles(dir, relative))
    else if (entry.name.endsWith('.mdx')) files.push(relative)
  }
  return files
}

export function shikiformDemoImports() {
  const virtualId = 'virtual:shikiform-demo-imports'
  const resolved = '\0' + virtualId
  const loaders = DEMO_IMPORTS.map((name) => `  ${JSON.stringify(name)}: () => import(${JSON.stringify(name)}),`).join('\n')
  return {
    name: 'shikiform-demo-imports',
    async resolveId(source, importer) {
      if (source === virtualId) return resolved
      if (source === '@site/ui') return path.join(SITE_UI, 'index.ts')
      if (source.startsWith('@ui-sdk/') && (importer === resolved || importer?.startsWith(SITE_UI + path.sep))) {
        return this.resolve(source, SITE_PACKAGE, { skipSelf: true })
      }
    },
    load(source) {
      if (source !== resolved) return
      return `const loaders = {\n${loaders}\n};
export const names = Object.keys(loaders);
export function loadImport(name) {
  const load = loaders[name];
  if (!load) return Promise.reject(new Error('示例不能导入 ' + name + '，可用：' + names.join('、')));
  return load();
}\n`
    },
  }
}

/**
 * 虚拟模块：demo id → 编译后的组件。
 * Demo island 自己按 id 取组件（client:load 的 props 只能序列化字符串，函数传不进去），
 * 服务端同一份映射保证 SSR 直出。
 */
export function shikiformPreviews() {
  const modules = new Map()
  const componentMap = 'virtual:shikiform-demo-components'
  let scanned
  const ensureModules = () => (scanned ??= (async () => {
    for (const relative of await mdxFiles(DOCS)) {
      const file = path.join(DOCS, relative)
      const blocks = previewBlocks(await readFile(file, 'utf8'))
      blocks.forEach((node, index) => modules.set(demoId(file, index), { code: node.value, relative }))
    }
  })())
  return {
    name: 'shikiform-previews',
    enforce: 'pre',
    resolveId(source) {
      if (source === componentMap) return '\0' + componentMap
      const match = source.match(/^(.*)\?shikiform-demo=(demo-[\w-]+)\.tsx$/)
      if (match) return '\0' + match[2]
    },
    async load(id) {
      if (id === '\0' + componentMap) {
        await ensureModules()
        const ids = [...modules.keys()]
        const imports = ids.map((key, i) => `import c${i} from '?shikiform-demo=${key}.tsx';`)
        const entries = ids.map((key, i) => `  ${JSON.stringify(key)}: c${i},`)
        return [...imports, 'export default {', ...entries, '}'].join('\n')
      }
      if (!id.startsWith('\0demo-')) return
      await ensureModules()
      const entry = modules.get(id.slice(1))
      if (!entry) throw new Error(`Missing demo module: ${id}`)
      const result = await transformWithEsbuild(entry.code, `${entry.relative}.demo.tsx`, { loader: 'tsx', jsx: 'automatic' })
      return { code: result.code, map: result.map }
    },
  }
}

/**
 * Workaround for @astrojs/react + React 19 + Astro ClientRouter:
 * @astrojs/react hydrates inside startTransition and calls r.unmount() synchronously on
 * astro:unmount. If the user navigates away before hydration finishes, React 19 reports
 * recoverable error #424 ("early update before anything was able hydrate") for that
 * already-unmounting island. Suppress only #424 on an island that is actively unmounting;
 * every genuine hydration error still surfaces via reportError().
 */
export function astroReactUnmountGuard() {
  const target = /const r = hydrateRoot\(element, componentEl, renderOptions\);\s*element\.addEventListener\("astro:unmount", \(\) => r\.unmount\(\), \{ once: true \}\);/
  return {
    name: 'astro-react-unmount-guard',
    transform(code, id) {
      const cleanId = id.split('?')[0]
      if (!/[\\/]@astrojs[\\/]react[\\/]dist[\\/]client\.js$/.test(cleanId)) return
      if (!target.test(code)) return
      return code.replace(
        target,
        `let unmounting = false;
			const r = hydrateRoot(element, componentEl, {
				...renderOptions,
				onRecoverableError(error) {
					if (unmounting && error instanceof Error && (error.message.includes("424") || error.message.includes("early update"))) return;
					if (typeof reportError === "function") reportError(error);
					else console.error(error);
				},
			});
			element.addEventListener("astro:unmount", () => { unmounting = true; r.unmount(); }, { once: true });`,
      )
    },
  }
}
