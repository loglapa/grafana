/**
 * How long the layout must stay quiet (no resizes) before the pinned element is considered
 * settled. Exported for tests.
 */
export const SCROLL_PIN_SETTLE_MS = 1500;
export const SCROLL_PIN_MAX_MS = 5000;

const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

function canScroll(element: Element) {
  const style = getComputedStyle(element);
  return ['auto', 'scroll', 'overlay'].includes(style.overflowY || style.overflow);
}

function getScrollContainer(element: HTMLElement): HTMLElement {
  // PanelDataPane wraps ScrollContainer directly. Its viewport may not overflow yet
  // while editors load, and inner layout wrappers can also have overflow: auto.
  const boundary = element.closest('[data-panel-tab-scroll-boundary]');
  const root = element.ownerDocument.documentElement;
  let viewport: HTMLElement | undefined;
  let pendingViewport: HTMLElement | undefined;
  for (let ancestor = element.parentElement; ancestor && ancestor !== boundary; ancestor = ancestor.parentElement) {
    if (!canScroll(ancestor)) {
      continue;
    }
    if (ancestor.scrollHeight > ancestor.clientHeight) {
      if (!boundary) {
        return ancestor;
      }
      viewport = ancestor;
    }
    if (boundary) {
      pendingViewport = ancestor;
    }
  }
  return viewport ?? pendingViewport ?? root;
}

/**
 * Scrolls an element into view and keeps it pinned there while surrounding content finishes
 * loading. A single scroll is not enough when siblings render asynchronously (e.g. query rows
 * loading their datasource editors): content above the element grows after the scroll and pushes
 * it away, leaving the viewport at a stale offset.
 *
 * Re-pinning is driven by a ResizeObserver on the element's parent and ends — calling `onDone` —
 * when the layout settles, the deadline expires, or the user takes over.
 *
 * Returns a cancel function that stops pinning without calling `onDone` (for unmount).
 */
export function pinScrollIntoView(element: HTMLElement, onDone?: () => void): () => void {
  const deadline = performance.now() + SCROLL_PIN_MAX_MS;
  const container = getScrollContainer(element);
  const doc = element.ownerDocument;
  const boundary = element.closest('[data-panel-tab-scroll-boundary]');
  const outer = boundary instanceof HTMLElement ? getScrollContainer(boundary) : undefined;
  const content = element.parentElement;
  element.scrollIntoView({ behavior: 'smooth', block: 'start' });

  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let resizeObserver: ResizeObserver | undefined;

  let stopped = false;
  const stop = () => {
    if (stopped) {
      return;
    }
    stopped = true;
    clearTimeout(settleTimer);
    resizeObserver?.disconnect();
    container.removeEventListener('wheel', onGesture);
    container.removeEventListener('touchmove', onGesture);
    container.removeEventListener('pointerdown', onGesture, true);
    container.removeEventListener('mousedown', onGesture, true);
    container.removeEventListener('keydown', onKeyDown);
    if (outer) {
      outer.removeEventListener('wheel', onOuterGesture);
      outer.removeEventListener('touchmove', onOuterGesture);
      outer.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('keydown', onSplitterKeyDown, true);
      doc.removeEventListener('pointerdown', onOuterGesture, true);
      doc.removeEventListener('mousedown', onOuterGesture, true);
    }
  };

  const finish = () => {
    if (!stopped) {
      stop();
      onDone?.();
    }
  };

  const isViewport = (target: EventTarget | null) =>
    target === container ||
    target === outer ||
    ((container === doc.documentElement || outer === doc.documentElement) && target === doc.body);

  const onSplitterKeyDown = (event: KeyboardEvent) => {
    const target = event.target;
    if (
      !(target instanceof Element) ||
      !target.matches('[role="separator"]') ||
      !target.parentElement?.contains(element)
    ) {
      return;
    }
    const orientation = target.getAttribute('aria-orientation');
    if (
      (orientation !== 'horizontal' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) ||
      (orientation !== 'vertical' && (event.key === 'ArrowUp' || event.key === 'ArrowDown'))
    ) {
      finish();
    }
  };

  const onOuterGesture = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element) || !outer) {
      return;
    }
    if (event.type === 'wheel' || event.type === 'touchmove') {
      // Recheck overflow after layout changes. An independent pane owns its own gestures.
      if (event.defaultPrevented) {
        return;
      }
      for (let node: Element | null = target; node; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight && (node === doc.documentElement || canScroll(node))) {
          if (node.contains(element)) {
            finish();
          }
          return;
        }
        if (node === outer) {
          return;
        }
      }
    } else if (target === outer || target.closest('[role="separator"]')?.parentElement?.contains(element)) {
      finish();
    }
  };

  const onGesture = (event: Event) => {
    if (
      container !== doc.documentElement ||
      isViewport(event.target) ||
      (event.target instanceof Node && content?.contains(event.target))
    ) {
      finish();
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (
      isViewport(event.target) &&
      event.target === doc.activeElement &&
      scrollKeys.has(event.key) &&
      !event.defaultPrevented &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      finish();
    }
  };

  const restartSettleTimer = () => {
    clearTimeout(settleTimer);
    const remaining = deadline - performance.now();
    settleTimer = setTimeout(finish, Math.min(SCROLL_PIN_SETTLE_MS, remaining));
  };

  restartSettleTimer();

  if (content && typeof ResizeObserver !== 'undefined') {
    // Re-pin only on actual height changes, comparing against the height measured at pin start.
    // ResizeObserver reports an initial observation right after observe(): when content already
    // grew in that same frame (cached editors loading instantly on a re-add), the comparison lets
    // that first callback correct the scroll; otherwise it's a no-op that leaves the animation
    // alone.
    let lastHeight = content.getBoundingClientRect().height;
    resizeObserver = new ResizeObserver((entries) => {
      if (stopped) {
        return;
      }
      // A resize can be delivered before an overdue timeout runs.
      if (performance.now() >= deadline) {
        finish();
        return;
      }
      const entry = entries[entries.length - 1];
      const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      if (height === lastHeight) {
        return;
      }
      lastHeight = height;
      // Smooth re-pins re-target the in-flight animation from the current position, so the
      // navigation stays one continuous glide chasing the row instead of jump-cutting to it.
      element.scrollIntoView({ behavior: 'smooth', block: 'start' });
      restartSettleTimer();
    });
    resizeObserver.observe(content);
  }

  // Smooth scrolling generates scroll events itself. Capture drag starts before editors consume them.
  container.addEventListener('wheel', onGesture, { passive: true });
  container.addEventListener('touchmove', onGesture, { passive: true });
  container.addEventListener('pointerdown', onGesture, true);
  container.addEventListener('mousedown', onGesture, true);
  container.addEventListener('keydown', onKeyDown);
  if (outer) {
    outer.addEventListener('wheel', onOuterGesture, { passive: true });
    outer.addEventListener('touchmove', onOuterGesture, { passive: true });
    outer.addEventListener('keydown', onKeyDown);
    doc.addEventListener('keydown', onSplitterKeyDown, true);
    doc.addEventListener('pointerdown', onOuterGesture, true);
    doc.addEventListener('mousedown', onOuterGesture, true);
  }

  return stop;
}
