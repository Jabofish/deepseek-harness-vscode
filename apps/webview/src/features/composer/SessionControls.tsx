import {
  type AgentConfiguration,
  type AgentPresetDescriptor,
  type ContextBreakdown,
  type DynamicCommand,
  type ModelCatalogFailure,
  type ModelDescriptor,
  type ModelSelection,
  PROMPT_MODES,
  type PromptMode,
  isPromptMode,
} from '@dsh-vscode/domain'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { SelectMenu, type SelectMenuOption } from '../../components/common/SelectMenu.js'
import { useDismissibleLayer } from '../../components/common/useDismissibleLayer.js'
import { Icon, type IconName } from '../../ui/Icon.js'
import { ModelPicker } from '../models/ModelPicker.js'
import { useI18n, type Translate } from '../../i18n.js'
import { ContextMeter } from './ContextMeter.js'
import { useViewportMenuPosition } from '../../components/common/useViewportMenuPosition.js'

export interface SessionControlsProps {
  readonly configuration: AgentConfiguration
  readonly models: readonly ModelDescriptor[]
  /** Providers the session directory could not enumerate, with the host's reason. */
  readonly modelFailures?: readonly ModelCatalogFailure[]
  /** True while the session model directory is being read. */
  readonly modelLoading?: boolean
  /** The host's reason the session model directory could not be read. */
  readonly modelError?: string
  /** Re-read the session model directory; omitted means this surface cannot retry. */
  readonly onModelRetry?: () => void
  /**
   * The route the host says the session's next request will take. The session's
   * configuration names a model only once someone chose one, so this is what an
   * unstated configuration actually runs — the seat states it instead of a
   * generic "default", and the configuration keeps naming only what the session
   * itself chose.
   */
  readonly modelCurrent?: ModelSelection
  readonly presets: readonly AgentPresetDescriptor[]
  /** False when the upstream preset registry hides new-session mode choice. */
  readonly presetSelectionEnabled?: boolean
  readonly permissionPresets: readonly string[]
  /** Before session creation, choices update the draft instead of sending a command. */
  readonly configurationDraft?: boolean
  readonly defaultPermissionPreset?: string
  /** Optional command directory; omitted means capability discovery is unavailable. */
  readonly commands?: readonly DynamicCommand[]
  readonly estimatedContextTokens?: number
  readonly contextWindowTokens?: number
  readonly contextBreakdown?: ContextBreakdown
  /** Local semantic workflow profile; Plan is enabled only by an advertised DSH command. */
  readonly promptMode?: PromptMode
  readonly disabled: boolean
  readonly presetMutable: boolean
  readonly modelPickerOpenRequest?: number
  /** Keep the primary model selector in the toolbar and move secondary
   * session switches into the composer's extras surface. */
  readonly surface?: 'all' | 'primary' | 'secondary' | 'model' | 'permission'
  readonly onChange: (configuration: AgentConfiguration) => void | Promise<void>
  readonly onCommand: (command: string) => void
  readonly onPromptModeChange?: (mode: PromptMode) => void
}

export const SessionControls = memo(function SessionControls(props: SessionControlsProps): ReactElement {
  const { t } = useI18n()
  const { configuration, onChange, onCommand, onPromptModeChange } = props
  const showPrimary = props.surface !== 'secondary'
  const showSecondary =
    props.surface === undefined || props.surface === 'all' || props.surface === 'secondary'
  const showModel = showPrimary && props.surface !== 'permission'
  const showPermission = showPrimary && props.surface !== 'model'
  const selectorsRef = useRef<HTMLDivElement>(null)
  const riskContext = JSON.stringify([
    props.configuration.permissionPreset,
    props.configuration.permissionPresetKnown,
    props.configurationDraft,
    props.disabled,
    props.permissionPresets,
  ])
  const [riskState, setRiskState] = useState<{
    readonly context: string
    readonly pending?: string
    readonly acknowledged: boolean
  }>({ context: riskContext, acknowledged: false })
  const activeRiskState =
    riskState.context === riskContext ? riskState : { context: riskContext, acknowledged: false as const }
  const riskPending = activeRiskState.pending
  const riskAcknowledged = activeRiskState.acknowledged
  useEffect(() => {
    // A catalog invalidation withdraws any uncommitted high-risk choice. If
    // the same preset is later registered again, a previous acknowledgement
    // must not become active for the new catalog lifetime.
    setRiskState({ context: riskContext, acknowledged: false })
  }, [riskContext])
  const riskRef = useRef<HTMLDivElement>(null)
  const availablePresets = useMemo(
    () => props.presets.filter((preset) => preset.broken === undefined),
    [props.presets],
  )
  const selectedPreset = useMemo(
    () => availablePresets.find((preset) => preset.id === props.configuration.preset),
    [availablePresets, props.configuration.preset],
  )
  const modeOptions = useMemo<SelectMenuOption[]>(
    () => [
      ...(selectedPreset === undefined
        ? [
            {
              value: props.configuration.preset,
              label: formatPresetLabel(props.configuration.preset, undefined, t),
              disabled: true,
            },
          ]
        : []),
      ...availablePresets.map((preset) => ({
        value: preset.id,
        label: formatPresetLabel(preset.id, preset.name, t),
      })),
    ],
    [availablePresets, props.configuration.preset, selectedPreset, t],
  )
  const modeLabel = useMemo(
    () =>
      selectedPreset === undefined
        ? formatPresetLabel(props.configuration.preset, undefined, t)
        : formatPresetLabel(selectedPreset.id, selectedPreset.name, t),
    [props.configuration.preset, selectedPreset, t],
  )
  // Permission ids belong to the connected DSH composition. Preserve the
  // exact id returned by the host so the command registry receives the same
  // value that the permission plugin exposes (for example `full-access` or
  // `danger-full-access`).
  const permissionPreset = props.configuration.permissionPreset
  const permissionKnown = props.configuration.permissionPresetKnown !== false
  const inheritsPermission = props.configurationDraft === true && !permissionKnown
  const displayedPermission = inheritsPermission
    ? props.defaultPermissionPreset
    : permissionKnown
      ? permissionPreset
      : undefined
  const availablePermissionPresets = useMemo(
    () =>
      props.configuration.permissionPresetKnown === false
        ? props.permissionPresets
        : permissionOptions(permissionPreset, props.permissionPresets),
    [permissionPreset, props.permissionPresets, props.configuration.permissionPresetKnown],
  )
  const permissionCommandAvailable =
    props.configurationDraft === true || hasCommand(props.commands, 'permission')
  const planCommandAvailable = useMemo(() => hasCommand(props.commands, 'plan'), [props.commands])
  const promptModeOptions = useMemo<SelectMenuOption[]>(
    () =>
      PROMPT_MODES.map((mode) => ({
        value: mode,
        label: t(`controls.workflowMode.${mode}`),
        ...(mode === 'plan' && !planCommandAvailable ? { disabled: true } : {}),
      })),
    [planCommandAvailable, t],
  )
  const promptModeLabel = useMemo(
    () =>
      props.promptMode === undefined
        ? t('controls.workflowMode.ask')
        : t(`controls.workflowMode.${props.promptMode}`),
    [props.promptMode, t],
  )
  const permissionMenuOptions = useMemo<SelectMenuOption[]>(
    () =>
      availablePermissionPresets.map((preset) => ({
        value: preset,
        label: formatPermissionLabel(preset, t),
        ...(preset === permissionPreset && !props.permissionPresets.includes(preset)
          ? { disabled: true }
          : {}),
      })),
    [availablePermissionPresets, permissionPreset, props.permissionPresets, t],
  )
  const handlePresetChange = useCallback(
    (preset: string): void => {
      void Promise.resolve(onChange({ ...configuration, preset })).catch(() => undefined)
    },
    [configuration, onChange],
  )
  const handlePromptModeChange = useCallback(
    (mode: string): void => {
      if (isPromptMode(mode)) onPromptModeChange?.(mode)
    },
    [onPromptModeChange],
  )
  const handleModelChange = useCallback(
    (model: ModelSelection): void | Promise<void> => onChange({ ...configuration, model }),
    [configuration, onChange],
  )
  const applyPermissionPreset = useCallback(
    (preset: string): void => {
      if (props.configurationDraft === true)
        void Promise.resolve(
          onChange({ ...configuration, permissionPreset: preset, permissionPresetKnown: true }),
        ).catch(() => undefined)
      else onCommand(`/permission ${preset}`)
    },
    [props.configurationDraft, onChange, configuration, onCommand],
  )
  const handlePermissionChange = useCallback(
    (preset: string): void => {
      if (isFullAccessPreset(preset) || preset === 'auto') {
        setRiskState({ context: riskContext, pending: preset, acknowledged: false })
        return
      }
      applyPermissionPreset(preset)
    },
    [applyPermissionPreset, riskContext],
  )
  const handlePlanToggle = useCallback((): void => {
    if (props.configurationDraft === true)
      void Promise.resolve(
        onChange({ ...configuration, planMode: !configuration.planMode, planModeKnown: true }),
      ).catch(() => undefined)
    else onCommand(configuration.planMode ? '/plan off' : '/plan')
  }, [props.configurationDraft, configuration, onChange, onCommand])
  const contextWindowTokens = positiveTokenCount(props.contextWindowTokens)
  /**
   * What the seat states as the current model. The configuration is the
   * session's own choice and stays empty until someone makes one; the
   * directory's route is the host's answer for that same emptiness, so it
   * stands in — a seat that showed a generic "default" would hide the route the
   * host named, and one that wrote the default *into* the configuration would
   * persist a choice the session never made.
   */
  const model =
    props.configuration.model.modelId.trim() === '' && props.modelCurrent !== undefined
      ? props.modelCurrent
      : props.configuration.model
  const contextLabel = useMemo(
    () =>
      props.estimatedContextTokens === undefined || contextWindowTokens === undefined
        ? undefined
        : formatContextLabel(props.estimatedContextTokens, contextWindowTokens),
    [contextWindowTokens, props.estimatedContextTokens],
  )

  const riskPosition = useViewportMenuPosition({
    open: riskPending !== undefined,
    anchorRef: selectorsRef,
    menuRef: riskRef,
    placement: 'above',
    align: 'end',
  })
  const cancelRisk = useCallback(
    (): void => setRiskState({ context: riskContext, acknowledged: false }),
    [riskContext],
  )
  /**
   * The prompt floats over the composer, so backing out of it has to cost the
   * same as pressing Cancel: dropping the pending change is the safe outcome
   * and the acknowledgement never leaves this view.
   */
  useDismissibleLayer({
    open: riskPending !== undefined,
    refs: [riskRef],
    onDismiss: cancelRisk,
  })

  const riskPopover =
    riskPending === undefined ? null : (
      <div
        ref={riskRef}
        className="dsh-session-controls__risk"
        style={riskPosition}
        role="alertdialog"
        aria-label={t(riskPending === 'auto' ? 'controls.autoQuestion' : 'controls.fullAccessQuestion')}
      >
        <p>{t(riskPending === 'auto' ? 'controls.autoDetail' : 'controls.fullAccessDetail')}</p>
        <label>
          <input
            type="checkbox"
            checked={riskAcknowledged}
            disabled={props.disabled}
            onChange={(event) => {
              const acknowledged = event.currentTarget.checked
              setRiskState((current) => ({
                ...current,
                acknowledged,
              }))
            }}
          />
          {t(riskPending === 'auto' ? 'controls.autoAck' : 'controls.fullAccessAck')}
        </label>
        <div className="dsh-session-controls__risk-actions">
          <button
            className="dsh-button dsh-button--danger dsh-button--compact"
            type="button"
            disabled={props.disabled || !riskAcknowledged}
            onClick={() => {
              if (!riskAcknowledged) return
              const preset = riskPending
              cancelRisk()
              applyPermissionPreset(preset)
            }}
          >
            {t(riskPending === 'auto' ? 'controls.autoEnable' : 'controls.fullAccessEnable')}
          </button>
          <button
            className="dsh-button dsh-button--secondary dsh-button--compact"
            type="button"
            disabled={props.disabled}
            onClick={cancelRisk}
          >
            {t('controls.cancel')}
          </button>
        </div>
      </div>
    )

  // DSH refuses `agentPresets/select` once a session has started, so the mode is
  // only the user's to choose on a fresh seat. Show it on the toolbar exactly when
  // choosing it is still possible; a locked one stays in the extras surface.
  const modeMenu = (
    <SelectMenu
      className="dsh-session-controls__mode"
      icon={modeIcon(props.configuration.preset, modeLabel)}
      displayLabel
      label={modeLabel}
      ariaLabel={t('controls.mode')}
      title={props.presetMutable ? t('controls.modeSelect') : t('controls.modeLocked')}
      value={props.configuration.preset}
      options={modeOptions}
      disabled={
        props.presetSelectionEnabled === false ||
        props.disabled ||
        !props.presetMutable ||
        availablePresets.length < 2
      }
      onChange={handlePresetChange}
    />
  )

  return (
    <div
      className={`dsh-session-controls dsh-session-controls--${props.surface ?? 'all'}`}
      aria-label={t('controls.aria')}
    >
      <div ref={selectorsRef} className="dsh-session-controls__selectors">
        {showSecondary && !props.presetMutable ? modeMenu : null}
        {showModel && props.presetMutable ? modeMenu : null}
        {showSecondary && props.promptMode !== undefined && props.onPromptModeChange !== undefined ? (
          <SelectMenu
            className="dsh-session-controls__workflow-mode"
            icon="sparkles"
            displayLabel
            label={promptModeLabel}
            ariaLabel={t('controls.workflowMode')}
            title={
              props.promptMode === 'plan' && !planCommandAvailable
                ? t('controls.workflowModeUnavailable')
                : t('controls.workflowModeHint')
            }
            value={props.promptMode}
            options={promptModeOptions}
            disabled={props.disabled}
            onChange={handlePromptModeChange}
          />
        ) : null}
        {showModel ? (
          <ModelPicker
            models={props.models}
            value={model}
            {...(props.modelFailures === undefined ? {} : { failures: props.modelFailures })}
            {...(props.modelLoading === undefined ? {} : { loading: props.modelLoading })}
            {...(props.modelError === undefined ? {} : { error: props.modelError })}
            {...(props.onModelRetry === undefined ? {} : { onRetry: props.onModelRetry })}
            {...(props.modelPickerOpenRequest === undefined
              ? {}
              : { openRequest: props.modelPickerOpenRequest })}
            displayLabel
            showIcon={props.surface !== 'model'}
            disabled={props.disabled}
            onChange={handleModelChange}
          />
        ) : null}
        {showPermission ? (
          <SelectMenu
            className={`dsh-session-controls__access-picker${
              displayedPermission !== undefined && isFullAccessPreset(displayedPermission)
                ? ' dsh-session-controls__access-picker--full-access'
                : ''
            }`}
            icon={permissionIcon(displayedPermission ?? '')}
            displayLabel
            label={
              displayedPermission !== undefined
                ? formatPermissionLabel(displayedPermission, t)
                : t(inheritsPermission ? 'controls.defaultPermission' : 'controls.unknown')
            }
            ariaLabel={t('controls.access')}
            title={
              inheritsPermission
                ? t('controls.defaultPermissionHint')
                : permissionCommandAvailable
                  ? t('controls.accessChange')
                  : t('controls.accessUnavailable')
            }
            value={props.configuration.permissionPresetKnown === false ? '' : permissionPreset}
            options={permissionMenuOptions}
            disabled={
              props.disabled ||
              availablePermissionPresets.length <
                (props.configuration.permissionPresetKnown === false ? 1 : 2) ||
              !permissionCommandAvailable
            }
            onChange={handlePermissionChange}
          />
        ) : null}
        {showSecondary ? (
          <>
            <button
              className="dsh-session-controls__access dsh-session-controls__plan"
              type="button"
              aria-label={
                props.configuration.planModeKnown === false
                  ? t('controls.planUnknown')
                  : props.configuration.planMode
                    ? t('controls.planOff')
                    : t('controls.planOn')
              }
              aria-pressed={
                props.configuration.planModeKnown === false ? undefined : props.configuration.planMode
              }
              title={
                planCommandAvailable
                  ? props.configuration.planMode
                    ? t('controls.planOff')
                    : t('controls.planOn')
                  : t('controls.planUnavailable')
              }
              disabled={props.disabled || !planCommandAvailable}
              onClick={handlePlanToggle}
            >
              <Icon name="plan" />
              <span className="dsh-session-controls__plan-label">
                {props.configuration.planModeKnown === false
                  ? t('controls.planUnknown')
                  : props.configuration.planMode
                    ? t('controls.planOff')
                    : t('controls.planOn')}
              </span>
            </button>
          </>
        ) : null}
      </div>
      {showModel && contextLabel !== undefined ? (
        <dl className="dsh-session-controls__metrics">
          <div>
            <dt className="dsh-sr-only">{t('controls.context')}</dt>
            <dd className="dsh-session-controls__context-cell">
              <ContextMeter
                tokens={props.estimatedContextTokens!}
                {...(contextWindowTokens === undefined ? {} : { maximum: contextWindowTokens })}
                {...(props.contextBreakdown === undefined ? {} : { breakdown: props.contextBreakdown })}
              />
            </dd>
          </div>
        </dl>
      ) : null}
      {riskPopover}
    </div>
  )
})

export function formatPresetLabel(id: string, name: string | undefined, t: Translate = (key) => key): string {
  const translationKey = presetTranslationKey(id, name)
  if (translationKey !== undefined) return t(translationKey)
  const label = name?.trim() || id.trim()
  if (label === '') return t('controls.defaultMode')
  return label
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

export function modeIcon(id: string, label: string): IconName {
  const value = `${id} ${label}`.toLocaleLowerCase()
  if (/(^|\W)(plan|planning|计划)(\W|$)/u.test(value)) return 'plan'
  if (/(^|\W)(ptc|code|coding|developer|development|编程|开发)(\W|$)/u.test(value)) return 'terminal'
  if (/(^|\W)(research|reasoning|analysis|deep|研究|推理|分析)(\W|$)/u.test(value)) return 'search'
  if (/(^|\W)(agent|subagent|delegate|代理|子代理)(\W|$)/u.test(value)) return 'users'
  if (/(^|\W)(minimal|light|fast|极简|轻量|快速)(\W|$)/u.test(value)) return 'sparkles'
  return 'session'
}

function presetTranslationKey(id: string, name: string | undefined): string | undefined {
  const values = [id, name ?? ''].map((value) => value.trim().toLocaleLowerCase())
  const exact = new Map<string, string>([
    ['standard', 'presets.builtin.standard.name'],
    ['default', 'controls.mode.standard'],
    ['cordis', 'presets.builtin.cordis.name'],
    ['plan', 'controls.mode.plan'],
    ['planning', 'controls.mode.plan'],
    ['ptc', 'presets.builtin.ptc.name'],
    ['code', 'controls.mode.code'],
    ['coding', 'controls.mode.code'],
    ['developer', 'controls.mode.code'],
    ['development', 'controls.mode.code'],
    ['research', 'controls.mode.research'],
    ['deep-research', 'controls.mode.research'],
    ['reasoning', 'controls.mode.research'],
    ['analysis', 'controls.mode.research'],
    ['chat', 'presets.builtin.chat.name'],
    ['general', 'controls.mode.chat'],
    ['agent', 'controls.mode.agent'],
    ['subagent', 'controls.mode.subagent'],
    ['delegate', 'controls.mode.subagent'],
    ['fast', 'controls.mode.fast'],
    ['minimal', 'presets.builtin.minimal.name'],
    ['light', 'controls.mode.fast'],
  ])
  for (const value of values) {
    const key = exact.get(value)
    if (key !== undefined) return key
  }
  return undefined
}

export function isSessionPresetMutable(input: {
  readonly activeSubagent: unknown
  readonly blank: boolean
  readonly status: string
  readonly projection?: Readonly<Record<string, unknown>>
}): boolean {
  if (input.activeSubagent !== undefined || input.status !== 'idle') return false
  const selectable = input.projection?.agentPresetSelectable
  return typeof selectable === 'boolean' ? selectable : input.blank
}

export function permissionOptions(current: string, projected: readonly string[]): readonly string[] {
  // The version adapter supplies the authoritative switchable roster. When
  // the catalog is absent, preserve only the current configuration value and
  // disable switching instead of inventing deployment-specific presets.
  return uniquePermissionOptions([current, ...projected])
}

export function formatPermissionLabel(id: string, t: Translate = (key) => key): string {
  if (id === 'auto') return t('controls.autoPermission')
  const translationKey = permissionTranslationKey(id)
  if (translationKey !== undefined) return t(translationKey)
  return formatPresetLabel(id, undefined, t)
}

function permissionTranslationKey(id: string): string | undefined {
  switch (id.trim().toLocaleLowerCase()) {
    case 'danger-full-access':
    case 'full-access':
      return 'settings.value.danger-full-access'
    case 'workspace-write':
      return 'settings.value.workspace-write'
    case 'read-only':
      return 'settings.value.read-only'
    default:
      return undefined
  }
}

function permissionIcon(id: string): IconName {
  if (isFullAccessPreset(id)) return 'alert'
  if (id === 'read-only') return 'file'
  if (id === 'workspace-write') return 'folder'
  return 'settings'
}

function isFullAccessPreset(id: string): boolean {
  return (
    id.trim().toLocaleLowerCase() === 'danger-full-access' || id.trim().toLocaleLowerCase() === 'full-access'
  )
}

function uniqueOptions(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value) => value.trim() !== ''))]
}

function uniquePermissionOptions(values: readonly string[]): readonly string[] {
  const seenLabels = new Set<string>()
  return uniqueOptions(values).filter((value) => {
    const displayKey = permissionTranslationKey(value) ?? value.trim().toLocaleLowerCase()
    if (seenLabels.has(displayKey)) return false
    seenLabels.add(displayKey)
    return true
  })
}

function hasCommand(commands: readonly DynamicCommand[] | undefined, name: string): boolean {
  return (
    commands === undefined || commands.some((command) => command.name.trim().toLocaleLowerCase() === name)
  )
}

function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}

function positiveTokenCount(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

function formatContextLabel(current: number, maximum: number | undefined): string {
  const safeCurrent = Number.isFinite(current) ? Math.max(0, Math.floor(current)) : 0
  const currentLabel = `~${formatCount(safeCurrent)}`
  return maximum === undefined ? currentLabel : `${currentLabel} / ${formatCount(maximum)}`
}
