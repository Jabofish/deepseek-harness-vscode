import { webviewBootStateSchema, type WebviewBootState } from '@dsh-vscode/webview-protocol'

export const WEBVIEW_BOOT_ELEMENT_ID = 'dsh-boot'

/**
 * Parse the Host-injected first-paint hint. The HTML is part of the untrusted
 * Webview boundary, so an absent, malformed or out-of-contract block is ignored
 * and the ordinary `app.ready` handshake hydrates the surface instead.
 */
export function parseWebviewBootState(text: string | null | undefined): WebviewBootState | undefined {
  if (text === null || text === undefined || text.trim() === '') return undefined
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  const parsed = webviewBootStateSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

export function readWebviewBootState(
  documentLike:
    { getElementById(id: string): { textContent?: string | null } | null } | undefined = typeof document ===
  'undefined'
    ? undefined
    : document,
): WebviewBootState | undefined {
  if (documentLike === undefined) return undefined
  return parseWebviewBootState(documentLike.getElementById(WEBVIEW_BOOT_ELEMENT_ID)?.textContent)
}
