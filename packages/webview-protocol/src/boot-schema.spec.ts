import { describe, expect, it } from 'vitest'
import { webviewBootStateSchema } from './boot-schema.js'

describe('Webview boot state', () => {
  it('accepts only the Host-assigned editor surface and safe connection summary', () => {
    const parsed = webviewBootStateSchema.parse({
      surface: { kind: 'editor', sessionId: 'child-1', parentSessionId: 'session-1' },
      connection: { kind: 'connecting', phase: 'verification' },
    })
    expect(parsed).toEqual({
      surface: { kind: 'editor', sessionId: 'child-1', parentSessionId: 'session-1' },
      connection: { kind: 'connecting', phase: 'verification' },
    })
  })

  it.each([
    { surface: { kind: 'sidebar' }, connection: { kind: 'connected' } },
    {
      surface: { kind: 'editor', sessionId: 's1' },
      connection: { kind: 'connected', endpoint: 'http://127.0.0.1:3080' },
    },
    {
      surface: { kind: 'editor', sessionId: 's1', pid: 42 },
      connection: { kind: 'connected' },
    },
    {
      surface: { kind: 'editor', sessionId: 's1' },
      connection: { kind: 'failed', message: 'DSH failed.' },
    },
    {
      surface: { kind: 'editor', sessionId: 's1' },
      connection: { kind: 'port-conflict', port: 0, message: 'Port in use.', retryable: true },
    },
  ])('rejects out-of-contract or oversized boot data: %o', (value) => {
    expect(webviewBootStateSchema.safeParse(value).success).toBe(false)
  })
})
