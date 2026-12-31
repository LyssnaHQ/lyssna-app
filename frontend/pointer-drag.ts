const EDGE_REST_MS = 800;

/**
 * Carries a mouse drag inside `list` with pointer events and hands it on as
 * ordinary drag events. Browsers send no wheel events during a native drag,
 * so the list couldn't be scrolled while something is held.
 */
export function carryDrag(
  list: HTMLElement,
  start: DragEvent,
  pointerId: number,
  {
    onMove,
    onWheel,
    onEnd,
  }: {
    onMove: (x: number, y: number) => void;
    onWheel: () => void;
    onEnd: () => void;
  },
) {
  const source = start.target as HTMLElement;
  let x = start.clientX;
  let y = start.clientY;
  let ended = false;
  const dataTransfer = new DataTransfer();
  const send = (type: string, target: Element) =>
    !target.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: x,
        clientY: y,
        shiftKey: start.shiftKey,
        dataTransfer,
      }),
    );
  /** What takes a drop here, if anything does. */
  const hover = () => {
    const target = document.elementFromPoint(x, y);
    return target && list.contains(target) && send("dragover", target)
      ? target
      : null;
  };
  const end = () => {
    if (ended) return;
    ended = true;
    controller.abort();
    if (list.hasPointerCapture(pointerId))
      list.releasePointerCapture(pointerId);
    list.classList.remove("carrying");
    onEnd();
  };
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    x = event.clientX;
    y = event.clientY;
    onMove(x, y);
    hover();
  };
  const release = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    move(event);
    const target = hover();
    // The press and release share the list, which would count as a click.
    const swallow = (click: MouseEvent) => {
      click.preventDefault();
      click.stopPropagation();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true));
    if (target) send("drop", target);
    end();
  };
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey) return;
    onWheel();
    if (list.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
    list.scrollTop +=
      event.deltaY *
      (event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 40
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? list.clientHeight
          : 1);
  };
  const key = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    end();
  };
  window.addEventListener("pointermove", move, options);
  window.addEventListener("pointerup", release, options);
  window.addEventListener("pointercancel", end, options);
  window.addEventListener("blur", end, { signal: controller.signal });
  window.addEventListener("keydown", key, options);
  window.addEventListener("wheel", wheel, { ...options, passive: false });
  window.addEventListener(
    "selectstart",
    (event) => event.preventDefault(),
    options,
  );
  // Scrolling moves other lines under a still pointer.
  list.addEventListener("scroll", hover, { signal: controller.signal });
  // Captured, the pointer hovers no line, so none reflows as it passes.
  list.setPointerCapture(pointerId);
  list.classList.add("carrying");
  send("dragstart", source);
  onMove(x, y);
  return end;
}

/** Whether edge scrolling should rest because the wheel just moved the list. */
export const wheeledLately = (at: number) => Date.now() - at < EDGE_REST_MS;
