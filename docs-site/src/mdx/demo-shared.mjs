import path from 'node:path'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import { visit } from 'unist-util-visit'

export const docsRoot = path.resolve(import.meta.dirname, '../content/docs')

/** 判断 fence meta 是否带 preview / live 标记。 */
export const isDemoFence = (node) =>
  ['tsx', 'jsx'].includes(node.lang ?? '') && /(?:^|\s)(preview|live)(?:\s|$)/.test(node.meta ?? '')

/** 与 Vite 插件（shikiform-vite.mjs）共享的稳定 island 标识。 */
export function demoId(file, index) {
  const relative = path.relative(docsRoot, file).split(path.sep).join('/')
  return `demo-${Buffer.from(relative).toString('base64url')}-${index}`
}

export function previewBlocks(text, accept = isDemoFence) {
  const blocks = []
  visit(unified().use(remarkParse).parse(text), 'code', node => {
    if (accept(node)) blocks.push(node)
  })
  return blocks
}
