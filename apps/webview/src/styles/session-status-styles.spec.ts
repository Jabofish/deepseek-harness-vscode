import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const sessionSwitcherCss = readFileSync(new URL('./layout/05-session-switcher.css', import.meta.url), 'utf8')
const focusedWorkbenchCss = readFileSync(new URL('./focused-workbench.css', import.meta.url), 'utf8')

describe('Session switcher status indicator CSS specificity', () => {
  it('matches or exceeds list status specificity for semantic status tones and icons', () => {
    for (const tone of ['blue', 'amber', 'green', 'red']) {
      expect(sessionSwitcherCss).toMatch(
        new RegExp(`\\.dsh-session-switcher__list\\s+\\.dsh-session-item__status--${tone}\\s*\\{`, 'u'),
      )
    }
    for (const status of ['running', 'awaiting-input', 'completed', 'failed']) {
      expect(sessionSwitcherCss).toMatch(
        new RegExp(`\\.dsh-session-switcher__list\\s+\\.dsh-session-item__icon--${status}\\s*\\{`, 'u'),
      )
    }
  })

  it('does not override semantic status colors on the active focused session row', () => {
    expect(focusedWorkbenchCss).not.toMatch(
      /\.dsh-session-item__button--active\s+:is\(\.dsh-session-item__icon,\s*\.dsh-session-item__status\)/u,
    )
    expect(focusedWorkbenchCss).toMatch(
      /\.dsh-session-item__button--active\s+:is\(\.dsh-session-item__icon--idle,\s*\.dsh-session-item__status--muted\)/u,
    )
  })
})
