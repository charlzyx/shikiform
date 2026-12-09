# @shikiform/react

**简体中文** · [English](./README.en.md)

ShikiForm 的零 UI 库依赖 React 绑定与无 UI Pro Hooks（`useQueryTable`、`useArrayTable`、`useColumnSettings`、`useShadowForm`、`useSuggestion`、`useLazyCascader`），并完整重导出 `@shikiform/core` 运行时 API。

## 安装

```bash
npm i @shikiform/react
```

依赖要求：`react`（`^16.8.0 || ^17 || ^18 || ^19`，不强制要求 `react-dom`），Node.js `>= 18`。

## 最小示例

```tsx
import { useState, type ReactNode } from 'react'
import { Form, Submit, typed, useField, useFieldDecorator, useForm } from '@shikiform/react'

type Values = { name: string; email: string }

function FieldItem({ children }: { children?: ReactNode }) {
  const d = useFieldDecorator()
  return (
    <div>
      <label {...d.labelProps}>
        {d.required ? '* ' : ''}
        {d.label}
      </label>
      {children}
      {d.errorProps && <small {...d.errorProps}>{d.errors[0]}</small>}
    </div>
  )
}

function TextInput() {
  const field = useField<string>()
  return (
    <input
      id={field.id}
      value={field.value ?? ''}
      onChange={(e) => field.onChange(e.target.value)}
      onBlur={field.onBlur}
    />
  )
}

export function ProfileForm() {
  const [submitted, setSubmitted] = useState('')
  const form = useForm<Values>({ initialValues: { name: '', email: '' } })
  const F = typed(form)

  return (
    <Form form={form} onSubmit={(values) => setSubmitted(JSON.stringify(values))}>
      <F.Field name="name" title="姓名" required decorator={[FieldItem]} component={[TextInput]} />
      <F.Field name="email" title="邮箱" required rules={{ format: 'email' }} decorator={[FieldItem]} component={[TextInput]} />
      <Submit>提交</Submit>
      {submitted && <pre>{submitted}</pre>}
    </Form>
  )
}
```

接入 Ant Design、TDesign React、MUI、Mantine 或 shadcn/ui 时，用 `connect` / `mapProps` 与 `useFieldDecorator` 封装一次即可在全项目复用。

## 文档与迁移

- 文档首页：<https://shikiform.pages.dev/>
- 快速开始：<https://shikiform.pages.dev/guide/quick-start>
- 接入组件库：<https://shikiform.pages.dev/guide/headless>
- API 总览：<https://shikiform.pages.dev/api>
- React Hooks 参考：<https://shikiform.pages.dev/reference/react-hooks>
- 0.9.0 迁移指南：<https://shikiform.pages.dev/practices/migration-faq#从-08x-升级到-090>

## 许可证

MIT
