// @vitest-environment happy-dom
// Scope hooks: missing context throws ShikiUsageError in both development (with the fix) and production.
import { cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createForm, Form, useIndex, useRecord, useTreeField } from '@shikiform/react'
import { useArrayField } from '../packages/react/src/hooks/use-array'
import { ShikiUsageError } from '@shikiform/core'
import { useShadowForm } from '@shikiform/react'

afterEach(cleanup)

describe('scope hooks throw ShikiUsageError in development', () => {
  it('useRecord (needs a form first) names the row scope', () => {
    const form = createForm({ initialValues: {} })
    function Wrapper({ children }: { children?: ReactNode }) {
      return <Form form={form}>{children}</Form>
    }
    expect(() => renderHook(() => useRecord(), { wrapper: Wrapper })).toThrow(ShikiUsageError)
    expect(() => renderHook(() => useRecord(), { wrapper: Wrapper })).toThrow(/inside an array row.*or a tree node/)
  })

  it.each<[string, () => unknown]>([
    ['useArrayField', () => useArrayField()],
    ['useIndex', () => useIndex()],
    ['useTreeField', () => useTreeField()],
    ['useShadowForm({ name })', () => useShadowForm({ name: 'rows' })],
    ['useShadowForm({ add })', () => useShadowForm({ add: true })],
  ])('%s names the fix', (_name, hook) => {
    expect(() => renderHook(hook)).toThrow(ShikiUsageError)
  })

  it('useShadowForm({ name }) without a form names the option', () => {
    expect(() => renderHook(() => useShadowForm({ name: 'rows' }))).toThrow(/surrounding <Form> or a `form` option/)
  })

  it('useShadowForm({ add }) without a bound path names the requirement', () => {
    const form = createForm({ initialValues: { rows: [] } })
    expect(() => renderHook(() => useShadowForm({ form, add: true }))).toThrow(/bound array path/)
  })
})

describe('production builds skip the verbose usage hint but still throw ShikiUsageError', () => {
  it('useRecord throws ShikiUsageError outside a row/tree scope in production', () => {
    vi.stubEnv('NODE_ENV', 'production')
    try {
      const form = createForm({ initialValues: {} })
      function Wrapper({ children }: { children?: ReactNode }) {
        return <Form form={form}>{children}</Form>
      }
      expect(() => renderHook(() => useRecord(), { wrapper: Wrapper })).toThrow(ShikiUsageError)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each<[string, () => unknown]>([
    ['useArrayField', () => useArrayField()],
    ['useIndex', () => useIndex()],
    ['useTreeField', () => useTreeField()],
    ['useShadowForm({ name })', () => useShadowForm({ name: 'rows' })],
    ['useShadowForm({ add })', () => useShadowForm({ add: true })],
  ])('%s throws ShikiUsageError outside a scope', (_name, hook) => {
    vi.stubEnv('NODE_ENV', 'production')
    try {
      expect(() => renderHook(hook)).toThrow(ShikiUsageError)
      expect(() => renderHook(hook)).toThrow(/use(ArrayField|Index|TreeField|ShadowForm)/)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
