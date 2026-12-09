# @shikiform/core

**简体中文** · [English](./README.en.md)

不依赖 React 或任何 UI 库的 TypeScript 表单引擎，集中管理表单值、基于 draft 的联动、同步/异步与 Standard Schema 校验、枚举源和树坐标运算。

> React 项目直接安装 [`@shikiform/react`](https://www.npmjs.com/package/@shikiform/react) 即可——它已依赖本包、完整重导出本包运行时 API，并提供无 UI React 绑定与 Pro Hooks。

## 安装

```bash
npm i @shikiform/core
```

运行环境要求：Node.js `>= 18`（或支持 `AbortController` 的现代浏览器）。

## 最小示例

```ts
import { createForm, defineEffects } from '@shikiform/core'

type Values = { price: number; qty: number; total: number; discount: number }

const effects = defineEffects<Values>(({ reaction }) => {
  reaction((d) => {
    const subtotal = (d.price.$value ?? 0) * (d.qty.$value ?? 0)
    d.total.$value = Math.max(0, subtotal - (d.discount.$value ?? 0))
  })
})

const form = createForm<Values>({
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

## 文档与迁移

- 文档首页：<https://shikiform.pages.dev/>
- 快速开始：<https://shikiform.pages.dev/guide/quick-start>
- API 总览：<https://shikiform.pages.dev/api>
- Core 参考：<https://shikiform.pages.dev/reference/core>
- 0.9.0 迁移指南：<https://shikiform.pages.dev/practices/migration-faq#从-08x-升级到-090>

## 许可证

MIT
