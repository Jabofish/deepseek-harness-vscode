/**
 * Sanitised upstream contract fixtures pinned to tag `dsh-v0.3.0-rc.2`,
 * commit `3c8592f5417a5cb74e52832ac656260f3a3b58ee`.
 * Also checked against dsh-v0.3.0-rc.3 (181d6850adc0aee018af2e4d66def7f42f23e3be)
 * dsh-v0.3.0-rc.4 (22a53e17f6b4c38096bfa655da76c46f2f9887b3)
 * and dsh-v0.3.0-rc.5 (42235f1263a2e7bd2e07617d27f498dcbb77a261).
 * packages/preset/agent-preset-registry/src/index.ts: remoteExportList / AgentPresetRoster.
 * packages/interaction/user-questions/src/types.ts: AskUserQuestionRequestEvent (rc.3+).
 * Consumed Gateway, Session V4, preset and blocking-approval contracts match
 * `0.3.0-rc.1`; Computer Use moves from optional bundles into `web-app` while
 * `@deepseek-ai/dsh-experimental-auto-review` returns to main extension bundles.
 */

export const rc302PassivePage = { cursor: 8, records: [], hasMore: false } as const
export const rc302PassiveProjection = {
  kind: 'sequenced',
  asOfSeq: 8,
  values: {
    modelSelection: {
      lastUsed: { provider: 'fixture', model: 'first' },
      next: { provider: 'fixture', model: 'second' },
    },
  },
} as const

export const rc302PresetList = {
  presets: [
    { id: 'standard', isDefault: true },
    { id: 'chat', isDefault: false },
    { id: 'ptc', isDefault: false },
    { id: 'minimal', isDefault: false },
    { id: 'cordis', isDefault: false },
  ],
} as const

export const blockingTimeout = { id: 'fixture-host-deadline' } as const
