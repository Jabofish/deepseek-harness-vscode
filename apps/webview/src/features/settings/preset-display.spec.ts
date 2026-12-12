import { describe, expect, it } from 'vitest'
import { builtInPresetId, presetDisplayDescription, presetDisplayName } from './preset-display.js'

const t = (key: string): string => key

describe('preset display fallbacks', () => {
  it('recognizes the shipped chat preset alongside existing built-in presets', () => {
    const chat = { id: 'chat', trust: 'system' as const, isDefault: false }
    expect(builtInPresetId(chat)).toBe('chat')
    expect(presetDisplayName(chat, t)).toBe('presets.builtin.chat.name')
    expect(presetDisplayDescription(chat, t)).toBe('presets.builtin.chat.description')
  })

  it('prefers runtime-supplied preset names and descriptions over built-in fallbacks', () => {
    const chat = {
      id: 'chat',
      trust: 'system' as const,
      isDefault: false,
      name: 'Runtime Chat',
      description: 'Runtime description',
    }
    expect(presetDisplayName(chat, t)).toBe('Runtime Chat')
    expect(presetDisplayDescription(chat, t)).toBe('Runtime description')
  })

  it('does not treat a user preset named chat as a built-in preset', () => {
    const userChat = { id: 'chat', trust: 'user' as const, isDefault: false }
    expect(builtInPresetId(userChat)).toBeUndefined()
    expect(presetDisplayName(userChat, t)).toBe('chat')
    expect(presetDisplayDescription(userChat, t)).toBe('presets.noDescription')
  })
})
