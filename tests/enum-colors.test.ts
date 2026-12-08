import { describe, expect, it } from 'vitest'
import { ENUM_COLORS, enumItems } from '@shikiform/react'

describe('ENUM_COLORS', () => {
  it('maps neutral semantic names and standard hue names', () => {
    expect(ENUM_COLORS.success).toBe('green')
    expect(ENUM_COLORS.info).toBe('blue')
    expect(ENUM_COLORS.warning).toBe('yellow')
    expect(ENUM_COLORS.danger).toBe('red')
    expect(ENUM_COLORS.neutral).toBe('gray')
    for (const name of ['blue', 'green', 'yellow', 'orange', 'red', 'purple', 'cyan', 'teal', 'pink', 'indigo', 'gray'] as const) {
      expect(ENUM_COLORS[name]).toBe(name)
    }
    // AntD-specific names are no longer built-in keys
    for (const legacy of ['processing', 'error', 'default', 'volcano', 'magenta', 'gold', 'lime']) {
      expect(legacy in ENUM_COLORS).toBe(false)
    }
  })

  it('enumItems resolves a named color through ENUM_COLORS; other names pass through', () => {
    expect(enumItems('o', [{ label: '哦', value: 'o', color: 'success' }])[0]!.color).toBe('green')
    expect(enumItems('i', [{ label: '跑', value: 'i', color: 'info' }])[0]!.color).toBe('blue')
    expect(enumItems('d', [{ label: '错', value: 'd', color: 'danger' }])[0]!.color).toBe('red')
    expect(enumItems('n', [{ label: '默', value: 'n', color: 'neutral' }])[0]!.color).toBe('gray')
    expect(enumItems('x', [{ label: '外', value: 'x', color: 'weird-name' }])[0]!.color).toBe('weird-name')
  })
})
