/**
 * Sanitised upstream contract fixtures pinned to tag `dsh-v0.3.0-rc.1`,
 * commit `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`.
 * Core Gateway, Session V4, preset and blocking-approval contracts match
 * `0.3.0-alpha.1`; `@deepseek-ai/dsh-client-ui-rewind` is removed upstream
 * while Session V4 retains `origin: 'rewind'` and `agent-preset-registry`
 * continues to ship the built-in `chat` preset.
 */

export const rc301PresetList = {
  presets: [
    { id: 'standard', isDefault: true },
    { id: 'chat', isDefault: false },
    { id: 'ptc', isDefault: false },
    { id: 'minimal', isDefault: false },
    { id: 'cordis', isDefault: false },
  ],
} as const

export const rc301PluginInventory = {
  official: [
    {
      id: '@deepseek-ai/dsh-cua-bundle',
      enabled: false,
      removable: false,
    },
    {
      id: '@deepseek-ai/dsh-experimental-auto-review',
      enabled: false,
      removable: false,
    },
  ],
} as const
