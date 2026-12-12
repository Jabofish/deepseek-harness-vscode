import { describe, expect, it } from 'vitest'

import { normalizeAlpha222GlobalEvent } from '../src/versions/alpha222/interaction-events.js'
import { alpha233SessionProfile } from '../src/versions/alpha233/session-wire.js'
import { Alpha234VersionAdapter } from '../src/versions/alpha234/adapter.js'
import { Alpha301VersionAdapter } from '../src/versions/alpha301/adapter.js'
import { normalizeAlpha301GlobalEvent } from '../src/versions/alpha301/interaction-events.js'
import { alpha301SessionProfile } from '../src/versions/alpha301/session-wire.js'
import { normalizeAlphaEvent, readAlphaWireSnapshot } from '../src/versions/alpha/session-wire.js'
import { readAlpha171SessionSnapshot } from '../src/versions/alpha171/session-wire.js'
import { mapEmit } from '../src/versions/alpha/transport-support.js'
import { setSessionConfiguration } from '../src/repositories/session/set-configuration.js'
import { callRpc } from '../src/versions/rc6/rpc.js'
import { rc6Mapper } from '../src/versions/rc6/mapper.js'
import { alpha234Catalog } from './fixtures/alpha234-contract.js'
import {
  alpha301BlockingApprovalRememberFrame,
  alpha301RewindSnapshot,
  alpha301SessionList,
} from './fixtures/alpha301-contract.js'
import { bodyText, endpoint, transportOptions, wrappedResponse } from './support/contract-harness.js'

describe('published DSH 0.3.0-alpha.1 contract', () => {
  it('lists rewind children as ordinary sessions while still excluding Sidechat forks', async () => {
    const options = transportOptions((_input, init) =>
      Promise.resolve(wrappedResponse(init, alpha301SessionList)),
    )
    const transport = new Alpha301VersionAdapter(options).createTransport(endpoint)
    try {
      await expect(callRpc(transport, 'session.list', {})).resolves.toMatchObject({
        items: [
          { sessionId: 'root-fixture', title: 'workspace' },
          { sessionId: 'rewind-fixture', parentSessionId: 'root-fixture', origin: 'rewind' },
          { sessionId: 'subagent-fixture', origin: 'subagent' },
        ],
      })
    } finally {
      await transport.close()
    }
  })

  it('admits rewind and side origins on $events api-session/added only on alpha301', () => {
    const rewindSummary = {
      sessionId: 'rewind-fixture',
      parentSessionId: 'root-fixture',
      origin: 'rewind',
      blank: false,
      cwd: '/fixture/workspace',
    }
    const sideSummary = {
      sessionId: 'side-fixture',
      parentSessionId: 'root-fixture',
      origin: 'side',
      blank: false,
      cwd: '/fixture/workspace',
    }
    const subagentSummary = {
      sessionId: 'subagent-fixture',
      parentSessionId: 'root-fixture',
      origin: 'subagent',
      blank: false,
    }

    expect(mapEmit('api-session/added', [rewindSummary], alpha301SessionProfile)).toEqual([
      {
        type: 'host/session-added',
        sessionId: 'rewind-fixture',
        parentSessionId: 'root-fixture',
        blank: false,
        cwd: '/fixture/workspace',
      },
    ])
    expect(mapEmit('api-session/added', [sideSummary], alpha301SessionProfile)).toEqual([])
    expect(mapEmit('api-session/added', [subagentSummary], alpha301SessionProfile)).toEqual([
      {
        type: 'host/session-added',
        sessionId: 'subagent-fixture',
        parentSessionId: 'root-fixture',
        origin: 'subagent',
        blank: false,
      },
    ])
    expect(() =>
      mapEmit('api-session/added', [{ ...rewindSummary, origin: 'other' }], alpha301SessionProfile),
    ).toThrow(/api-session\/added/)
    expect(() => mapEmit('api-session/added', [rewindSummary], alpha233SessionProfile)).toThrow(
      /api-session\/added/,
    )
    expect(() => mapEmit('api-session/added', [sideSummary], alpha233SessionProfile)).toThrow(
      /api-session\/added/,
    )
  })

  it('validates rewind headers, workspace-root/change host metadata, and latest-reminder messages only in alpha301', () => {
    expect(readAlphaWireSnapshot(alpha301RewindSnapshot, 'v4', alpha301SessionProfile)).toEqual(
      alpha301RewindSnapshot,
    )
    expect(readAlphaWireSnapshot(alpha301RewindSnapshot, 'v4', alpha233SessionProfile)).toBeUndefined()

    const invalidOrigin = {
      ...alpha301RewindSnapshot,
      header: { ...alpha301RewindSnapshot.header, origin: 'unknown' },
    }
    expect(readAlphaWireSnapshot(invalidOrigin, 'v4', alpha301SessionProfile)).toBeUndefined()

    const invalidHost = {
      ...alpha301RewindSnapshot,
      records: [
        {
          type: 'event',
          event: {
            type: 'workspace-root/change',
            seq: 0,
            time: 104,
            data: { cwd: '/fixture/workspace/subdir', host: { id: '', cwd: '/remote' } },
          },
        },
      ],
    }
    const degraded = readAlpha171SessionSnapshot(invalidHost, alpha301SessionProfile)
    expect(degraded?.records[0]?.event.type).toBe('vscode/unreadable-history-record')

    const legacyEnvironmentRecord = {
      ...alpha301RewindSnapshot,
      cursor: 0,
      records: [
        {
          type: 'event',
          event: {
            type: 'workspace-root/change',
            seq: 0,
            time: 104,
            data: { cwd: '/fixture/workspace/subdir', environment: { id: 'old-env', cwd: '/remote' } },
          },
        },
      ],
    }
    expect(
      readAlpha171SessionSnapshot(legacyEnvironmentRecord, alpha301SessionProfile)?.records[0]?.event.type,
    ).toBe('workspace-root/change')

    const extraWorkspaceRootKey = {
      ...alpha301RewindSnapshot,
      records: [
        {
          type: 'event',
          event: {
            type: 'workspace-root/change',
            seq: 0,
            time: 104,
            data: { cwd: '/fixture/workspace/subdir', unexpected: true },
          },
        },
      ],
    }
    expect(
      readAlpha171SessionSnapshot(extraWorkspaceRootKey, alpha301SessionProfile)?.records[0]?.event.type,
    ).toBe('vscode/unreadable-history-record')

    const moved = normalizeAlphaEvent(
      alpha301RewindSnapshot.records[0].event,
      'rewind-fixture',
      'v4',
      false,
      alpha301SessionProfile,
    )
    expect(moved).toMatchObject({
      type: 'session/projection',
      sessionId: 'rewind-fixture',
      data: { key: 'workingDirectory', value: '/fixture/workspace/subdir', seq: 0 },
    })
    expect(JSON.stringify(moved)).not.toContain('fixture-host')
    expect(JSON.stringify(moved)).not.toContain('/remote/fixture/workdir')

    const reminderEvent = rc6Mapper.event(
      'user/message',
      normalizeAlphaEvent(
        alpha301RewindSnapshot.records[1].event,
        'rewind-fixture',
        'v4',
        false,
        alpha301SessionProfile,
      )!,
    )
    expect(reminderEvent).toMatchObject({
      type: 'message.user',
      source: 'latest-reminder',
    })
  })

  it('normalizes blocking approvals with paired remember actions only on alpha301 and rejects deprecated always', () => {
    const normalized = normalizeAlpha301GlobalEvent(alpha301BlockingApprovalRememberFrame)
    expect(normalized).toMatchObject({
      type: 'question.requested',
      question: {
        id: 'cua-app-access',
        rpcId: 'approval-remember-1',
        sessionId: 'rewind-fixture',
        multiSelect: false,
        allowFreeText: false,
        choices: [
          { id: 'Allow for this session', label: 'Allow for this session' },
          { id: 'Deny', label: 'Deny' },
          { id: 'Always allow', label: 'Always allow' },
          { id: 'Always deny', label: 'Always deny' },
        ],
      },
    })
    expect(JSON.stringify(normalized)).not.toContain('private.invalid')
    expect(JSON.stringify(normalized)).not.toContain('FixtureApp')

    // Earlier adapters must reject the new remember wire shape.
    expect(() => normalizeAlpha222GlobalEvent(alpha301BlockingApprovalRememberFrame)).toThrow(
      /Invalid blocking approval question/,
    )

    // Two-option approval without remember remains valid.
    const twoOption = {
      ...alpha301BlockingApprovalRememberFrame,
      questions: [
        {
          id: 'cua-system-input',
          question: 'Allow system input?',
          detail: 'Control fixture input',
          options: [{ label: 'Allow once' }, { label: 'Reject' }],
          intent: { kind: 'approval', approve: 'Allow once', reject: 'Reject' },
        },
      ],
    }
    expect(normalizeAlpha301GlobalEvent(twoOption)).toMatchObject({
      type: 'question.requested',
      question: { allowFreeText: false, multiSelect: false },
    })

    // Deprecated `always` is rejected on alpha301.
    const legacyAlways = {
      ...alpha301BlockingApprovalRememberFrame,
      questions: [
        {
          id: 'cua-app-access',
          question: 'Allow?',
          detail: 'Detail',
          options: [{ label: 'Allow' }, { label: 'Deny' }, { label: 'Always' }],
          intent: { kind: 'approval', approve: 'Allow', reject: 'Deny', always: 'Always' },
        },
      ],
    }
    expect(() => normalizeAlpha301GlobalEvent(legacyAlways)).toThrow(/Invalid blocking approval question/)

    // Malformed remember pairs, duplicate labels, and wait claims are rejected.
    const badRemember = {
      ...alpha301BlockingApprovalRememberFrame,
      questions: [
        {
          ...alpha301BlockingApprovalRememberFrame.questions[0],
          intent: {
            kind: 'approval',
            approve: 'Allow for this session',
            reject: 'Deny',
            remember: { approve: 'Always allow' },
          },
        },
      ],
    }
    expect(() => normalizeAlpha301GlobalEvent(badRemember)).toThrow(/Invalid blocking approval question/)

    const duplicateLabel = {
      ...alpha301BlockingApprovalRememberFrame,
      questions: [
        {
          ...alpha301BlockingApprovalRememberFrame.questions[0],
          intent: {
            kind: 'approval',
            approve: 'Allow for this session',
            reject: 'Deny',
            remember: { approve: 'Allow for this session', reject: 'Always deny' },
          },
        },
      ],
    }
    expect(() => normalizeAlpha301GlobalEvent(duplicateLabel)).toThrow(/Invalid blocking approval question/)

    expect(() =>
      normalizeAlpha301GlobalEvent({ ...alpha301BlockingApprovalRememberFrame, wait: { callId: 'c1' } }),
    ).toThrow(/Invalid blocking approval question/)
  })

  it('inherits Alpha.4 Host Remote namespaces without mutating earlier adapters', async () => {
    const requests: unknown[] = []
    const transport = new Alpha301VersionAdapter(
      transportOptions((_input, init) => {
        const request = JSON.parse(bodyText(init)) as { method: string; payload: unknown }
        requests.push([request.method, request.payload])
        return Promise.resolve(
          wrappedResponse(init, request.method === 'models/catalog' ? alpha234Catalog : { opened: true }),
        )
      }),
    ).createTransport(endpoint)
    try {
      await expect(callRpc(transport, 'llm.models', {})).resolves.toEqual(alpha234Catalog)
      await expect(callRpc(transport, 'host.openPath', { path: '/fixture/file.txt' })).resolves.toEqual({
        opened: true,
      })
      expect(requests).toEqual([
        ['models/catalog', { args: {} }],
        ['desktopFiles/open', { args: { request: { path: '/fixture/file.txt' } } }],
      ])
    } finally {
      await transport.close()
    }
    expect(new Alpha234VersionAdapter(transportOptions(globalThis.fetch)).supportedVersion).toBe(
      '0.2.3-alpha.4',
    )
  })

  it('honors agentPresetSelectable in setSessionConfiguration and falls back to blank when absent', async () => {
    const transport = new Alpha301VersionAdapter(transportOptions(globalThis.fetch)).createTransport(endpoint)
    const baseConfiguration = {
      preset: '',
      toolMode: 'native' as const,
      permissionPreset: 'workspace-write',
      planMode: false,
      model: { providerId: 'deepseek', modelId: 'deepseek-chat' },
    }
    const baseSession = {
      id: 'imported-session',
      workspaceId: 'workspace',
      title: 'Imported',
      blank: false,
      status: 'idle' as const,
      createdAt: '2026-12-12T00:00:00.000Z',
      updatedAt: '2026-12-12T00:00:00.000Z',
      configuration: baseConfiguration,
    }
    try {
      const selected: Array<readonly [string, string]> = []
      const selectAgentPreset = (sessionId: string, presetId: string): Promise<void> => {
        selected.push([sessionId, presetId])
        return Promise.resolve()
      }

      // Non-blank idle session with agentPresetSelectable: true is allowed to select a preset.
      await setSessionConfiguration(
        {
          transport,
          commandAttachmentWire: 'none',
          readPermissionPresets: undefined,
          selectAgentPreset,
          executeSessionConfigurationCommand: undefined,
          get: () =>
            Promise.resolve({
              ...baseSession,
              blank: false,
              projection: { asOfSequence: 1, values: { agentPresetSelectable: true } },
            }),
        },
        'imported-session',
        { ...baseConfiguration, preset: 'chat' },
      )
      expect(selected).toEqual([['imported-session', 'chat']])

      // Explicit agentPresetSelectable: false blocks selection even on a blank session.
      await expect(
        setSessionConfiguration(
          {
            transport,
            commandAttachmentWire: 'none',
            readPermissionPresets: undefined,
            selectAgentPreset,
            executeSessionConfigurationCommand: undefined,
            get: () =>
              Promise.resolve({
                ...baseSession,
                blank: true,
                projection: { asOfSequence: 1, values: { agentPresetSelectable: false } },
              }),
          },
          'imported-session',
          { ...baseConfiguration, preset: 'chat' },
        ),
      ).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' })

      // Older runtime without agentPresetSelectable falls back to blank.
      await expect(
        setSessionConfiguration(
          {
            transport,
            commandAttachmentWire: 'none',
            readPermissionPresets: undefined,
            selectAgentPreset,
            executeSessionConfigurationCommand: undefined,
            get: () => Promise.resolve({ ...baseSession, blank: false }),
          },
          'imported-session',
          { ...baseConfiguration, preset: 'chat' },
        ),
      ).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' })

      // Running session still refuses preset changes even when agentPresetSelectable is true.
      await expect(
        setSessionConfiguration(
          {
            transport,
            commandAttachmentWire: 'none',
            readPermissionPresets: undefined,
            selectAgentPreset,
            executeSessionConfigurationCommand: undefined,
            get: () =>
              Promise.resolve({
                ...baseSession,
                status: 'running',
                projection: { asOfSequence: 1, values: { agentPresetSelectable: true } },
              }),
          },
          'imported-session',
          { ...baseConfiguration, preset: 'chat' },
        ),
      ).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' })

      expect(selected).toHaveLength(1)
    } finally {
      await transport.close()
    }
  })
})
