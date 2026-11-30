// Copy this fixture into the installed consumer. QA_TOOLING points to the review checkout.
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
const tooling = createRequire(path.resolve(process.env.QA_TOOLING, 'package.json'))
const React = require('react')
const { createForm, Field, Form, useField } = require('@shikiform/react')

function example() {
  const form = createForm({ initialValues: { name: 'Ada', secret: 'x' }, fields: { secret: { omit: true } } })
  function Edit() {
    const field = useField()
    return React.createElement('button', { type: 'button', id: field.id, onClick: () => field.onChange('Grace') }, field.value)
  }
  const app = React.createElement(Form, { form, id: 'check' }, React.createElement(Field, { name: 'name', component: Edit }))
  return { app, form }
}

async function run() {
  assert.equal(createForm, require('@shikiform/core').createForm)
  assert.equal((await import('@shikiform/react')).createForm, (await import('@shikiform/core')).createForm)
  const html = require('react-dom/server').renderToString(example().app)
  assert.match(html, /check-name/)
  assert.match(html, /Ada/)

  const legacy = Number(React.version.split('.')[0]) < 18
  const mount = legacy
    ? "const dom = require('react-dom'); dom.render(app, host); window.unmount = () => dom.unmountComponentAtNode(host)"
    : "const root = require('react-dom/client').createRoot(host); root.render(app); window.unmount = () => root.unmount()"
  const source = `
    const React = require('react')
    const { createForm, Field, Form, useField } = require('@shikiform/react')
    ${example.toString()}
    const { app, form } = example()
    window.form = form
    const host = document.getElementById('app')
    ${mount}
  `
  const result = await tooling('esbuild').build({
    stdin: { contents: source, resolveDir: __dirname }, bundle: true, write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const browser = await tooling('@playwright/test').chromium.launch()
  try {
    const page = await browser.newPage()
    await page.setContent('<div id="app"></div>')
    await page.addScriptTag({ content: result.outputFiles[0].text })
    await page.getByRole('button', { name: 'Ada' }).click({ timeout: 5000 })
    await page.getByRole('button', { name: 'Grace' }).waitFor({ timeout: 5000 })
    assert.deepEqual(await page.evaluate(() => window.form.submit()), { name: 'Grace' })
    await page.evaluate(() => window.unmount())
    assert.equal(await page.locator('#app > *').count(), 0)
  } finally {
    await browser.close()
  }
  console.log('React', React.version, 'passed Node SSR and Chromium edit/submit/unmount')
}

run().catch(error => { console.error(error); process.exitCode = 1 })
