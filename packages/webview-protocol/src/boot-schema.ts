import { z } from 'zod'
import { CONNECTION_PHASES } from '@dsh-vscode/domain'
import { id, MAX_HOST_ERROR_MESSAGE_CHARS } from './request-common.js'

/**
 * First-paint hints injected by the Extension Host into a Webview's HTML.
 *
 * The Webview treats this as untrusted input and validates it again before
 * seeding its initial state. The Host remains authoritative: the regular
 * `connection.snapshot` and `ui.surface.assigned` events still replace this
 * seed when they arrive. The payload deliberately carries only the
 * Host-assigned editor surface identity and a redacted connection summary.
 */
export const webviewBootConnectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('idle') }).strict(),
  z.object({ kind: z.literal('locating-runtime') }).strict(),
  z.object({ kind: z.literal('discovering'), phase: z.enum(CONNECTION_PHASES).optional() }).strict(),
  z.object({ kind: z.literal('connecting'), phase: z.enum(CONNECTION_PHASES).optional() }).strict(),
  z.object({ kind: z.literal('connected') }).strict(),
  z.object({ kind: z.literal('starting') }).strict(),
  z
    .object({
      kind: z.literal('failed'),
      message: z.string().min(1).max(MAX_HOST_ERROR_MESSAGE_CHARS),
      retryable: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('port-conflict'),
      port: z.number().int().min(1).max(65_535),
      message: z.string().min(1).max(MAX_HOST_ERROR_MESSAGE_CHARS),
      retryable: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('runtime-missing'),
      searchedLocations: z.array(z.string().max(2048)).max(512),
    })
    .strict(),
  z.object({ kind: z.literal('stopping') }).strict(),
])

export type WebviewBootConnection = z.infer<typeof webviewBootConnectionSchema>

export const webviewBootStateSchema = z
  .object({
    surface: z
      .object({
        kind: z.literal('editor'),
        sessionId: id,
        parentSessionId: id.optional(),
      })
      .strict(),
    connection: webviewBootConnectionSchema,
  })
  .strict()

export type WebviewBootState = z.infer<typeof webviewBootStateSchema>
