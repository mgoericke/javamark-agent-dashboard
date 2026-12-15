/**
 * Geometry of the Agent Pulse screen, shared by the canvas scene and the HTML overlay
 * so labels and glowing cores line up.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Splits the area into one cell per session: 1 → full, 2 → side by side (or stacked when tall), up to 6 → grid. */
export function pulseCells(n: number, area: Rect): Rect[] {
  if (n <= 0) return [];
  const landscape = area.w >= area.h;
  let cols: number;
  if (n === 1) cols = 1;
  else if (n === 2) cols = landscape ? 2 : 1;
  else if (n <= 4) cols = 2;
  else cols = landscape ? 3 : 2;
  const rows = Math.ceil(n / cols);
  const w = area.w / cols;
  const h = area.h / rows;
  const out: Rect[] = [];
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols);
    // Center an incomplete last row.
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const offset = ((cols - inRow) * w) / 2;
    out.push({ x: area.x + offset + (i % cols) * w, y: area.y + r * h, w, h });
  }
  return out;
}

/** Center and orbit radius of the session core inside a cell (the HUD card sits top left). */
export function cellCore(cell: Rect): { cx: number; cy: number; orbit: number; core: number } {
  const cx = cell.x + cell.w * 0.5;
  const cy = cell.y + cell.h * 0.54;
  const orbit = Math.max(60, Math.min(cell.w * 0.34, cell.h * 0.33));
  return { cx, cy, orbit, core: Math.max(14, orbit * 0.17) };
}

/**
 * Keeps satellites in stable slots: a file keeps its slot while it stays in the list,
 * new files take free slots in `spreadOrder`, so a few files spread out evenly.
 * (The Tests satellite always sits at the bottom, outside these slots.)
 */
export function assignSlots(previous: ReadonlyMap<string, number>, keys: readonly string[], slots: number): Map<string, number> {
  const out = new Map<string, number>();
  const used = new Set<number>();
  for (const k of keys) {
    const s = previous.get(k);
    if (s !== undefined && s < slots && !used.has(s)) {
      out.set(k, s);
      used.add(s);
    }
  }
  const order = spreadOrder(slots);
  for (const k of keys) {
    if (out.has(k)) continue;
    const free = order.find((s) => !used.has(s));
    if (free === undefined) break;
    out.set(k, free);
    used.add(free);
  }
  return out;
}

/** Van der Corput radical inverse (base 2): 0, ½, ¼, ¾, ⅛ … */
const vdc = (k: number) => {
  let v = 0;
  for (let f = 0.5; k; k >>= 1, f /= 2) if (k & 1) v += f;
  return v;
};

/** Slot order that starts at the top of the circle and keeps each new slot far from the taken ones. */
export function spreadOrder(n: number): number[] {
  const order: number[] = [];
  const taken = new Set<number>();
  for (let k = 0; order.length < n && k < n * 8; k++) {
    const s = Math.floor(((0.5 + vdc(k)) % 1) * n);
    if (!taken.has(s)) {
      taken.add(s);
      order.push(s);
    }
  }
  for (let s = 0; s < n; s++) if (!taken.has(s)) order.push(s);
  return order;
}

/**
 * Angle of a file slot. Slots spread clockwise over the circle and leave a gap at the
 * bottom (π/2) for the Tests satellite; the middle slot sits at the top.
 */
export function slotAngle(slot: number, slots: number): number {
  const gap = Math.PI / 3;
  const span = Math.PI * 2 - gap;
  return Math.PI / 2 + gap / 2 + ((slot + 0.5) / slots) * span;
}
