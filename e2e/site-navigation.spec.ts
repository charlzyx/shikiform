import { expect, test } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PLAY_ROUTES } from '../playground/routes'

test('the deployment build contains the docs and every playground route, without a SPA fallback', () => {
  expect(existsSync(path.resolve('dist/examples/index.html'))).toBe(true)
  for (const route of PLAY_ROUTES) {
    const shell = readFileSync(path.resolve('dist/play', route, 'index.html'), 'utf8')
    expect(shell).toContain('/play/assets/')
  }
})

test('tutorial pages keep framework previous/next navigation and retain the live example', () => {
  const html = readFileSync(path.resolve('dist/tutorial/2-state-rules/index.html'), 'utf8')
  expect(html).not.toContain('tutorial-nav')
  expect(html).toContain('/tutorial/1-start')
  expect(html).toContain('/tutorial/3-linkage-array')
  expect(html).toContain('tutorial-play')
  expect(html).toContain('字段状态与路径继承')
})

for (const [label, route, heading] of [
  ['SKU 选择器', 'sku-picker', 'SKU 选择器'],
  ['SKU 表格', 'sku-editor', 'SKU 表格'],
  ['供应商和产品', 'merged', '供应商和产品'],
  ['查询表', 'query', '查询表'],
  ['订单行', 'orders', '订单行'],
  ['显隐对照', 'display', '显隐'],
] as const) {
  test(`the guide opens ${label}, which still works after refresh and back`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto('/examples')
    await page.getByRole('link', { name: label, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/play/${route}/?$`))
    const content = page.getByRole('heading', { name: heading, exact: true })
    await expect(content).toBeVisible()
    await page.reload()
    await expect(content).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: '示例库', exact: true, level: 1 })).toBeVisible()
    expect(errors).toEqual([])
  })
}

// Cloudflare 以带斜杠的目录索引作为规范 URL；_redirects 里不能有相反方向的规则。
test('directory landing pages do not redirect against Pages canonical URLs', () => {
  const redirects = readFileSync(path.resolve('dist/_redirects'), 'utf8')
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
  expect(existsSync(path.resolve('dist/tutorial/index.html'))).toBe(true)
  expect(existsSync(path.resolve('dist/guide/quick-start/index.html'))).toBe(true)
  // Astro 输出目录索引（guide/x/index.html），Pages 会把 /guide/x 308 到 /guide/x/；
  // 任何「去掉尾斜杠」的规则（含 /guide/:name/ → /guide/:name）都会和它打成死循环。
  const stripsSlash = redirects.filter(([from, to]) => from && to && from.endsWith('/') && from.length > 1 && to === from.slice(0, -1))
  expect(stripsSlash).toEqual([])
})

test('the docs layout exposes the outline and the example page links named Hooks', async ({ page }) => {
  await page.goto('/guide/concepts')
  // Nimbus 侧栏 → 参考页，大纲（TOC）列出命名 Hook 小节。
  await page.getByRole('link', { name: 'React Hooks', exact: true }).first().click()
  const toc = page.locator('nav[aria-label*="目录"], aside')
  await expect(toc.getByRole('link', { name: 'useField', exact: true }).first()).toBeVisible()
})

test('header, homepage hero, and doc edit link expose the GitHub repository', async ({ page }) => {
  const repoUrl = 'https://github.com/charlzyx/shikiform'
  await page.goto('/')
  await expect(page.locator('header').getByRole('link', { name: 'GitHub', exact: true })).toHaveAttribute('href', repoUrl)
  await expect(page.locator('main').getByRole('link', { name: 'GitHub', exact: true })).toHaveAttribute('href', repoUrl)

  await page.goto('/guide/quick-start')
  await expect(page.locator('header').getByRole('link', { name: 'GitHub', exact: true })).toHaveAttribute('href', repoUrl)
  await expect(page.getByRole('link', { name: '在 GitHub 上编辑此页', exact: true })).toHaveAttribute(
    'href',
    `${repoUrl}/edit/main/docs-site/src/content/docs/guide/quick-start.mdx`,
  )

  await page.goto('/en/guide/quick-start')
  await expect(page.getByRole('link', { name: 'Edit this page', exact: true })).toHaveAttribute(
    'href',
    `${repoUrl}/edit/main/docs-site/src/content/docs/en/guide/quick-start.mdx`,
  )

  await page.setViewportSize({ width: 375, height: 812 })
  await expect(page.locator('header').getByRole('link', { name: 'GitHub', exact: true })).toBeInViewport({ ratio: 1 })
  const headerOverflow = await page.locator('header').evaluate((el) => el.scrollWidth > el.clientWidth)
  expect(headerOverflow).toBe(false)
})
