import { z } from 'zod'
import { requestBase } from './request-common.js'

export const connectionRequestSchemas = [
  z.object({ type: z.literal('ui.response.ack'), ...requestBase }).strict(),
  z
    .object({
      type: z.literal('ui.events.ack'),
      ...requestBase,
      payload: z.object({ sequence: z.number().int().nonnegative().safe() }).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('app.ready'),
      ...requestBase,
      payload: z
        .object({ snapshotOnly: z.literal(true) })
        .strict()
        .optional(),
    })
    .strict(),
  z.object({ type: z.literal('connection.retry'), ...requestBase }).strict(),
  // The Host owns the configured origin and opens a native input for it, so
  // this request deliberately carries no endpoint value.
  z.object({ type: z.literal('connection.editEndpoint'), ...requestBase }).strict(),
  z
    .object({
      type: z.literal('connection.configure'),
      ...requestBase,
      payload: z
        .object({
          mode: z.enum(['auto', 'custom']),
          endpoint: z.string().max(512).optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('runtime.action'),
      ...requestBase,
      payload: z
        .object({ action: z.enum(['install', 'select', 'copy-command', 'open-docs', 'show-output']) })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('runtime.update.check'),
      ...requestBase,
      payload: z.object({ force: z.boolean().optional() }).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('runtime.update.install'),
      ...requestBase,
      payload: z.object({ version: z.string().min(1).max(128) }).strict(),
    })
    .strict(),
] as const
