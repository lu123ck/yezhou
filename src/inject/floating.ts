type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Box = Point & Size;

export function clampPosition(point: Point, size: Size, viewport: Size): Point {
  const clamp = (v: number, max: number) => Math.round(Math.max(8, Math.min(v, max - 8)));
  return { x: clamp(point.x, viewport.width - size.width), y: clamp(point.y, viewport.height - size.height) };
}

// 只为新窗口找空位；不挪动已经在阅读的窗口。放不下时优先露出其他窗口的标题栏。
export function freePosition(origin: Point, size: Size, viewport: Size, occupied: Box[]) {
  const gap = 10;
  const start = clampPosition(origin, size, viewport);
  let best = start;
  let cost = Infinity;
  function consider(point: Point) {
    const pos = clampPosition(point, size, viewport);
    let overlap = 0;
    for (const box of occupied) {
      const w = Math.min(pos.x + size.width, box.x + box.width) - Math.max(pos.x, box.x);
      const h = Math.min(pos.y + size.height, box.y + box.height) - Math.max(pos.y, box.y);
      if (w <= -gap || h <= -gap) continue;
      const header = Math.max(0, Math.min(pos.y + size.height, box.y + 42) - Math.max(pos.y, box.y));
      overlap += (w + gap) * (h + gap + 3 * header);
    }
    const score = overlap * 100 + Math.abs(start.x - pos.x) + Math.abs(start.y - pos.y);
    if (score < cost) { best = pos; cost = score; }
  }
  consider(start);
  if (!cost) return best;
  for (const box of occupied) {
    for (const x of [box.x + box.width + gap, box.x - size.width - gap]) {
      consider({ x, y: start.y }); consider({ x, y: box.y });
    }
    for (const y of [box.y + box.height + gap, box.y - size.height - gap]) {
      consider({ x: start.x, y }); consider({ x: box.x, y });
    }
    consider({ x: box.x + 22, y: box.y + 44 });
    consider({ x: box.x - 22, y: box.y - 44 });
  }
  return best;
}

// 只在浮窗内部监听移动；捕获指针后，即使移出标题栏也能完成拖动。
export function floatingControls(panel: HTMLElement, tip: HTMLElement, move: (left: number, top: number) => void) {
  let drag: { id: number; x: number; y: number } | undefined;
  let hover: HTMLElement | null = null;
  function clear() {
    hover?.removeAttribute('data-hover');
    hover = null;
    tip.hidden = true;
    tip.textContent = '';
  }
  function highlight(event: Event) {
    if (drag) return;
    const next = (event.target as Element).closest<HTMLElement>('[data-tip]');
    if (next === hover) return;
    clear();
    if (!next?.dataset.tip) return;
    hover = next;
    next.setAttribute('data-hover', '');
    tip.textContent = next.dataset.tip;
    tip.hidden = false;
    const box = next.getBoundingClientRect();
    const outer = panel.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const x = Math.max(5, Math.min(box.left + (box.width - tip.offsetWidth) / 2, width - tip.offsetWidth - 5));
    const below = next.closest('.bar') ? panel.dataset.anchor !== 'above' : box.top > outer.top + outer.height / 2;
    const fitsBelow = outer.bottom + 7 + tip.offsetHeight <= innerHeight;
    const y = (below && fitsBelow) || outer.top < tip.offsetHeight + 10
      ? Math.min(outer.bottom + 6, innerHeight - tip.offsetHeight - 3) : outer.top - tip.offsetHeight - 6;
    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(y)}px`;
  }
  panel.addEventListener('pointerover', highlight);
  panel.addEventListener('focusin', highlight);
  panel.addEventListener('pointerleave', clear);
  panel.addEventListener('focusout', clear);
  panel.addEventListener('pointerdown', e => {
    clear();
    const target = e.target as Element;
    if (!e.isTrusted || e.button !== 0 || !e.isPrimary || target.closest('button,select,input') || !target.closest('.head,.grip')) return;
    e.preventDefault();
    const box = panel.getBoundingClientRect();
    drag = { id: e.pointerId, x: e.clientX - box.left, y: e.clientY - box.top };
    panel.setPointerCapture(e.pointerId);
    panel.classList.add('moving');
  });
  panel.addEventListener('pointermove', e => {
    if (!drag) { highlight(e); return; }
    if (e.pointerId !== drag.id) return;
    e.preventDefault(); e.stopPropagation();
    move(e.clientX - drag.x, e.clientY - drag.y);
  });
  function release() {
    if (drag && panel.hasPointerCapture(drag.id)) panel.releasePointerCapture(drag.id);
    drag = undefined;
    panel.classList.remove('moving');
    clear();
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    panel.addEventListener(name, e => { if (drag?.id === e.pointerId) release(); });
  }
  return { clear, release };
}
