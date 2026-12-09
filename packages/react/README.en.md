# @shikiform/react

[简体中文](./README.md) · **English**

Zero-UI-dependency React bindings, control adapters (`connect` / `mapProps`), and headless Pro hooks (`useQueryTable`, `useArrayTable`, `useColumnSettings`, `useShadowForm`, `useSuggestion`, `useLazyCascader`) for ShikiForm. Re-exports all `@shikiform/core` runtime APIs.

## Installation

```bash
npm i @shikiform/react
```

Requirements: peer dependency `react` (`^16.8.0 || ^17 || ^18 || ^19`; `react-dom` is not required), Node.js `>= 18`.

## Minimal example

```tsx
import { useState, type ReactNode } from 'react'
import { enUS, Form, Submit, typed, useField, useFieldDecorator, useForm } from '@shikiform/react'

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
  const form = useForm<Values>({ messages: enUS, initialValues: { name: '', email: '' } })
  const F = typed(form)

  return (
    <Form form={form} onSubmit={(values) => setSubmitted(JSON.stringify(values))}>
      <F.Field name="name" title="Name" required decorator={[FieldItem]} component={[TextInput]} />
      <F.Field name="email" title="Email" required rules={{ format: 'email' }} decorator={[FieldItem]} component={[TextInput]} />
      <Submit>Submit</Submit>
      {submitted && <pre>{submitted}</pre>}
    </Form>
  )
}
```

To connect Ant Design, TDesign React, MUI, Mantine, or shadcn/ui, wrap your inputs once with `connect` / `mapProps` and build a layout decorator with `useFieldDecorator`.

## Documentation & migration

- Overview: <https://shikiform.pages.dev/en/>
- Quick start: <https://shikiform.pages.dev/en/guide/quick-start>
- Connecting a UI library: <https://shikiform.pages.dev/en/guide/headless>
- API overview: <https://shikiform.pages.dev/en/api>
- React hooks reference: <https://shikiform.pages.dev/en/reference/react-hooks>
- Upgrading to 0.9.0: <https://shikiform.pages.dev/en/practices/migration-faq#upgrading-from-08x-to-090>

## License

MIT
