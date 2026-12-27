import type { ReactElement } from 'react'
import type { ToolCallView } from '@dsh-vscode/domain'
import { useI18n, type Translate } from '../../i18n.js'
import { formatSubagentDuration } from '../subagents/subagent-display.js'

const dateFormats = {
  en: new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' }),
  zh: new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' }),
}

function callTime(value: string | undefined): number | undefined {
  // Date.parse also accepts bare numbers, dates without a time, and local
  // times that would silently adopt the reader's time zone.
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u.test(value)
  )
    return undefined
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || ms < 0) return undefined
  // Some engines roll impossible dates such as February 30 into March.
  const day = value.slice(0, 10)
  return new Date(day).toISOString().startsWith(day) ? ms : undefined
}

function durationLabel(ms: number, t: Translate): string {
  if (ms < 1_000) return t('duration.milliseconds', { ms })
  if (ms < 60_000) return t('duration.seconds', { seconds: ms / 1_000 })
  return formatSubagentDuration(ms, t)
}

/** One timestamp per real call, independent of its renderer and disclosure state. */
export function ToolCallTiming({ tool }: { readonly tool: ToolCallView }): ReactElement | null {
  const { locale, t } = useI18n()
  if (tool.preparation !== undefined || tool.status === 'queued') return null
  const start = callTime(tool.startedAt)
  if (start === undefined) return null
  const end = tool.status === 'running' ? undefined : callTime(tool.completedAt)
  const started = t('timeline.toolStarted', { time: dateFormats[locale].format(start) })
  return (
    <span className="dsh-timeline__tool-timing">
      <time dateTime={tool.startedAt} title={started} aria-label={started}>
        {new Date(start).toTimeString().slice(0, 8)}
      </time>
      {end !== undefined && end >= start ? (
        <span>{t('timeline.ranFor', { duration: durationLabel(end - start, t) })}</span>
      ) : null}
    </span>
  )
}
