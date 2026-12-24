import type { TimelineNode, WorkflowMemberTiming } from './nodes.js'
import { findNodeIndexFromEnd } from './node-lookup.js'

export type WorkflowTimelineNode = Extract<TimelineNode, { readonly kind: 'workflow' }>

function workflowPhaseKey(phase: string | null): string {
  return phase === null ? 'missing' : `value:${phase.length}:${phase}`
}

export function updateWorkflowNode(
  nodes: TimelineNode[],
  runId: string,
  update: (node: WorkflowTimelineNode) => WorkflowTimelineNode,
): void {
  const index = findNodeIndexFromEnd(nodes, (node) => node.kind === 'workflow' && node.workflow.id === runId)
  const node = index < 0 ? undefined : nodes[index]
  if (node?.kind !== 'workflow') return
  nodes[index] = update(node)
}

export function addWorkflowMember(
  workflow: WorkflowTimelineNode['workflow'],
  phase: string | null,
  member: WorkflowTimelineNode['workflow']['stages'][number]['members'][number],
): WorkflowTimelineNode['workflow'] {
  if (workflow.stages.some((stage) => stage.members.some((entry) => entry.seq === member.seq)))
    return workflow
  const id = workflowPhaseKey(phase)
  const index = workflow.stages.findIndex((stage) => stage.id === id)
  if (index < 0) return { ...workflow, stages: [...workflow.stages, { id, phase, members: [member] }] }
  const stages = [...workflow.stages]
  const stage = stages[index]
  if (stage !== undefined) stages[index] = { ...stage, members: [...stage.members, member] }
  return { ...workflow, stages }
}

export function settleWorkflowMember(
  workflow: WorkflowTimelineNode['workflow'],
  seq: number,
  outcome: 'completed' | 'failed' | 'cancelled',
): WorkflowTimelineNode['workflow'] {
  return {
    ...workflow,
    stages: workflow.stages.map((stage) => ({
      ...stage,
      members: stage.members.map((member) => (member.seq === seq ? { ...member, status: outcome } : member)),
    })),
  }
}

/** Record a member start time on its workflow node without synthesizing missing times. */
export function addWorkflowMemberNode(
  node: WorkflowTimelineNode,
  phase: string | null,
  member: WorkflowTimelineNode['workflow']['stages'][number]['members'][number],
  startedAt: number | undefined,
): WorkflowTimelineNode {
  const workflow = addWorkflowMember(node.workflow, phase, member)
  const memberTimings = withMemberTiming(node.memberTimings, member.seq, {
    ...(startedAt === undefined ? {} : { startedAt }),
  })
  return {
    ...node,
    workflow,
    ...(memberTimings === undefined ? {} : { memberTimings }),
  }
}

/** Settle one known workflow member and retain the mapped end time when supplied. */
export function settleWorkflowMemberNode(
  node: WorkflowTimelineNode,
  seq: number,
  outcome: 'completed' | 'failed' | 'cancelled',
  endedAt: number | undefined,
): WorkflowTimelineNode {
  const hasMember = node.workflow.stages.some((stage) => stage.members.some((member) => member.seq === seq))
  if (!hasMember) return node
  const workflow = settleWorkflowMember(node.workflow, seq, outcome)
  const memberTimings = withMemberTiming(node.memberTimings, seq, {
    ...(endedAt === undefined ? {} : { endedAt }),
  })
  return {
    ...node,
    workflow,
    ...(memberTimings === undefined ? {} : { memberTimings }),
  }
}

function withMemberTiming(
  timings: readonly WorkflowMemberTiming[] | undefined,
  seq: number,
  patch: { readonly startedAt?: number; readonly endedAt?: number },
): readonly WorkflowMemberTiming[] | undefined {
  if (patch.startedAt === undefined && patch.endedAt === undefined) return timings
  const existing = timings ?? []
  const index = existing.findIndex((timing) => timing.seq === seq)
  if (index < 0) return [...existing, { seq, ...patch }]
  const current = existing[index]
  if (current === undefined) return timings
  const startedAt = current.startedAt ?? patch.startedAt
  const endedAt = patch.endedAt ?? current.endedAt
  if (startedAt === current.startedAt && endedAt === current.endedAt) return timings
  const next = [...existing]
  next[index] = {
    seq,
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
  }
  return next
}
