import { z } from 'zod'
import {
  AGENT_FLOW_EDGE_KINDS,
  AGENT_FLOW_MAX_AGENTS,
  AGENT_FLOW_MAX_EDGES,
  AGENT_FLOW_MAX_LABEL_LENGTH,
  AGENT_FLOW_MAX_NODES,
  AGENT_FLOW_NODE_KINDS,
  AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH,
  AGENT_FLOW_PAYLOAD_MAX_REASONING_LENGTH,
  AGENT_FLOW_PAYLOAD_MAX_TOOL_ERROR_LENGTH,
  AGENT_FLOW_PAYLOAD_MAX_TOOL_INPUT_LENGTH,
  AGENT_FLOW_PAYLOAD_MAX_TOOL_OUTPUT_LENGTH,
  AGENT_FLOW_ROLES,
  AGENT_FLOW_STATUSES,
} from '@dsh-vscode/timeline'
import { id, timestamp } from './feature-shared.js'

const flowId = z.string().min(1).max(512)
const flowLabel = z.string().min(1).max(AGENT_FLOW_MAX_LABEL_LENGTH)
const sourceId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_.:@-]+$/u, 'Source identity must be a safe bounded identifier.')

const flowTokenUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    outputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    totalTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    cacheReadTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    cacheWriteTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    reasoningTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict()

export const flowReadPayloadSchema = z.object({ sessionId: id }).strict()

export const flowPayloadRequestPayloadSchema = z.object({ sessionId: id, sourceId }).strict()

export const agentFlowAgentSchema = z
  .object({
    id: flowId,
    parentId: flowId.optional(),
    name: flowLabel.optional(),
    label: flowLabel.optional(),
    preset: flowLabel.optional(),
    status: z.enum(AGENT_FLOW_STATUSES).optional(),
    depth: z.number().int().nonnegative().max(AGENT_FLOW_MAX_AGENTS).optional(),
    sourceId: sourceId.optional(),
  })
  .strict()

export const agentFlowNodeSchema = z
  .object({
    id: flowId,
    agentId: flowId,
    kind: z.enum(AGENT_FLOW_NODE_KINDS),
    role: z.enum(AGENT_FLOW_ROLES),
    status: z.enum(AGENT_FLOW_STATUSES),
    label: flowLabel.optional(),
    shortId: flowLabel.optional(),
    sourceId: sourceId.optional(),
    turn: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    step: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    modelLabel: flowLabel.optional(),
    stepModel: flowLabel.optional(),
    usage: flowTokenUsageSchema.optional(),
    startedAt: timestamp.optional(),
    endedAt: timestamp.optional(),
    firstTokenAt: timestamp.optional(),
    updatedAt: timestamp.optional(),
  })
  .strict()

export const agentFlowEdgeSchema = z
  .object({
    id: flowId,
    from: flowId,
    to: flowId,
    kind: z.enum(AGENT_FLOW_EDGE_KINDS),
  })
  .strict()

export const agentFlowProjectionSchema = z
  .object({
    nodes: z.array(agentFlowNodeSchema).max(AGENT_FLOW_MAX_NODES),
    edges: z.array(agentFlowEdgeSchema).max(AGENT_FLOW_MAX_EDGES),
    agents: z.array(agentFlowAgentSchema).max(AGENT_FLOW_MAX_AGENTS),
    truncated: z.boolean(),
  })
  .strict()

export const agentFlowResponsePayloadSchema = z
  .object({
    kind: z.literal('agent.flow'),
    projection: agentFlowProjectionSchema,
  })
  .strict()

export const agentFlowMessagePayloadSchema = z
  .object({
    kind: z.literal('message'),
    role: z.enum(['user', 'assistant']),
    markdown: z.string().max(AGENT_FLOW_PAYLOAD_MAX_MARKDOWN_LENGTH),
    reasoning: z.string().max(AGENT_FLOW_PAYLOAD_MAX_REASONING_LENGTH).optional(),
    truncated: z.boolean(),
  })
  .strict()

export const agentFlowToolPayloadSchema = z
  .object({
    kind: z.literal('tool'),
    input: z.string().max(AGENT_FLOW_PAYLOAD_MAX_TOOL_INPUT_LENGTH).optional(),
    output: z.string().max(AGENT_FLOW_PAYLOAD_MAX_TOOL_OUTPUT_LENGTH).optional(),
    error: z.string().max(AGENT_FLOW_PAYLOAD_MAX_TOOL_ERROR_LENGTH).optional(),
    truncated: z.boolean(),
  })
  .strict()

export const agentFlowPayloadSchema = z.discriminatedUnion('kind', [
  agentFlowMessagePayloadSchema,
  agentFlowToolPayloadSchema,
])

export const agentFlowPayloadResponsePayloadSchema = z
  .object({
    kind: z.literal('flow.payload'),
    payload: agentFlowPayloadSchema.optional(),
  })
  .strict()

export type FlowReadPayload = z.infer<typeof flowReadPayloadSchema>
export type FlowPayloadRequestPayload = z.infer<typeof flowPayloadRequestPayloadSchema>
export type AgentFlowAgentDto = z.infer<typeof agentFlowAgentSchema>
export type AgentFlowNodeDto = z.infer<typeof agentFlowNodeSchema>
export type AgentFlowEdgeDto = z.infer<typeof agentFlowEdgeSchema>
export type AgentFlowProjectionDto = z.infer<typeof agentFlowProjectionSchema>
export type AgentFlowResponsePayload = z.infer<typeof agentFlowResponsePayloadSchema>
export type AgentFlowMessagePayloadDto = z.infer<typeof agentFlowMessagePayloadSchema>
export type AgentFlowToolPayloadDto = z.infer<typeof agentFlowToolPayloadSchema>
export type AgentFlowPayloadDto = z.infer<typeof agentFlowPayloadSchema>
export type AgentFlowPayloadResponsePayload = z.infer<typeof agentFlowPayloadResponsePayloadSchema>
