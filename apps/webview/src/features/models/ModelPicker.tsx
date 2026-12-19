import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  memo,
  type KeyboardEvent,
  type ReactElement,
} from 'react'
import type { ModelCatalogFailure, ModelDescriptor, ModelSelection } from '@dsh-vscode/domain'
import { useI18n } from '../../i18n.js'
import { Icon } from '../../ui/Icon.js'
import { useDismissibleLayer } from '../../components/common/useDismissibleLayer.js'
import { useViewportMenuPosition } from '../../components/common/useViewportMenuPosition.js'
import { useConversationLayout } from '../../app/ConversationLayoutProvider.js'
import { rankByName } from './rank-by-name.js'

type ModelPane = 'models' | 'effort'

const EMPTY_FAILURES: readonly ModelCatalogFailure[] = []

interface ProviderGroup {
  readonly id: string
  readonly models: readonly ModelDescriptor[]
}

export interface ModelPickerProps {
  readonly models: readonly ModelDescriptor[]
  /** Providers the directory could not enumerate, with the host's reason. */
  readonly failures?: readonly ModelCatalogFailure[]
  /** True while the session directory is being read; the menu states it. */
  readonly loading?: boolean
  /**
   * The host's own reason the session directory could not be read. A refused
   * read is not an empty directory: the rows on screen may be the global
   * catalog, so the menu has to say why the session's own directory is missing.
   */
  readonly error?: string
  /** Re-read the directory; omitted means this surface cannot retry. */
  readonly onRetry?: () => void
  readonly value: ModelSelection
  readonly disabled?: boolean
  readonly displayLabel?: boolean
  readonly showIcon?: boolean
  readonly openRequest?: number
  readonly onChange: (value: ModelSelection) => void | Promise<void>
}

/**
 * Session-scoped two-level model selector. The directory is supplied by the
 * host; provider ids are displayed as group headings and reasoning levels are
 * read from the selected model's advertised metadata. No provider/model
 * vocabulary is maintained in the Webview.
 */
export const ModelPicker = memo(function ModelPicker(props: ModelPickerProps): ReactElement {
  const { t } = useI18n()
  const focused = useConversationLayout()?.layout === 'focused'
  const [search, setSearch] = useState<{ readonly query: string; readonly index?: number }>({ query: '' })
  const searchRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<ModelPane>('models')
  const [applying, setApplying] = useState(false)
  const [applyError, setApplyError] = useState(false)
  const applyingRef = useRef(false)
  const openRef = useRef(false)
  const tabDismissTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const failures = props.failures ?? EMPTY_FAILURES
  /**
   * The directory's state decides what the menu may say about the rows:
   * "no models" is a verdict only an answered directory can make, so it is
   * withheld while the read is still running or has failed. The trigger itself
   * never dies on an unanswered directory — the menu is where the reason lives.
   */
  const hasGroupedModels = props.models.some((model) => model.providerId.trim() !== '')
  const answeredEmpty =
    !hasGroupedModels && failures.length === 0 && props.loading !== true && props.error === undefined
  const hasRetry = props.error !== undefined && props.onRetry !== undefined
  /**
   * Requests are one-shot: the counter stays above zero for the rest of the
   * session, so a value seen at mount is already spent and a remount must not
   * spend it again.
   */
  const consumedRequestRef = useRef(props.openRequest ?? 0)
  const selected = props.models.find(
    (model) => model.providerId === props.value.providerId && model.id === props.value.modelId,
  )
  const showSearch = hasGroupedModels
  const groups = useMemo(
    () =>
      groupModels(props.models)
        .map((group) => ({
          ...group,
          models: showSearch
            ? rankByName(
                group.models.map((model) => ({
                  ...model,
                  name: `${model.label} ${model.id} ${model.providerId}`,
                })),
                search.query.trim(),
              )
            : group.models,
        }))
        .filter((group) => group.models.length > 0),
    [props.models, search.query, showSearch],
  )
  const visibleModels = useMemo(() => groups.flatMap((group) => group.models), [groups])
  const currentIndex = visibleModels.findIndex(
    (model) => model.providerId === props.value.providerId && model.id === props.value.modelId,
  )
  const reasoningLevels = selected?.supportsReasoning ? (selected.reasoningLevels ?? []) : []
  /**
   * The effort in effect, as far as the host has stated it: an explicitly
   * selected level, else the level the adapter declares as its default. The
   * first advertised level is neither of those — an adapter that states no
   * default resolves the effort itself, and naming one of its levels would
   * report an effort the session may not be running.
   */
  const effectiveReasoningLevel = props.value.reasoningLevel ?? selected?.defaultReasoningLevel
  const effortLabel =
    reasoningLevels.length === 0
      ? undefined
      : effectiveReasoningLevel === undefined
        ? t('model.defaultEffort')
        : (reasoningLevels.find((level) => level.id === effectiveReasoningLevel)?.label ??
          effectiveReasoningLevel)
  const hasEffort = effortLabel !== undefined
  const modelCount = visibleModels.length
  const rawIndex = search.index ?? Math.max(0, currentIndex)
  const activeIndex = resolveActiveIndex(rawIndex, modelCount, hasRetry, hasEffort)
  const retryHighlighted = hasRetry && activeIndex === -2
  const effortHighlighted = hasEffort && activeIndex === -1
  const activeOptionId =
    activeIndex >= 0 && activeIndex < modelCount
      ? `${menuId}-model-${activeIndex}`
      : retryHighlighted
        ? `${menuId}-retry`
        : effortHighlighted
          ? `${menuId}-effort`
          : undefined
  /**
   * The model half of the label. A selection the directory does not list is a
   * route this picker cannot name — not a verdict: the catalog is advisory, a
   * provider that could not enumerate reports its reason as a menu warning
   * row, and the host states whether the session routes at all. Until the
   * directory can name the route, the host's own identifiers stand in.
   */
  const routeLabel =
    selected === undefined
      ? props.value.modelId.trim() === ''
        ? t('model.default')
        : `${props.value.providerId}/${props.value.modelId}`
      : selected.label
  const currentLabel = effortLabel === undefined ? routeLabel : `${routeLabel} · ${effortLabel}`
  const menuPosition = useViewportMenuPosition({
    open,
    anchorRef: triggerRef,
    menuRef,
    refreshKey: pane,
    placement: 'above',
  })
  const menuVisible = menuPosition?.visibility === 'visible'

  const clearTabDismiss = (): void => {
    if (tabDismissTimerRef.current === undefined) return
    clearTimeout(tabDismissTimerRef.current)
    tabDismissTimerRef.current = undefined
  }

  const close = useCallback((): void => {
    if (tabDismissTimerRef.current !== undefined) {
      clearTimeout(tabDismissTimerRef.current)
      tabDismissTimerRef.current = undefined
    }
    setOpen(false)
    setPane('models')
    setApplyError(false)
  }, [])

  useLayoutEffect(() => {
    openRef.current = open
  }, [open])

  useEffect(
    () => () => {
      if (tabDismissTimerRef.current !== undefined) clearTimeout(tabDismissTimerRef.current)
    },
    [],
  )

  const openMenu = useCallback((): void => {
    setSearch({ query: '' })
    setApplyError(false)
    setPane('models')
    setOpen(true)
  }, [])

  /**
   * Every surface of this menu is keyboard-reachable: opening it and switching
   * panes both land the cursor on a row, otherwise the arrow handlers never see
   * a keydown because focus fell back to the document body. Chromium ignores
   * focus while the positioning pass hides the menu, so wait for the surface to
   * become visible before focusing.
   */
  useLayoutEffect(() => {
    if (!open || !menuVisible) return
    if (pane === 'models' && showSearch) {
      searchRef.current?.focus()
      return
    }
    const items = menuItems(menuRef.current)
    if (items.length === 0) {
      menuRef.current?.focus()
      return
    }
    const checked =
      pane === 'effort' ? menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]') : undefined
    ;(checked ?? items[0])?.focus()
  }, [menuVisible, open, pane, showSearch])

  // When a successful Retry removes the button that held focus, return focus to
  // the menu instead of dropping it on the document body.
  useLayoutEffect(() => {
    if (!open || !menuVisible || hasRetry) return
    const active = document.activeElement
    if (
      active !== null &&
      (rootRef.current?.contains(active) === true || menuRef.current?.contains(active) === true)
    )
      return
    if (pane === 'models' && showSearch) searchRef.current?.focus()
    else menuRef.current?.focus()
  }, [hasRetry, menuVisible, open, pane, showSearch])

  useLayoutEffect(() => {
    if (!open || !menuVisible || pane !== 'models' || !showSearch) return
    const id =
      activeIndex >= 0
        ? `${menuId}-model-${activeIndex}`
        : retryHighlighted
          ? `${menuId}-retry`
          : effortHighlighted
            ? `${menuId}-effort`
            : undefined
    if (id !== undefined) document.getElementById(id)?.scrollIntoView?.({ block: 'nearest' })
  }, [
    activeIndex,
    effortHighlighted,
    menuId,
    menuVisible,
    open,
    pane,
    retryHighlighted,
    showSearch,
    visibleModels,
  ])

  useDismissibleLayer({
    open,
    refs: [rootRef, menuRef],
    onDismiss: close,
    onEscape: () => {
      close()
      triggerRef.current?.focus()
    },
    onTab: () => {
      // Tabbing past the last control leaves the popup behind; dismiss it once
      // focus has actually landed outside the trigger/menu layer.
      clearTabDismiss()
      tabDismissTimerRef.current = setTimeout(() => {
        tabDismissTimerRef.current = undefined
        if (!openRef.current) return
        const active = document.activeElement
        if (
          active !== null &&
          (rootRef.current?.contains(active) === true || menuRef.current?.contains(active) === true)
        )
          return
        close()
      }, 0)
    },
  })

  useEffect(() => {
    const request = props.openRequest ?? 0
    if (request <= 0 || request <= consumedRequestRef.current) return
    // The menu can always state where the directory stands, so a requested
    // open is spent as soon as the control is usable at all.
    if (props.disabled === true) return
    let retired = false
    queueMicrotask(() => {
      if (retired) return
      consumedRequestRef.current = request
      openMenu()
      // A menu that is already visible keeps the search field focused; a closed
      // menu receives focus from the positioning effect once it renders.
      if (searchRef.current !== null) searchRef.current.focus()
      else triggerRef.current?.focus()
    })
    return () => {
      retired = true
    }
  }, [openMenu, props.disabled, props.openRequest])

  const moveFocus = (offset: number): void => {
    const items = menuItems(menuRef.current)
    if (items.length === 0) return
    const active = items.findIndex((item) => item === document.activeElement)
    const next = (Math.max(active, 0) + offset + items.length) % items.length
    items[next]?.focus()
  }

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (applying) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    openMenu()
  }

  const highlightIndex = (index: number): void => {
    setSearch((current) => (current.index === index ? current : { ...current, index }))
  }

  const moveHighlight = (direction: 1 | -1): void => {
    if (applying) return
    const cycle = [
      ...(hasRetry ? [-2] : []),
      ...(hasEffort ? [-1] : []),
      ...visibleModels.map((_, index) => index),
    ]
    if (cycle.length === 0) return
    const position = cycle.indexOf(activeIndex)
    const next =
      position === -1
        ? direction === 1
          ? 0
          : cycle.length - 1
        : (position + direction + cycle.length) % cycle.length
    const target = cycle[next]
    if (target !== undefined) highlightIndex(target)
  }

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // An IME owns Enter while composing: it commits the typed letters into the
    // search box and must not also pick the first match. 229 is the legacy
    // composition signal some engines send without isComposing.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Escape' || (event.key === 'Tab' && event.shiftKey)) {
      event.preventDefault()
      if (pane === 'models') {
        close()
        triggerRef.current?.focus()
      } else {
        setPane('models')
      }
      return
    }
    if (showSearch && pane === 'models') {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        moveHighlight(event.key === 'ArrowDown' ? 1 : -1)
        searchRef.current?.focus()
        return
      }
      if (
        event.target === searchRef.current &&
        (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey))
      ) {
        const retryTarget = retryHighlighted
        const effortTarget = effortHighlighted
        const model = retryTarget || effortTarget ? undefined : visibleModels[activeIndex]
        if (event.key === 'Tab' && !retryTarget && !effortTarget && model === undefined) return
        event.preventDefault()
        if (applying) return
        if (retryTarget) {
          props.onRetry?.()
          return
        }
        if (effortTarget) {
          setPane('effort')
          return
        }
        if (model !== undefined) selectModel(model)
        return
      }
    }
    if (focused && event.key === 'Tab') {
      const target = event.target
      if (target instanceof HTMLButtonElement && menuItems(menuRef.current).includes(target)) {
        event.preventDefault()
        target.click()
      }
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(event.key === 'ArrowDown' ? 1 : -1)
    }
  }

  const applySelection = (value: ModelSelection): void => {
    if (applyingRef.current) return
    setApplyError(false)
    let result: void | Promise<void>
    try {
      result = props.onChange(value)
    } catch {
      setApplyError(true)
      return
    }
    const finish = (): void => {
      close()
      triggerRef.current?.focus()
    }
    if (result === undefined) {
      finish()
      return
    }
    applyingRef.current = true
    setApplying(true)
    void result
      .then(finish)
      .catch(() => {
        // If the menu was dismissed while the change was in flight, reopen it
        // like a fresh open so the failure is visible instead of being lost.
        if (!openRef.current) {
          setSearch({ query: '' })
          setPane('models')
          setOpen(true)
        }
        setApplyError(true)
      })
      .finally(() => {
        applyingRef.current = false
        setApplying(false)
      })
  }

  const selectModel = (model: ModelDescriptor): void => {
    const sameRoute = props.value.providerId === model.providerId && props.value.modelId === model.id
    // Choosing a route states the route alone: the adapter resolves the effort
    // for a model it has not been asked about yet, while a level the session
    // already carries survives re-picking the model it belongs to.
    const reasoningLevel = sameRoute ? props.value.reasoningLevel : undefined
    applySelection({
      providerId: model.providerId,
      modelId: model.id,
      ...(reasoningLevel === undefined ? {} : { reasoningLevel }),
    })
  }

  const selectReasoningLevel = (reasoningLevel: string | undefined): void => {
    if (selected === undefined) return
    applySelection({
      providerId: selected.providerId,
      modelId: selected.id,
      ...(reasoningLevel === undefined ? {} : { reasoningLevel }),
    })
  }

  return (
    <div
      ref={rootRef}
      className={`dsh-select-menu dsh-select-menu--labelled dsh-model-picker${open ? ' dsh-select-menu--open' : ''}`}
    >
      <button
        ref={triggerRef}
        className="dsh-select-menu__trigger"
        type="button"
        aria-label={`${t('model.aria')}: ${currentLabel}`}
        aria-controls={menuId}
        aria-expanded={open}
        aria-haspopup="menu"
        title={`${t('model.select')}: ${currentLabel}`}
        disabled={props.disabled === true}
        aria-disabled={applying}
        onClick={() => {
          if (applying) return
          if (open) close()
          else openMenu()
        }}
        onKeyDown={onTriggerKeyDown}
      >
        {props.showIcon === false ? null : <Icon name="model" />}
        <span className="dsh-select-menu__trigger-text">{currentLabel}</span>
        <span className="dsh-select-menu__trigger-label">{currentLabel}</span>
        <Icon name="chevron-down" className="dsh-select-menu__chevron" />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          className="dsh-select-menu__menu dsh-model-picker__menu"
          role={focused && pane === 'models' ? 'group' : 'menu'}
          aria-label={t('model.select')}
          aria-busy={applying}
          style={menuPosition}
          tabIndex={-1}
          onKeyDown={onMenuKeyDown}
        >
          {pane === 'models' && showSearch ? (
            <div className="dsh-model-picker__header">
              <div className="dsh-model-picker__search-row">
                <input
                  ref={searchRef}
                  type="text"
                  role="searchbox"
                  className="dsh-model-picker__search"
                  aria-label={t('model.search')}
                  placeholder={t('model.search')}
                  aria-controls={`${menuId}-models`}
                  aria-activedescendant={activeOptionId}
                  value={search.query}
                  readOnly={applying}
                  maxLength={160}
                  onChange={(event) => {
                    const query = event.currentTarget.value
                    setSearch(query.trim() === '' ? { query } : { query, index: 0 })
                  }}
                />
                {search.query === '' ? null : (
                  <button
                    type="button"
                    className="dsh-icon-button"
                    aria-label={t('model.clearSearch')}
                    disabled={applying}
                    onClick={() => {
                      setSearch({ query: '' })
                      searchRef.current?.focus()
                    }}
                  >
                    <Icon name="close" />
                  </button>
                )}
              </div>
            </div>
          ) : pane === 'effort' ? (
            <div className="dsh-model-picker__header">
              <button
                className="dsh-model-picker__back"
                type="button"
                role="menuitem"
                onClick={() => setPane('models')}
              >
                <Icon name="chevron-left" />
                <span>{t('model.back')}</span>
              </button>
            </div>
          ) : null}
          <div className="dsh-model-picker__content">
            {pane === 'models' ? (
              <>
                {props.loading === true ? (
                  <p className="dsh-model-picker__status" role="status">
                    {t('model.loading')}
                  </p>
                ) : null}
                {props.error === undefined ? null : (
                  <div className="dsh-model-picker__error">
                    <p className="dsh-model-picker__warning" role="status">
                      {t('model.loadFailed', { message: props.error })}
                    </p>
                  </div>
                )}
                {failures.length === 0 ? null : (
                  <div className="dsh-model-picker__failures">
                    {failures.map((failure) => (
                      <p className="dsh-model-picker__warning" role="status" key={failure.providerId}>
                        {t('model.groupLoadFailed', {
                          name: failure.providerName,
                          message: failure.message,
                        })}
                      </p>
                    ))}
                  </div>
                )}
                <div
                  id={`${menuId}-models`}
                  className="dsh-model-picker__groups"
                  role={focused && (groups.length > 0 || hasEffort || hasRetry) ? 'menu' : undefined}
                  aria-label={
                    focused && (groups.length > 0 || hasEffort || hasRetry) ? t('model.menuModel') : undefined
                  }
                >
                  {hasRetry ? (
                    <button
                      id={`${menuId}-retry`}
                      className="dsh-button dsh-button--secondary dsh-button--compact dsh-model-picker__retry"
                      type="button"
                      role="menuitem"
                      data-highlighted={retryHighlighted ? 'true' : undefined}
                      tabIndex={-1}
                      onClick={() => {
                        if (!applying) props.onRetry?.()
                      }}
                      onMouseMove={showSearch && !applying ? () => highlightIndex(-2) : undefined}
                    >
                      {t('model.retry')}
                    </button>
                  ) : null}
                  {hasEffort ? (
                    <button
                      id={`${menuId}-effort`}
                      className="dsh-model-picker__row dsh-model-picker__effort"
                      type="button"
                      role="menuitem"
                      data-highlighted={effortHighlighted ? 'true' : undefined}
                      tabIndex={-1}
                      onClick={() => {
                        if (!applying) setPane('effort')
                      }}
                      onMouseMove={showSearch && !applying ? () => highlightIndex(-1) : undefined}
                    >
                      <span>{t('model.menuEffort')}</span>
                      <span className="dsh-model-picker__row-value">{effortLabel}</span>
                      <Icon name="chevron-right" />
                    </button>
                  ) : null}
                  {groups.map((group) => (
                    <section
                      className="dsh-model-picker__group"
                      key={group.id}
                      role="group"
                      aria-label={group.id}
                    >
                      {focused ? (
                        <div className="dsh-model-picker__group-heading" title={group.id}>
                          {group.id}
                        </div>
                      ) : (
                        <h3 title={group.id}>{group.id}</h3>
                      )}
                      {group.models.map((model) => {
                        const isSelected =
                          model.providerId === props.value.providerId && model.id === props.value.modelId
                        return (
                          <button
                            className={`dsh-select-menu__option${
                              isSelected ? ' dsh-select-menu__option--selected' : ''
                            }`}
                            key={model.id}
                            type="button"
                            role="menuitemradio"
                            id={`${menuId}-model-${visibleModels.indexOf(model)}`}
                            tabIndex={showSearch ? -1 : 0}
                            data-highlighted={
                              showSearch && visibleModels.indexOf(model) === activeIndex ? 'true' : undefined
                            }
                            onMouseMove={
                              showSearch && !applying
                                ? () => highlightIndex(visibleModels.indexOf(model))
                                : undefined
                            }
                            aria-checked={isSelected}
                            aria-disabled={applying}
                            aria-label={model.label}
                            title={`${model.label} (${model.id})`}
                            onClick={() => selectModel(model)}
                          >
                            <span className="dsh-model-picker__option-copy">
                              <span>{model.label}</span>
                              <span className="dsh-model-picker__option-meta">
                                {model.id !== model.label ? <code>{model.id}</code> : null}
                                {model.contextWindow !== undefined && model.contextWindow > 0 ? (
                                  <span>{formatContextWindow(model.contextWindow)}</span>
                                ) : null}
                                {model.supportsReasoning ? <span>{t('model.badge.reasoning')}</span> : null}
                                {model.inputModalities?.includes('image') === true ? (
                                  <span>{t('model.badge.vision')}</span>
                                ) : null}
                              </span>
                            </span>
                            {isSelected ? <Icon name="check" /> : null}
                          </button>
                        )
                      })}
                    </section>
                  ))}
                </div>
                {groups.length === 0 ? (
                  showSearch && search.query.trim() !== '' ? (
                    <p role="status" className="dsh-model-picker__empty">
                      {t('model.noMatches')}
                    </p>
                  ) : answeredEmpty ? (
                    <p className="dsh-model-picker__empty" role="status">
                      {t('model.noModels')}
                    </p>
                  ) : null
                ) : null}
              </>
            ) : (
              <>
                {selected === undefined || selected.defaultReasoningLevel !== undefined ? null : (
                  <button
                    className={`dsh-select-menu__option${
                      effectiveReasoningLevel === undefined ? ' dsh-select-menu__option--selected' : ''
                    }`}
                    type="button"
                    role="menuitemradio"
                    aria-checked={effectiveReasoningLevel === undefined}
                    aria-disabled={applying}
                    onClick={() => selectReasoningLevel(undefined)}
                  >
                    <span>{t('model.defaultEffort')}</span>
                    {effectiveReasoningLevel === undefined ? <Icon name="check" /> : null}
                  </button>
                )}
                {reasoningLevels.map((reasoningLevel) => {
                  const isSelected = effectiveReasoningLevel === reasoningLevel.id
                  return (
                    <button
                      className={`dsh-select-menu__option${
                        isSelected ? ' dsh-select-menu__option--selected' : ''
                      }`}
                      key={reasoningLevel.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      aria-disabled={applying}
                      onClick={() => selectReasoningLevel(reasoningLevel.id)}
                    >
                      <span>{reasoningLevel.label}</span>
                      {isSelected ? <Icon name="check" /> : null}
                    </button>
                  )
                })}
              </>
            )}
          </div>
          {applying || applyError ? (
            <div className="dsh-model-picker__feedback">
              {applying ? (
                <p className="dsh-model-picker__status" role="status">
                  {t('model.applying')}
                </p>
              ) : applyError ? (
                <p className="dsh-model-picker__warning" role="alert">
                  {t('model.applyFailed')}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
})

/** Menu rows in DOM order, including the back row. */
function menuItems(menu: HTMLElement | null): readonly HTMLButtonElement[] {
  return menu === null
    ? []
    : Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]'))
}

/**
 * Resolve the highlighted row: `-2` is the Retry entry, `-1` the reasoning
 * effort entry, and `0..modelCount-1` model rows.
 */
function resolveActiveIndex(
  rawIndex: number,
  modelCount: number,
  hasRetry: boolean,
  hasEffort: boolean,
): number {
  if (rawIndex === -1 && hasEffort) return -1
  if (modelCount === 0) return hasRetry ? -2 : -1
  if (rawIndex === -2 && hasRetry) return -2
  if (rawIndex < 0 && hasEffort) return -1
  return Math.min(Math.max(rawIndex, 0), modelCount - 1)
}

function groupModels(models: readonly ModelDescriptor[]): readonly ProviderGroup[] {
  const groups: ProviderGroup[] = []
  const byProvider = new Map<string, ModelDescriptor[]>()
  for (const model of models) {
    const providerId = model.providerId.trim()
    if (providerId === '') continue
    const group = byProvider.get(providerId)
    if (group === undefined) {
      const next: ModelDescriptor[] = []
      byProvider.set(providerId, next)
      groups.push({ id: providerId, models: next })
      next.push(model)
    } else {
      group.push(model)
    }
  }
  return groups
}

function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`
  return `${tokens}`
}
