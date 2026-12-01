import type { TaskPlacement } from './types';

export interface DragRow { id: string; node: HTMLElement }
export interface DragDestination {
  index: number;
  node: HTMLElement;
  items: HTMLElement;
  rows: readonly DragRow[];
}
type DropTarget = TaskPlacement | { groupIndex: number; placement?: TaskPlacement };

function contains(rect: DOMRect, x: number, y: number): boolean {
  return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function midpoint(row: DragRow): number {
  const box = row.node.getBoundingClientRect();
  return box.top + box.height / 2;
}

/** One pointer gesture. Every exit path removes listeners and transient DOM. */
export class TaskDrag {
  private readonly doc: Document;
  private readonly win: Window | null;
  private readonly pointerId: number;
  private readonly startX: number;
  private readonly startY: number;
  private readonly grabX: number;
  private readonly grabY: number;
  private x: number;
  private y: number;
  private dragging = false;
  private done = false;
  private raf: number | null = null;
  private placeholder: HTMLElement | null = null;
  private readonly group: HTMLElement | null;
  private readonly nextSibling: ChildNode | null;
  private readonly originalStyle: string | null;
  private sourceRect: DOMRect | null = null;
  private readonly origin: number;
  private readonly neighbours: readonly DragRow[];
  private slot = 0;
  private destinations: readonly DragDestination[] = [];
  private destination: DragDestination | undefined;
  private target: DropTarget | null = null;

  constructor(
    private readonly handle: HTMLButtonElement,
    private readonly source: DragRow,
    rows: readonly DragRow[],
    private readonly scrollHost: HTMLElement,
    event: PointerEvent,
    private readonly onDrop: (target: DropTarget) => void,
    private readonly onEnd: () => void,
    private readonly getDestinations: () => readonly DragDestination[] = () => [],
  ) {
    this.group = source.node.parentElement;
    this.nextSibling = source.node.nextSibling;
    this.originalStyle = source.node.getAttribute('style');
    this.origin = this.slot = rows.findIndex(row => row.id === source.id);
    this.neighbours = rows.filter(row => row.id !== source.id);
    this.doc = handle.ownerDocument;
    this.win = this.doc.defaultView;
    this.pointerId = event.pointerId;
    this.startX = this.x = event.clientX;
    this.startY = this.y = event.clientY;
    const grabbedRect = source.node.getBoundingClientRect();
    this.grabX = event.clientX - grabbedRect.left;
    this.grabY = event.clientY - grabbedRect.top;
    this.doc.addEventListener('pointermove', this.onMove, { capture: true, passive: false });
    this.doc.addEventListener('pointerup', this.onUp, true);
    this.doc.addEventListener('pointercancel', this.onCancelPointer, true);
    this.doc.addEventListener('keydown', this.onKey, true);
    this.handle.addEventListener('lostpointercapture', this.onLostCapture);
    this.win?.addEventListener('blur', this.onBlur);
    try { this.handle.setPointerCapture?.(this.pointerId); } catch { /* Pointer capture is unavailable on some platforms. */ }
  }

  cancel(): void {
    if (this.done) return;
    this.done = true;
    this.doc.removeEventListener('pointermove', this.onMove, true);
    this.doc.removeEventListener('pointerup', this.onUp, true);
    this.doc.removeEventListener('pointercancel', this.onCancelPointer, true);
    this.doc.removeEventListener('keydown', this.onKey, true);
    this.handle.removeEventListener('lostpointercapture', this.onLostCapture);
    this.win?.removeEventListener('blur', this.onBlur);
    if (this.raf !== null) this.win?.cancelAnimationFrame(this.raf);
    this.raf = null;
    this.restorePreview();
    this.destination?.node.classList.remove('zadachi-drop-target');
    try { if (this.handle.hasPointerCapture?.(this.pointerId)) this.handle.releasePointerCapture(this.pointerId); } catch { /* Already released. */ }
    this.onEnd();
  }

  private readonly onMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId || this.done) return;
    this.x = event.clientX;
    this.y = event.clientY;
    if (!this.dragging && Math.hypot(this.x - this.startX, this.y - this.startY) < 6) return;
    if (!this.dragging) {
      this.dragging = true;
      this.startPreview();
    }
    if (event.cancelable) event.preventDefault();
    this.updateTarget();
    this.scheduleScroll();
  };

  private readonly onUp = (event: PointerEvent): void => {
    if (event.pointerId !== this.pointerId || this.done) return;
    if (this.dragging && (event.clientX !== this.x || event.clientY !== this.y)) {
      this.x = event.clientX;
      this.y = event.clientY;
      this.updateTarget();
    }
    const target = this.dragging ? this.target : null;
    this.cancel();
    if (target) this.onDrop(target);
  };

  private readonly onCancelPointer = (event: PointerEvent): void => { if (event.pointerId === this.pointerId) this.cancel(); };
  private readonly onLostCapture = (event: PointerEvent): void => { if (event.pointerId === this.pointerId) this.cancel(); };
  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') { event.preventDefault(); this.cancel(); }
  };
  private readonly onBlur = (): void => this.cancel();

  private startPreview(): void {
    if (!this.group) return;
    const node = this.source.node;
    this.sourceRect = node.getBoundingClientRect();
    const gap = createDiv({ cls: 'zadachi-drag-placeholder', attr: { 'aria-hidden': 'true' } });
    gap.setCssStyles({ height: `${this.sourceRect.height}px` });
    this.group.insertBefore(gap, node);
    this.placeholder = gap;
    this.scrollHost.classList.add('zadachi-drag-active');
    node.classList.add('is-dragging');
    node.style.removeProperty('transform');
    node.setCssStyles({
      top: `${this.sourceRect.top}px`, left: `${this.sourceRect.left}px`,
      width: `${this.sourceRect.width}px`, height: `${this.sourceRect.height}px`,
    });
    this.destinations = this.getDestinations();
  }

  private restorePreview(): void {
    const node = this.source.node;
    if (this.placeholder && this.group) {
      const focused = this.doc.activeElement === this.handle;
      // Restore before the view applies the persisted order, including failed/cancelled drops.
      if (this.nextSibling?.parentNode === this.group) this.group.insertBefore(node, this.nextSibling);
      else this.group.appendChild(node);
      this.placeholder.remove();
      node.classList.remove('is-dragging');
      if (this.originalStyle === null) node.removeAttribute('style');
      else node.setAttribute('style', this.originalStyle);
      this.scrollHost.classList.remove('zadachi-drag-active');
      if (focused) this.handle.focus({ preventScroll: true });
    }
    this.placeholder = null;
  }

  private placeSlot(index: number): void {
    if (!this.group || !this.placeholder) return;
    if (this.placeholder.parentElement === this.group && index === this.slot) return;
    const before = this.neighbours[index]?.node ?? null;
    this.group.insertBefore(this.placeholder, before);
    this.slot = index;
    this.target = index === this.origin ? null : index < this.origin
      ? { anchorId: this.neighbours[index].id, direction: 'up' }
      : { anchorId: this.neighbours[index - 1].id, direction: 'down' };
  }

  private placeInDestination(destination: DragDestination, placeholder: HTMLElement): void {
    if (placeholder.parentElement === destination.items && contains(placeholder.getBoundingClientRect(), this.x, this.y)) return;
    const before = destination.rows.find(row => this.y < midpoint(row));
    const last = destination.rows[destination.rows.length - 1];
    if (destination.items.hidden) placeholder.remove();
    else destination.items.insertBefore(placeholder, before?.node ?? null);
    const placement: TaskPlacement | undefined = before ? { anchorId: before.id, direction: 'up' }
      : last ? { anchorId: last.id, direction: 'down' } : undefined;
    this.target = { groupIndex: destination.index, placement };
  }

  private updateTarget(): void {
    if (!this.placeholder || !this.sourceRect) return;
    const node = this.source.node;
    // Obsidian panes can establish a containing block for fixed descendants.
    // Measure its real origin instead of treating viewport coordinates as local ones.
    node.style.removeProperty('--zadachi-drag-offset');
    const fixedRect = node.getBoundingClientRect();
    node.setCssProps({ '--zadachi-drag-offset': `translate3d(${this.x - this.grabX - fixedRect.left}px, ${this.y - this.grabY - fixedRect.top}px, 0)` });
    const insidePanel = contains(this.scrollHost.getBoundingClientRect(), this.x, this.y);
    const destination = insidePanel ? this.destinations.find(group => contains(group.node.getBoundingClientRect(), this.x, this.y)) : undefined;
    if (destination !== this.destination) {
      this.destination?.node.classList.remove('zadachi-drop-target');
      destination?.node.classList.add('zadachi-drop-target');
      this.destination = destination;
    }
    if (destination) {
      this.placeInDestination(destination, this.placeholder);
      return;
    }
    if (!insidePanel || !this.group || !contains(this.group.getBoundingClientRect(), this.x, this.y)) {
      this.placeSlot(this.origin);
      return;
    }
    const others = this.neighbours;
    if (this.placeholder.parentElement !== this.group) {
      const before = others.findIndex(row => this.y < midpoint(row));
      this.placeSlot(before < 0 ? others.length : before);
      return;
    }
    const top = this.y - this.grabY;
    const bottom = top + this.sourceRect.height;
    // Swap when the leading edge reaches the neighbour's middle, not its far edge.
    // A small overlap prevents repeated swaps when the pointer rests at the boundary.
    const overlap = 3;
    let index = this.slot;
    if (index > 0 && top < midpoint(others[index - 1]) - overlap) {
      while (index > 0 && top < midpoint(others[index - 1]) - overlap) index--;
    } else if (index < others.length && bottom > midpoint(others[index]) + overlap) {
      while (index < others.length && bottom > midpoint(others[index]) + overlap) index++;
    }
    if (index !== this.slot) this.placeSlot(index);
  }

  private scheduleScroll(): void {
    if (!this.win || this.raf !== null) return;
    const rect = this.scrollHost.getBoundingClientRect();
    if (this.x < rect.left || this.x > rect.right || this.y < rect.top || this.y > rect.bottom) return;
    const velocity = this.y < rect.top + 40 ? -Math.ceil((rect.top + 40 - this.y) / 4)
      : this.y > rect.bottom - 40 ? Math.ceil((this.y - rect.bottom + 40) / 4) : 0;
    if (!velocity) return;
    this.raf = this.win.requestAnimationFrame(() => {
      this.raf = null;
      if (this.done) return;
      const before = this.scrollHost.scrollTop;
      this.scrollHost.scrollTop += velocity;
      this.updateTarget();
      if (this.scrollHost.scrollTop !== before) this.scheduleScroll();
    });
  }
}
