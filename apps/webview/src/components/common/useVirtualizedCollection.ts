import { useCallback, useMemo, useRef, type RefObject } from 'react'
import {
  defaultRangeExtractor,
  observeElementOffset,
  observeElementRect,
  useVirtualizer,
  type Range,
  type VirtualItem,
  type Virtualizer,
} from '@tanstack/react-virtual'

/**
 * Keep the small-session DOM simple while bounding the expensive render tree
 * once a conversation becomes large. The boundary is a rendering policy, not
 * a visual breakpoint: callers can opt in earlier for heavyweight records.
 */
export const DEFAULT_VIRTUALIZATION_THRESHOLD = 24
export const DEFAULT_VIRTUALIZATION_PAYLOAD_THRESHOLD = 96_000
export const DEFAULT_VIRTUALIZATION_OVERSCAN = 4
/**
 * Rows a caller may keep mounted in the frame before the virtualizer has a
 * measured viewport range. The window is anchored at the tail: it has to cover
 * more than a full viewport so the frame that is measured is a real one, but it
 * must stay a constant. Rendering the whole collection here reintroduces the
 * unbounded work virtualization exists to remove, and the cost lands exactly
 * when a long conversation is opened.
 */
export const DEFAULT_UNMEASURED_ROW_WINDOW = 32
export const DEFAULT_ESTIMATED_ITEM_SIZE = 96
function defaultEstimateSize(): number {
  return DEFAULT_ESTIMATED_ITEM_SIZE
}

/**
 * Keep the last visible viewport rect while the Webview container is hidden
 * (`display: none`), so revealing it never drops back into the unmeasured
 * normal-flow window. Cold mounts before layout still deliver `{0, 0}` so the
 * initial fallback frame behaves identically.
 */
function observeVisibleElementRect<TItemElement extends Element>(
  instance: Virtualizer<HTMLDivElement, TItemElement>,
  cb: (rect: { width: number; height: number }) => void,
): (() => void) | undefined {
  let hasVisibleRect = false
  return observeElementRect(instance, (rect) => {
    if (rect.width > 0 && rect.height > 0) {
      hasVisibleRect = true
      cb(rect)
      return
    }
    if (!hasVisibleRect) cb(rect)
  })
}

function observeVisibleElementOffset<TItemElement extends Element>(
  instance: Virtualizer<HTMLDivElement, TItemElement>,
  cb: (offset: number, isScrolling: boolean) => void,
): (() => void) | undefined {
  return observeElementOffset(instance, (offset, isScrolling) => {
    const element = instance.scrollElement
    if (
      element !== null &&
      (element.clientHeight === 0 || element.clientWidth === 0) &&
      (instance.scrollRect?.height ?? 0) > 0
    )
      return
    cb(offset, isScrolling)
  })
}

export interface VirtualizedCollectionOptions<T> {
  readonly items: readonly T[]
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly enabled?: boolean
  readonly estimateSize?: (index: number) => number
  readonly startAtEnd?: boolean
  readonly overscan?: number
  readonly getItemKey?: (item: T, index: number) => string | number
  /** Keep the currently focused row mounted while it is outside the viewport. */
  readonly getPinnedItemIndex?: () => number | undefined
  /** Apply a measured-height anchor delta through the shared scroll owner. */
  readonly onScrollAdjustment?: (delta: number) => void
}

export interface VirtualizedCollectionResult {
  readonly enabled: boolean
  /** Whether the virtualizer has a usable viewport range for this render. */
  readonly ready: boolean
  readonly totalSize: number
  readonly virtualItems: readonly VirtualItem[]
  readonly measureElement: (element: HTMLDivElement | null) => void
  /** Read a target offset; explicit reader actions still write through the scroll owner. */
  readonly getItemOffset: (index: number) => number | undefined
}

/**
 * Shared windowing primitive for long append-only surfaces.
 *
 * The virtualizer only reads and measures the scroll owner. It forwards
 * measured-height anchor deltas to useScrollFollow and never performs a
 * lifecycle/target scroll write itself, so a list update cannot compete with
 * reader input.
 */
export function useVirtualizedCollection<T>(
  options: VirtualizedCollectionOptions<T>,
): VirtualizedCollectionResult {
  const {
    enabled: enabledOption,
    estimateSize: estimateSizeOption,
    getItemKey: getItemKeyOption,
    items,
    overscan: overscanOption,
    scrollRef,
  } = options
  const enabled = enabledOption ?? items.length >= DEFAULT_VIRTUALIZATION_THRESHOLD
  const count = enabled ? items.length : 0
  const estimateSize = estimateSizeOption ?? defaultEstimateSize
  const overscan = overscanOption ?? DEFAULT_VIRTUALIZATION_OVERSCAN
  const itemsRef = useRef(items)
  itemsRef.current = items
  const getItemKeyOptionRef = useRef(getItemKeyOption)
  getItemKeyOptionRef.current = getItemKeyOption
  const getPinnedItemIndex = options.getPinnedItemIndex
  const getItemKey = useCallback((index: number): string | number => {
    const item = itemsRef.current[index]
    return item === undefined ? index : (getItemKeyOptionRef.current?.(item, index) ?? index)
  }, [])
  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef])
  const onScrollAdjustmentRef = useRef(options.onScrollAdjustment)
  onScrollAdjustmentRef.current = options.onScrollAdjustment
  const scrollToFn = useCallback(
    (_offset: number, scrollOptions: { readonly adjustments?: number }): void => {
      const adjustments = scrollOptions.adjustments
      if (adjustments === undefined || Math.abs(adjustments) <= 0.5) return
      // Ignore ordinary virtualizer lifecycle/target writes. Only forward the
      // measured-height delta; the shared scroll owner decides how to apply it.
      onScrollAdjustmentRef.current?.(adjustments)
    },
    [],
  )
  // virtual-core synchronizes its offset when it attaches and whenever the
  // collection is enabled again. Seed that offset from the scroll owner so an
  // internal lifecycle write cannot reset a reader who is already at the
  // bottom (or intentionally reading elsewhere) to zero.
  function initialOffset(): number {
    const owner = scrollRef.current
    if (owner !== null || !options.startAtEnd) return owner?.scrollTop ?? 0
    // On a cold mount the viewport has no rect yet. Use the virtualizer's
    // existing estimates and cover the full Webview until scroll follow runs.
    return Math.max(0, virtualizer.getTotalSize() - window.innerHeight)
  }
  const rangeExtractor = useCallback(
    (range: Range): number[] => {
      const indexes = defaultRangeExtractor(range)
      const pinnedIndex = getPinnedItemIndex?.()
      if (
        pinnedIndex === undefined ||
        pinnedIndex < 0 ||
        pinnedIndex >= range.count ||
        indexes.includes(pinnedIndex)
      )
        return indexes
      return [...indexes, pinnedIndex].sort((left, right) => left - right)
    },
    [getPinnedItemIndex],
  )
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count,
    enabled,
    getScrollElement,
    estimateSize,
    // Whole-pixel rounding accumulates across rows and moves the reader when
    // normal-flow history becomes virtualized. Keep the browser's precision.
    measureElement: (element, entry, instance) => {
      const index = instance.indexFromElement(element)
      const cached = instance.itemSizeCache.get(instance.options.getItemKey(index))
      // A hidden panel reports zero for every mounted row. Those are not new
      // row sizes; retain measurements until its viewport is visible again.
      if (instance.scrollElement?.clientHeight === 0) return cached ?? instance.options.estimateSize(index)
      return (
        entry?.borderBoxSize?.[0]?.blockSize ??
        cached ??
        (element.getBoundingClientRect().height || element.offsetHeight)
      )
    },
    getItemKey,
    initialOffset,
    observeElementOffset: observeVisibleElementOffset,
    observeElementRect: observeVisibleElementRect,
    overscan,
    rangeExtractor,
    scrollToFn,
  })
  const virtualItems = virtualizer.getVirtualItems()
  // A Webview can commit the conversation before flex layout has produced a
  // non-zero viewport. In that frame the virtualizer intentionally exposes no
  // range; treating that as an empty conversation makes the whole chat vanish
  // until an unrelated rerender (for example switching tasks) occurs. Keep
  // the virtualizer subscribed and let the caller render its normal flow until
  // a real range is available. That flow has to be bounded by the caller (see
  // DEFAULT_UNMEASURED_ROW_WINDOW): the fallback frame runs before any
  // measurement exists, so an unbounded collection renders every row once.
  const ready = !enabled || virtualItems.length > 0
  return useMemo(
    () => ({
      enabled,
      ready,
      totalSize: enabled ? virtualizer.getTotalSize() : 0,
      virtualItems,
      measureElement: virtualizer.measureElement,
      getItemOffset: (index: number) => virtualizer.getOffsetForIndex(index, 'center')?.[0],
    }),
    [enabled, ready, virtualItems, virtualizer],
  )
}
