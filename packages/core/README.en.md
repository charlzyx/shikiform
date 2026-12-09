# @shikiform/core

[简体中文](./README.md) · **English**

React-free TypeScript form engine managing values, draft-based reactive effects, sync/async and Standard Schema validation, async enum sources, and tree coordinate utilities.

> Most React applications should install [`@shikiform/react`](https://www.npmjs.com/package/@shikiform/react) instead — it depends on this package, re-exports all runtime APIs from `@shikiform/core`, and includes headless React bindings and Pro hooks.

## Installation

```bash
npm i @shikiform/core
```

Requires Node.js `>= 18` (or a modern browser with `AbortController`).

## Minimal example

```ts
import { createForm, defineEffects, enUS } from '@shikiform/core'

type Values = { price: number; qty: number; total: number; discount: number }

const effects = defineEffects<Values>(({ reaction }) => {
  reaction((d) => {
    const subtotal = (d.price.$value ?? 0) * (d.qty.$value ?? 0)
    d.total.$value = Math.max(0, subtotal - (d.discount.$value ?? 0))
  })
})

const form = createForm<Values>({
  messages: enUS,
  initialValues: { price: 100, qty: 2, total: 200, discount: 0 },
  fields: {
    price: { rules: { min: 0 } },
    qty: { rules: { min: 1 } },
  },
  effects: [effects],
})

form.setValue('qty', 3)
console.log(form.getValue('total')) // 300

const payload = await form.submit()
console.log(payload)
```

## Documentation & migration

- Overview: <https://shikiform.pages.dev/en/>
- Quick start: <https://shikiform.pages.dev/en/guide/quick-start>
- API overview: <https://shikiform.pages.dev/en/api>
- Core reference: <https://shikiform.pages.dev/en/reference/core>
- Upgrading to 0.9.0: <https://shikiform.pages.dev/en/practices/migration-faq#upgrading-from-08x-to-090>

## License

MIT
