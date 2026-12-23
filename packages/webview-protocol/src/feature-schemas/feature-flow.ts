import { z } from 'zod'
import {
  AGENT_FLOW_EDGE_KINDS,
  AGENT_FLOW_MAX_AGENTS,
  AGENT_FLOW_MAX_EDGES,
  AGENT_FLOW_MAX_LABEL_LENGTH,
  AGENT_FLOW_MAX_NODES,
  AGENT_FLOW_NODE_KINDS,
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

export const agentFlowAgentSchema = z
  .object({
    id: flowId,
    parentId: flowId.optional(),
    name: flowLabel.optional(),
    label: flowLabel.optional(),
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

export type FlowReadPayload = z.infer<typeof flowReadPayloadSchema>
export type AgentFlowAgentDto = z.infer<typeof agentFlowAgentSchema>
export type AgentFlowNodeDto = z.infer<typeof agentFlowNodeSchema>
export type AgentFlowEdgeDto = z.infer<typeof agentFlowEdgeSchema>
export type AgentFlowProjectionDto = z.infer<typeof agentFlowProjectionSchema>
export type AgentFlowResponsePayload = z.infer<typeof agentFlowResponsePayloadSchema>
