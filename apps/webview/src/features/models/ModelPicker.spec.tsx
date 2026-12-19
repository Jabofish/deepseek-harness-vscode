// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import type { ModelCatalogFailure, ModelDescriptor, ModelSelection } from '@dsh-vscode/domain'

import { I18nProvider } from '../../i18n.js'
import { ModelPicker } from './ModelPicker.js'
import { ConversationLayoutProvider } from '../../app/ConversationLayoutProvider.js'

afterEach(() => vi.useRealTimers())

const MODELS: readonly ModelDescriptor[] = [
  { id: 'deepseek-chat', providerId: 'deepseek', label: 'DeepSeek Chat', supportsReasoning: false },
  {
    id: 'deepseek-reasoner',
    providerId: 'deepseek',
    label: 'DeepSeek Reasoner',
    supportsReasoning: true,
    // No declared default: the adapter resolves the effort for this model, so
    // the seat may only say so rather than name one of the levels.
    reasoningLevels: [
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' },
    ],
  },
  {
    id: 'claude-sonnet',
    providerId: 'anthropic',
    label: 'Claude Sonnet',
    supportsReasoning: true,
    reasoningLevels: [
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' },
    ],
    defaultReasoningLevel: 'high',
  },
]

const CHAT: ModelSelection = { providerId: 'deepseek', modelId: 'deepseek-chat' }
const REASONER: ModelSelection = {
  providerId: 'deepseek',
  modelId: 'deepseek-reasoner',
  reasoningLevel: 'low',
}

describe('DSH model selection behavior', () => {
  afterEach(() => cleanup())
  function focusedPicker(onChange = vi.fn()): ReturnType<typeof render> {
    return render(
      <ConversationLayoutProvider initialLayout="focused">
        <ModelPicker
          models={[
            ...MODELS,
            { id: 'swift-small', providerId: 'local', label: 'Swift Small', supportsReasoning: false },
            { id: 'swift-large', providerId: 'local', label: 'Swift Large', supportsReasoning: false },
          ]}
          value={REASONER}
          onChange={onChange}
          showIcon={false}
        />
      </ConversationLayoutProvider>,
    )
  }
  it('keeps search focused while arrows highlight and Enter chooses a filtered model', () => {
    const onChange = vi.fn()
    focusedPicker(onChange)
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: 'swl' } })
    expect(screen.getByRole('menuitemradio', { name: 'Swift Large' })).toBeDefined()
    fireEvent.change(search, { target: { value: 'swift' } })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(search)
    const highlighted = document.getElementById(search.getAttribute('aria-activedescendant')!)
    expect(highlighted?.getAttribute('aria-label')).toBe('Swift Large')
    expect(highlighted?.textContent).toContain('Swift Large')
    expect(highlighted?.textContent).toContain('swift-large')
    // Enter that commits IME text into the search box picks nothing.
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith({ providerId: 'local', modelId: 'swift-large' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })
})

describe('ModelPicker direct-open search', () => {
  afterEach(() => cleanup())

  it('opens the model list with a focused search field and selects without a submenu', () => {
    const onChange = vi.fn()
    renderPicker({ onChange })
    openPicker()
    expect(screen.getByRole('menu').style.visibility).toBe('visible')
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    expect(document.activeElement).toBe(search)
    expect(screen.getByRole('menuitemradio', { name: 'DeepSeek Chat' })).toBeDefined()
    expect(screen.queryByRole('menuitem', { name: /^Reasoning effort/u })).toBeNull()

    fireEvent.change(search, { target: { value: 'sonnet' } })
    expect(screen.queryByRole('menuitemradio', { name: 'DeepSeek Chat' })).toBeNull()
    activate(screen.getByRole('menuitemradio', { name: 'Claude Sonnet' }))
    expect(onChange).toHaveBeenCalledWith({ providerId: 'anthropic', modelId: 'claude-sonnet' })
  })

  it('keeps reasoning effort reachable from the model list and returns to it', () => {
    const onChange = vi.fn()
    renderPicker({ value: REASONER, onChange })
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    expect(document.activeElement).toBe(search)
    const effort = screen.getByRole('menuitem', { name: /^Reasoning effort/u })
    expect(effort.textContent).toContain('Low')

    activate(effort)
    expect(screen.getByRole('menuitemradio', { name: 'Low' }).getAttribute('aria-checked')).toBe('true')
    activate(screen.getByRole('menuitem', { name: 'Back' }))
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search models' }))

    activate(screen.getByRole('menuitem', { name: /^Reasoning effort/u }))
    activate(screen.getByRole('menuitemradio', { name: 'High' }))
    expect(onChange).toHaveBeenCalledWith({
      providerId: 'deepseek',
      modelId: 'deepseek-reasoner',
      reasoningLevel: 'high',
    })
  })

  it('cycles keyboard highlight through the effort entry and enters it with Enter', () => {
    renderPicker({ value: REASONER })
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    expect(document.activeElement).toBe(search)

    fireEvent.keyDown(search, { key: 'ArrowUp' })
    expect(
      document.getElementById(search.getAttribute('aria-activedescendant')!)?.getAttribute('aria-label'),
    ).toBe('DeepSeek Chat')
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    const effort = document.getElementById(search.getAttribute('aria-activedescendant')!)
    expect(effort?.textContent).toContain('Reasoning effort')
    expect(effort?.getAttribute('data-highlighted')).toBe('true')
    expect(document.activeElement).toBe(search)

    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getByRole('menuitem', { name: 'Back' })).toBeDefined()
  })

  it('keeps the effort entry available when the query matches no models', () => {
    renderPicker({ value: REASONER })
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'no-such-model' } })
    expect(screen.getByRole('status').textContent).toContain('No matching models.')
    const effort = screen.getByRole('menuitem', { name: /^Reasoning effort/u })
    expect(effort.getAttribute('data-highlighted')).toBe('true')
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getByRole('menuitem', { name: 'Back' })).toBeDefined()
  })

  it('closes from the model list and returns from the effort pane with Escape', () => {
    renderPicker({ value: REASONER })
    openPicker()
    activate(screen.getByRole('menuitem', { name: /^Reasoning effort/u }))
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Back' }), { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search models' }))
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search models' }), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('closes on Shift+Tab without choosing a model in the standard layout', () => {
    const onChange = vi.fn()
    renderPicker({ onChange })
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.keyDown(search, { key: 'Tab', shiftKey: true })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('wraps ArrowDown from the last model onto the effort entry', () => {
    renderPicker({ value: REASONER })
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(
      document.getElementById(search.getAttribute('aria-activedescendant')!)?.getAttribute('aria-label'),
    ).toBe('Claude Sonnet')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    const effort = document.getElementById(search.getAttribute('aria-activedescendant')!)
    expect(effort?.textContent).toContain('Reasoning effort')
    expect(effort?.getAttribute('data-highlighted')).toBe('true')
  })

  it('clears the query from the clear button and restores the full list', () => {
    renderPicker({ value: REASONER })
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'no-such-model' } })
    expect(screen.queryByRole('menuitemradio', { name: 'DeepSeek Chat' })).toBeNull()
    activate(screen.getByRole('button', { name: 'Clear model search' }))
    expect(screen.getByRole('searchbox', { name: 'Search models' })).toHaveProperty('value', '')
    expect(screen.getByRole('menuitemradio', { name: 'DeepSeek Chat' })).toBeDefined()
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search models' }))
    const highlighted = document.getElementById(
      screen.getByRole('searchbox', { name: 'Search models' }).getAttribute('aria-activedescendant')!,
    )
    expect(highlighted?.getAttribute('aria-label')).toBe('DeepSeek Reasoner')
  })

  it('selects the highlighted model with Tab in the standard layout', () => {
    const onChange = vi.fn()
    renderPicker({ onChange })
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'sonnet' } })
    fireEvent.keyDown(search, { key: 'Tab' })
    expect(onChange).toHaveBeenCalledWith({ providerId: 'anthropic', modelId: 'claude-sonnet' })
  })

  it('moves focus into the menu when no models are available yet', () => {
    renderPicker({ models: [], loading: true })
    openPicker()
    const menu = screen.getByRole('menu')
    expect(document.activeElement).toBe(menu)
    expect(screen.getByRole('status').textContent).toContain('Reading the session model directory')
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('reports an empty directory when models carry no provider id', () => {
    renderPicker({
      models: [{ id: 'ghost', providerId: '  ', label: 'Ghost', supportsReasoning: false }],
    })
    openPicker()
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('menu'))
    expect(screen.getByRole('status').textContent).toContain('No models are available for this session.')
  })

  it('cycles between Retry and reasoning effort when the search has no matches', () => {
    const onRetry = vi.fn()
    renderPicker({ value: REASONER, error: 'lost connection', onRetry })
    openPicker()
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'zzzzzzzz' } })
    const highlighted = (): HTMLElement | null =>
      document.getElementById(search.getAttribute('aria-activedescendant')!)
    expect(highlighted()?.textContent).toContain('Read again')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(highlighted()?.textContent).toContain('Reasoning effort')
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('reaches Retry through the keyboard highlight cycle after a failed read', () => {
    const onRetry = vi.fn()
    renderPicker({ error: 'lost connection', onRetry })
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    const retry = document.getElementById(search.getAttribute('aria-activedescendant')!)
    expect(retry?.textContent).toContain('Read again')
    expect(retry?.getAttribute('data-highlighted')).toBe('true')
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('still selects the highlighted model with Tab while a failed read offers Retry', () => {
    const onChange = vi.fn()
    renderPicker({ onChange, error: 'lost connection', onRetry: vi.fn() })
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'sonnet' } })
    fireEvent.keyDown(search, { key: 'Tab' })
    expect(onChange).toHaveBeenCalledWith({ providerId: 'anthropic', modelId: 'claude-sonnet' })
  })

  it('restores focus into the menu when a successful Retry removes the error', () => {
    const onRetry = vi.fn()
    const view = renderPicker({ error: 'lost connection', onRetry })
    openPicker()
    activate(screen.getByRole('menuitem', { name: 'Read again' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    view.rerender(picker({ onRetry }))
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search models' }))
  })

  it('closes the menu after Tab moves focus out of the layer', async () => {
    renderPicker()
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'no-such-model' } })
    expect(fireEvent.keyDown(search, { key: 'Tab' })).toBe(true)
    search.blur()
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })

  it('reopens the menu to show an asynchronous apply failure after it was dismissed', async () => {
    let reject!: (reason: unknown) => void
    const onChange = vi.fn(
      () =>
        new Promise<void>((_resolve, rejectPromise) => {
          reject = rejectPromise
        }),
    )
    renderPicker({ onChange })
    openPicker()
    const search = screen.getByRole('searchbox', { name: 'Search models' })
    fireEvent.change(search, { target: { value: 'reasoner' } })
    activate(screen.getByRole('menuitemradio', { name: /DeepSeek Reasoner/u }))
    expect(screen.getByRole('menu').getAttribute('aria-busy')).toBe('true')
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    reject(new Error('write failed'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Could not switch models. Check the connection and try again.')
    expect(screen.getByRole('menu')).toBeDefined()
    expect(screen.getByRole('searchbox', { name: 'Search models' })).toHaveProperty('value', '')
  })

  it('refocuses the search field when /model is requested while the menu is open', async () => {
    const view = renderPicker()
    view.rerender(picker({ openRequest: 1 }))
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search models' })),
    )
    screen.getByRole('searchbox', { name: 'Search models' }).blur()
    view.rerender(picker({ openRequest: 2 }))
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search models' })),
    )
  })
})

describe('ModelPicker keyboard and focus contract', () => {
  afterEach(() => cleanup())

  it('keeps the picker open and announces a failed asynchronous model change', async () => {
    const onChange = vi.fn().mockRejectedValue(new Error('write failed'))
    renderPicker({ onChange })

    openPicker()
    activate(screen.getByRole('menuitemradio', { name: /DeepSeek Reasoner/u }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Could not switch models. Check the connection and try again.')
    expect(screen.getByRole('menu')).toBeDefined()
    expect(trigger().getAttribute('aria-disabled')).toBe('false')
  })

  it('does not carry a previous apply error into a reopened menu', async () => {
    const onChange = vi.fn().mockRejectedValue(new Error('write failed'))
    renderPicker({ onChange })
    openPicker()
    activate(screen.getByRole('menuitemradio', { name: /DeepSeek Reasoner/u }))
    await screen.findByRole('alert')
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    openPicker()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('ModelPicker failure rows', () => {
  afterEach(() => cleanup())

  it('renders a failed provider with the host message whole and keeps the usable groups', () => {
    // The host does not bound this diagnostic and the reference client renders
    // it verbatim, so the picker is where a provider gets to explain itself.
    const message = `gateway rejected the credential: ${'the token expired at the last rotation; '.repeat(200)}`
    expect(message.length).toBeGreaterThan(4_096)

    renderPicker({ failures: [{ providerId: 'gateway', providerName: 'Gateway', message }] })
    openPicker()

    expect(screen.getAllByRole('status').map((node) => node.textContent)).toEqual([
      `Could not load models for Gateway: ${message}`,
    ])
    expect(screen.getByRole('menuitemradio', { name: /DeepSeek Chat/u })).toBeDefined()
  })
})

function renderPicker(
  options: {
    readonly value?: ModelSelection
    readonly models?: readonly ModelDescriptor[]
    readonly failures?: readonly ModelCatalogFailure[]
    readonly loading?: boolean
    readonly error?: string
    readonly onRetry?: () => void
    readonly disabled?: boolean
    readonly openRequest?: number
    readonly onChange?: (value: ModelSelection) => void | Promise<void>
  } = {},
): ReturnType<typeof render> {
  return render(picker(options))
}

function picker(
  options: {
    readonly value?: ModelSelection
    readonly models?: readonly ModelDescriptor[]
    readonly failures?: readonly ModelCatalogFailure[]
    readonly loading?: boolean
    readonly error?: string
    readonly onRetry?: () => void
    readonly disabled?: boolean
    readonly openRequest?: number
    readonly onChange?: (value: ModelSelection) => void | Promise<void>
  } = {},
): ReactElement {
  return (
    <I18nProvider>
      <ModelPicker
        models={options.models ?? MODELS}
        value={options.value ?? CHAT}
        {...(options.failures === undefined ? {} : { failures: options.failures })}
        {...(options.loading === undefined ? {} : { loading: options.loading })}
        {...(options.error === undefined ? {} : { error: options.error })}
        {...(options.onRetry === undefined ? {} : { onRetry: options.onRetry })}
        {...(options.disabled === undefined ? {} : { disabled: options.disabled })}
        {...(options.openRequest === undefined ? {} : { openRequest: options.openRequest })}
        onChange={options.onChange ?? vi.fn()}
      />
    </I18nProvider>
  )
}

function trigger(): HTMLElement {
  return screen.getByRole('button', { name: /^Model and reasoning/u })
}

function openPicker(): void {
  // A real pointer click focuses the trigger before React sees the click.
  trigger().focus()
  fireEvent.click(trigger())
}

function activate(element: HTMLElement): void {
  element.focus()
  fireEvent.click(element)
}
