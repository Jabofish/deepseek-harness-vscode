/**
 * Sanitised upstream contract fixtures pinned to tag `dsh-v0.3.0-rc.2`,
 * commit `3c8592f5417a5cb74e52832ac656260f3a3b58ee`.
 * Consumed Gateway, Session V4, preset and blocking-approval contracts match
 * `0.3.0-rc.1`; Computer Use moves from optional bundles into `web-app` while
 * `@deepseek-ai/dsh-experimental-auto-review` returns to main extension bundles.
 */

export const rc302PresetList = {
  presets: [
    { id: 'standard', isDefault: true },
    { id: 'chat', isDefault: false },
    { id: 'ptc', isDefault: false },
    { id: 'minimal', isDefault: false },
    { id: 'cordis', isDefault: false },
  ],
} as const
