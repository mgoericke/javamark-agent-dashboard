/**
 * Agent Pulse scene: one canvas, one requestAnimationFrame loop, pooled particles.
 *
 * Every session is a glowing core. The files the agent works on orbit it as
 * satellites, tests sit below it. Each new event (a "beat") turns into motion:
 * comets fly from the core to the file being edited, reads stream back into the
 * core, test runs end in a green or red shockwave, tool calls throw sparks,
 * subagents spin off pink moons. The core breathes faster the busier the agent is
 * and dims when it waits or the session has ended.
 *
 * No per-particle allocations, no DOM per particle: positions live in typed arrays.
 */
import type { PulseBeat, PulseSession } from "@/lib/pulse";
import { assignSlots, cellCore, pulseCells, slotAngle, type Rect } from "@/lib/pulse-layout";

const FILE_SLOTS = 10;
const MAX_PARTICLES = 1600;
const MAX_COMETS = 160;
const MAX_WAVES = 64;
const DUST = 60;

export const PULSE_COLORS = {
  prompt: [56, 189, 248],
  claude: [167, 139, 250],
  opencode: [45, 212, 191],
  codex: [125, 211, 252],
  tool: [251, 191, 36],
  subagent: [244, 114, 182],
  file: [52, 211, 153],
  read: [161, 161, 170],
  pass: [74, 222, 128],
  fail: [248, 113, 113],
  warn: [251, 146, 60],
  idle: [113, 113, 122],
} as const;
type RGB = readonly [number, number, number];
const rgba = (c: RGB, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

interface Satellite {
  key: string;
  label: string;
  slot: number;
  /** Smoothed angle (radians, before the cell's slow rotation). */
  angle: number;
  /** 0..1, fades in when added, out when removed. */
  presence: number;
  removed: boolean;
  glow: number;
  color: RGB;
  size: number;
  changed: boolean;
  test?: boolean;
}

interface Cell {
  id: string;
  rect: Rect;
  cx: number;
  cy: number;
  orbit: number;
  core: number;
  color: RGB;
  /** 0..1: recent activity, decays. */
  energy: number;
  /** Breathing phase. */
  phase: number;
  flash: number;
  flashColor: RGB;
  presence: number;
  removed: boolean;
  data: PulseSession;
  sats: Map<string, Satellite>;
  slots: Map<string, number>;
  tests?: Satellite;
}

interface Comet {
  cell: Cell;
  /** Start / end in cell terms: "core", a satellite key, or "edge" (from outside). */
  from: string;
  to: string;
  t: number;
  speed: number;
  color: RGB;
  size: number;
  /** Curvature of the path. */
  bend: number;
  /** Called when it arrives. */
  land?: () => void;
  edgeAngle: number;
}

interface Wave {
  x: number;
  y: number;
  r: number;
  maxR: number;
  life: number;
  color: RGB;
  width: number;
}

export interface SceneOptions {
  reducedMotion: boolean;
}

export class PulseScene {
  private ctx: CanvasRenderingContext2D;
  private cells = new Map<string, Cell>();
  private order: string[] = [];
  private comets: Comet[] = [];
  private waves: Wave[] = [];
  // Particles: struct of arrays.
  private px = new Float32Array(MAX_PARTICLES);
  private py = new Float32Array(MAX_PARTICLES);
  private pvx = new Float32Array(MAX_PARTICLES);
  private pvy = new Float32Array(MAX_PARTICLES);
  private plife = new Float32Array(MAX_PARTICLES);
  private pmax = new Float32Array(MAX_PARTICLES);
  private psize = new Float32Array(MAX_PARTICLES);
  private pcolor: RGB[] = new Array(MAX_PARTICLES).fill(PULSE_COLORS.idle);
  private pnext = 0;
  private dust: { x: number; y: number; vx: number; vy: number; r: number; a: number }[] = [];
  private sprites = new Map<string, HTMLCanvasElement>();
  private raf = 0;
  private last = 0;
  private w = 1;
  private h = 1;
  private area: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private paused = false;
  private ro?: ResizeObserver;

  constructor(
    private canvas: HTMLCanvasElement,
    private opts: SceneOptions,
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas not available");
    this.ctx = ctx;
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    for (let i = 0; i < DUST; i++) {
      this.dust.push({
        x: Math.random(),
        y: Math.random(),
        vx: (Math.random() - 0.5) * 0.004,
        vy: (Math.random() - 0.5) * 0.004 - 0.002,
        r: Math.random() * 1.4 + 0.3,
        a: Math.random() * 0.22 + 0.04,
      });
    }
  }

  start() {
    if (this.raf) return;
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      // Clamp dt: a hidden tab resumes without a jump.
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      if (!this.paused) this.step(dt, now / 1000);
      this.draw(now / 1000);
    };
    this.raf = requestAnimationFrame(loop);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.ro?.disconnect();
  }

  setPaused(p: boolean) {
    this.paused = p;
  }

  setReducedMotion(v: boolean) {
    this.opts.reducedMotion = v;
  }

  /** Area (CSS px) the cells are laid out in; the header and ticker stay free. */
  setArea(area: Rect) {
    this.area = area;
    this.layout();
  }

  private resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = this.canvas.getBoundingClientRect();
    this.w = Math.max(1, width);
    this.h = Math.max(1, height);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.layout();
  }

  private layout() {
    const rects = pulseCells(this.order.length, this.area);
    this.order.forEach((id, i) => {
      const c = this.cells.get(id);
      if (!c) return;
      const g = cellCore(rects[i]);
      c.rect = rects[i];
      Object.assign(c, g);
    });
  }

  /** New snapshot: adds, updates and removes session cells and their satellites. */
  setSessions(sessions: PulseSession[]) {
    const ids = sessions.map((s) => s.id);
    for (const id of [...this.cells.keys()]) if (!ids.includes(id)) this.cells.delete(id);
    this.order = ids;
    for (const s of sessions) {
      let c = this.cells.get(s.id);
      if (!c) {
        c = {
          id: s.id,
          rect: this.area,
          cx: 0,
          cy: 0,
          orbit: 100,
          core: 20,
          color: s.source === "claude-code" ? PULSE_COLORS.claude : PULSE_COLORS[s.source],
          energy: 0.4,
          phase: Math.random() * 6,
          flash: 0,
          flashColor: PULSE_COLORS.claude,
          presence: 0,
          removed: false,
          data: s,
          sats: new Map(),
          slots: new Map(),
        };
        this.cells.set(s.id, c);
      }
      c.data = s;
      this.syncSatellites(c);
    }
    this.layout();
  }

  private syncSatellites(c: Cell) {
    const files = c.data.files.filter((f) => !f.test || f.changes > 0);
    const keys = files.map((f) => f.path);
    c.slots = assignSlots(c.slots, keys, FILE_SLOTS);
    for (const s of c.sats.values()) s.removed = !c.slots.has(s.key);
    const maxChanges = Math.max(1, ...files.map((f) => f.changes + f.reads * 0.3));
    for (const f of files) {
      const slot = c.slots.get(f.path);
      if (slot === undefined) continue;
      const weight = (f.changes + f.reads * 0.3) / maxChanges;
      const changed = f.changes > 0;
      let s = c.sats.get(f.path);
      if (!s) {
        s = {
          key: f.path,
          label: f.name,
          slot,
          angle: slotAngle(slot, FILE_SLOTS),
          presence: 0,
          removed: false,
          glow: 0.6,
          color: changed ? PULSE_COLORS.file : PULSE_COLORS.read,
          size: 4,
          changed,
        };
        c.sats.set(f.path, s);
      }
      s.removed = false;
      s.slot = slot;
      s.label = f.name.length > 34 ? `…${f.name.slice(-33)}` : f.name;
      s.changed = changed;
      s.color = changed ? PULSE_COLORS.file : PULSE_COLORS.read;
      s.size = 3.5 + weight * 5;
    }
    const last = c.data.health.lastTest;
    if (c.data.health.testRuns.length) {
      c.tests ??= { key: "tests", label: "Tests", slot: -1, angle: Math.PI / 2, presence: 0, removed: false, glow: 0.5, color: PULSE_COLORS.idle, size: 7, changed: false, test: true };
      c.tests.color = last?.status === "pass" ? PULSE_COLORS.pass : last?.status === "fail" ? PULSE_COLORS.fail : PULSE_COLORS.idle;
      c.tests.label = last ? `Tests · ${last.status === "pass" ? "green" : last.status === "fail" ? "red" : last.status === "running" ? "running" : "no result"}` : "Tests";
    }
  }

  /** Animates one new event of a session. */
  beat(sessionId: string, b: PulseBeat) {
    const c = this.cells.get(sessionId);
    if (!c || !c.cx) return;
    c.energy = Math.min(1, c.energy + (b.kind === "think" ? 0.08 : 0.22));
    if (this.opts.reducedMotion) {
      c.flash = 0.6;
      c.flashColor = this.beatColor(c, b);
      return;
    }
    const color = this.beatColor(c, b);
    switch (b.kind) {
      case "prompt":
        this.comet(c, "edge", "core", color, 0.9, 5, () => {
          this.flashCore(c, color, 1);
          this.wave(c.cx, c.cy, c.core * 4, color, 2);
        });
        break;
      case "think":
        this.swirl(c, PULSE_COLORS.claude, 5);
        break;
      case "reply":
        this.flashCore(c, c.color, 0.7);
        this.wave(c.cx, c.cy, c.orbit * 0.8, c.color, 1.5);
        break;
      case "subagent": {
        const cm = this.comet(c, "core", "moon", color, 0.55, 6);
        cm.land = () => {
          const p = this.endpoint(cm, "to");
          this.burst(p.x, p.y, color, 14, 110);
        };
        break;
      }
      case "read": {
        const key = b.file && c.sats.has(b.file) ? b.file : undefined;
        if (key) this.comet(c, key, "core", PULSE_COLORS.read, 1.1, 3, () => this.flashCore(c, PULSE_COLORS.read, 0.3));
        else this.burst(c.cx, c.cy, PULSE_COLORS.read, 8, 60);
        break;
      }
      case "file": {
        const key = b.file && c.sats.has(b.file) ? b.file : undefined;
        const size = 4 + Math.min(4, Math.log2(1 + (b.added ?? 0) + (b.removed ?? 0)));
        const land = () => {
          const p = key ? this.satPos(c, c.sats.get(key)!) : { x: c.cx, y: c.cy };
          if (key) c.sats.get(key)!.glow = 1;
          this.burst(p.x, p.y, color, 8 + Math.min(16, (b.added ?? 0) + (b.removed ?? 0)), 90);
          this.wave(p.x, p.y, 36, color, 1.5);
        };
        this.flashCore(c, color, 0.4);
        this.comet(c, "core", key ?? "edge", color, 0.85, size, land);
        break;
      }
      case "test": {
        if (!c.tests) break;
        const t = c.tests;
        if (b.status === "running") {
          this.comet(c, "core", "tests", PULSE_COLORS.tool, 0.7, 5, () => (t.glow = 1));
          break;
        }
        this.comet(c, "core", "tests", color, 0.8, 6, () => {
          const p = this.satPos(c, t);
          t.glow = 1;
          const big = b.status === "fail" ? 1.4 : 1;
          this.wave(p.x, p.y, c.orbit * 0.7 * big, color, 2.5);
          this.burst(p.x, p.y, color, 28, 150);
          if (b.status === "fail") this.flashCore(c, PULSE_COLORS.fail, 1);
        });
        break;
      }
      case "tool":
      default:
        if (b.status === "error") {
          this.burst(c.cx, c.cy, PULSE_COLORS.fail, 16, 120);
          this.wave(c.cx, c.cy, c.core * 3.5, PULSE_COLORS.fail, 2);
        } else {
          this.burst(c.cx, c.cy, color, 7, 90, c.core);
        }
    }
  }

  private beatColor(c: Cell, b: PulseBeat): RGB {
    switch (b.kind) {
      case "prompt":
        return b.status === "error" ? PULSE_COLORS.warn : PULSE_COLORS.prompt;
      case "think":
      case "reply":
        return c.color;
      case "subagent":
        return PULSE_COLORS.subagent;
      case "file":
        return PULSE_COLORS.file;
      case "read":
        return PULSE_COLORS.read;
      case "test":
        return b.status === "pass" ? PULSE_COLORS.pass : b.status === "fail" ? PULSE_COLORS.fail : PULSE_COLORS.idle;
      default:
        return b.status === "error" ? PULSE_COLORS.fail : b.subagent ? PULSE_COLORS.subagent : PULSE_COLORS.tool;
    }
  }

  private flashCore(c: Cell, color: RGB, v: number) {
    c.flash = Math.max(c.flash, v);
    c.flashColor = color;
  }

  private comet(c: Cell, from: string, to: string, color: RGB, speed: number, size: number, land?: () => void): Comet {
    if (this.comets.length >= MAX_COMETS) this.comets.shift();
    const cm: Comet = { cell: c, from, to, t: 0, speed, color, size, land, bend: (Math.random() - 0.5) * 0.9, edgeAngle: -Math.PI / 2 + (Math.random() - 0.5) * 1.6 };
    this.comets.push(cm);
    return cm;
  }

  private wave(x: number, y: number, maxR: number, color: RGB, width: number) {
    if (this.waves.length >= MAX_WAVES) this.waves.shift();
    this.waves.push({ x, y, r: 0, maxR, life: 1, color, width });
  }

  private spawn(x: number, y: number, vx: number, vy: number, life: number, size: number, color: RGB) {
    const i = this.pnext;
    this.pnext = (this.pnext + 1) % MAX_PARTICLES;
    this.px[i] = x;
    this.py[i] = y;
    this.pvx[i] = vx;
    this.pvy[i] = vy;
    this.plife[i] = life;
    this.pmax[i] = life;
    this.psize[i] = size;
    this.pcolor[i] = color;
  }

  private burst(x: number, y: number, color: RGB, n: number, speed: number, startR = 0) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.3 + Math.random() * 0.9);
      this.spawn(x + Math.cos(a) * startR, y + Math.sin(a) * startR, Math.cos(a) * v, Math.sin(a) * v, 0.6 + Math.random() * 0.9, 6 + Math.random() * 10, color);
    }
  }

  private swirl(c: Cell, color: RGB, n: number) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = c.core * (1.3 + Math.random() * 0.8);
      const v = 40 + Math.random() * 40;
      this.spawn(c.cx + Math.cos(a) * r, c.cy + Math.sin(a) * r, -Math.sin(a) * v, Math.cos(a) * v, 0.8 + Math.random() * 0.8, 5 + Math.random() * 6, color);
    }
  }

  private satPos(c: Cell, s: Satellite) {
    // Files keep a fixed place (calm, and clear of the Tests satellite at the bottom).
    const a = s.test ? Math.PI / 2 : s.angle;
    const r = s.test ? c.orbit * 1.08 : c.orbit * (0.92 + 0.08 * ((s.slot % 3) / 2));
    return { x: c.cx + Math.cos(a) * r, y: c.cy + Math.sin(a) * r };
  }

  private endpoint(cm: Comet, which: "from" | "to") {
    const c = cm.cell;
    const key = cm[which];
    if (key === "core") return { x: c.cx, y: c.cy };
    if (key === "edge") {
      const r = Math.hypot(c.rect.w, c.rect.h) * 0.55;
      return { x: c.cx + Math.cos(cm.edgeAngle) * r, y: c.cy + Math.sin(cm.edgeAngle) * r };
    }
    if (key === "moon") {
      const a = cm.edgeAngle + Math.PI;
      return { x: c.cx + Math.cos(a) * c.orbit * 0.6, y: c.cy + Math.sin(a) * c.orbit * 0.6 };
    }
    const s = key === "tests" ? c.tests : c.sats.get(key);
    return s ? this.satPos(c, s) : { x: c.cx, y: c.cy };
  }

  private cometPos(cm: Comet, t: number) {
    const a = this.endpoint(cm, "from");
    const b = this.endpoint(cm, "to");
    const mx = (a.x + b.x) / 2 - (b.y - a.y) * cm.bend;
    const my = (a.y + b.y) / 2 + (b.x - a.x) * cm.bend;
    const u = 1 - t;
    return { x: u * u * a.x + 2 * u * t * mx + t * t * b.x, y: u * u * a.y + 2 * u * t * my + t * t * b.y };
  }

  private step(dt: number, t: number) {
    for (const c of this.cells.values()) {
      const d = c.data;
      const waiting = d.live && d.lastEventAt !== undefined && Date.now() - d.lastEventAt > 60_000;
      // Busy sessions breathe faster; ended ones barely.
      const rate = d.live ? (waiting ? 0.35 : 0.6 + Math.min(1.6, d.callsPerMin / 8) + c.energy) : 0.25;
      c.phase += dt * rate * Math.PI;
      c.energy *= Math.exp(-dt / 4);
      c.flash *= Math.exp(-dt / 0.35);
      c.presence = Math.min(1, c.presence + dt * 1.5);
      for (const [k, s] of c.sats) {
        s.presence = s.removed ? s.presence - dt * 1.2 : Math.min(1, s.presence + dt * 1.5);
        if (s.removed && s.presence <= 0) c.sats.delete(k);
        const target = slotAngle(s.slot, FILE_SLOTS);
        s.angle += (target - s.angle) * Math.min(1, dt * 2);
        s.glow += (0.35 - s.glow) * Math.min(1, dt * 0.8);
      }
      if (c.tests) {
        c.tests.presence = Math.min(1, c.tests.presence + dt * 1.5);
        c.tests.glow += (0.4 - c.tests.glow) * Math.min(1, dt * 0.6);
      }
      // Ambient sparks around active cores.
      if (!this.opts.reducedMotion && d.live && !waiting && Math.random() < dt * (0.5 + c.energy * 4)) {
        this.swirl(c, mix(c.color, [255, 255, 255], 0.2), 1);
      }
    }
    for (let i = this.comets.length - 1; i >= 0; i--) {
      const cm = this.comets[i];
      const prev = this.cometPos(cm, cm.t);
      cm.t += dt * cm.speed;
      const p = this.cometPos(cm, Math.min(1, cm.t));
      // Trail particles.
      const n = 2;
      for (let k = 0; k < n; k++) {
        const f = k / n;
        this.spawn(prev.x + (p.x - prev.x) * f, prev.y + (p.y - prev.y) * f, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, 0.35 + Math.random() * 0.25, cm.size * 1.6, cm.color);
      }
      if (cm.t >= 1) {
        this.comets.splice(i, 1);
        cm.land?.();
      }
    }
    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i];
      w.r += (w.maxR - w.r) * Math.min(1, dt * 3.2);
      w.life -= dt * 0.9;
      if (w.life <= 0) this.waves.splice(i, 1);
    }
    const drag = Math.exp(-dt * 2.2);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this.plife[i] <= 0) continue;
      this.plife[i] -= dt;
      this.pvx[i] *= drag;
      this.pvy[i] *= drag;
      this.px[i] += this.pvx[i] * dt;
      this.py[i] += this.pvy[i] * dt;
    }
    for (const m of this.dust) {
      m.x = (m.x + m.vx * dt + 1) % 1;
      m.y = (m.y + m.vy * dt + 1) % 1;
    }
    void t;
  }

  private sprite(color: RGB): HTMLCanvasElement {
    const key = color.join(",");
    let s = this.sprites.get(key);
    if (s) return s;
    s = document.createElement("canvas");
    s.width = s.height = 64;
    const g = s.getContext("2d")!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.18, rgba(color, 1));
    grad.addColorStop(0.45, rgba(color, 0.32));
    grad.addColorStop(1, rgba(color, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    this.sprites.set(key, s);
    return s;
  }

  private draw(t: number) {
    const g = this.ctx;
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.fillStyle = "#05050a";
    g.fillRect(0, 0, this.w, this.h);

    // Dust.
    g.fillStyle = "rgb(200,200,230)";
    for (const m of this.dust) {
      g.globalAlpha = m.a * (0.6 + 0.4 * Math.sin(t * 0.7 + m.x * 20));
      g.beginPath();
      g.arc(m.x * this.w, m.y * this.h, m.r, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;

    for (const c of this.cells.values()) this.drawCell(g, c, t);

    g.globalCompositeOperation = "lighter";
    for (const w of this.waves) {
      g.strokeStyle = rgba(w.color, Math.max(0, w.life) * 0.7);
      g.lineWidth = w.width;
      g.beginPath();
      g.arc(w.x, w.y, w.r, 0, Math.PI * 2);
      g.stroke();
    }
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const life = this.plife[i];
      if (life <= 0) continue;
      const k = life / this.pmax[i];
      const size = this.psize[i] * (0.4 + 0.6 * k);
      g.globalAlpha = Math.min(1, k * 1.4);
      g.drawImage(this.sprite(this.pcolor[i]), this.px[i] - size / 2, this.py[i] - size / 2, size, size);
    }
    for (const cm of this.comets) {
      const p = this.cometPos(cm, Math.min(1, cm.t));
      const size = cm.size * 5;
      g.globalAlpha = 1;
      g.drawImage(this.sprite(cm.color), p.x - size / 2, p.y - size / 2, size, size);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
  }

  private drawCell(g: CanvasRenderingContext2D, c: Cell, t: number) {
    const d = c.data;
    const waiting = d.live && d.lastEventAt !== undefined && Date.now() - d.lastEventAt > 60_000;
    const alive = d.live && !waiting;
    const base: RGB = d.live ? c.color : mix(c.color, PULSE_COLORS.idle, 0.65);
    const fade = c.presence;

    // Orbit guides.
    g.lineWidth = 1;
    g.strokeStyle = rgba(base, 0.1 * fade);
    g.beginPath();
    g.arc(c.cx, c.cy, c.orbit, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([2, 6]);
    g.strokeStyle = rgba(base, 0.07 * fade);
    g.beginPath();
    g.arc(c.cx, c.cy, c.orbit * 0.6, 0, Math.PI * 2);
    g.stroke();
    g.setLineDash([]);

    // Spokes and satellites.
    const sats = [...c.sats.values(), ...(c.tests ? [c.tests] : [])];
    for (const s of sats) {
      const p = this.satPos(c, s);
      const a = s.presence * fade;
      g.strokeStyle = rgba(s.color, (0.05 + 0.25 * s.glow) * a);
      g.lineWidth = s.changed || s.test ? 1 : 0.75;
      if (!s.changed && !s.test) g.setLineDash([3, 5]);
      g.beginPath();
      g.moveTo(c.cx, c.cy);
      g.lineTo(p.x, p.y);
      g.stroke();
      g.setLineDash([]);
    }
    g.globalCompositeOperation = "lighter";
    for (const s of sats) {
      const p = this.satPos(c, s);
      const a = s.presence * fade;
      const r = s.size * (s.test ? 1 : 1) * (1 + 0.6 * s.glow);
      g.globalAlpha = a * (0.5 + 0.5 * s.glow);
      const sz = r * 7;
      g.drawImage(this.sprite(s.color), p.x - sz / 2, p.y - sz / 2, sz, sz);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
    // Labels.
    g.font = "11px var(--font-geist-mono), ui-monospace, monospace";
    g.textBaseline = "middle";
    for (const s of sats) {
      const p = this.satPos(c, s);
      const a = s.presence * fade;
      const right = p.x >= c.cx - 2;
      g.textAlign = s.test ? "center" : right ? "left" : "right";
      g.fillStyle = s.test ? rgba(s.color, 0.95 * a) : `rgba(228,228,231,${(0.45 + 0.5 * s.glow) * a})`;
      const off = s.size + 10;
      if (s.test) g.fillText(s.label, p.x, p.y + off + 4);
      else g.fillText(s.label, p.x + (right ? off : -off), p.y);
    }

    // Test history ring: one segment per test run, oldest first, clockwise from the top.
    const runs = d.health.testRuns;
    if (runs.length) {
      const R = c.core * 1.9;
      const seg = (Math.PI * 2) / Math.max(runs.length, 6);
      runs.forEach((r, i) => {
        const col = r.status === "pass" ? PULSE_COLORS.pass : r.status === "fail" ? PULSE_COLORS.fail : r.status === "running" ? PULSE_COLORS.tool : PULSE_COLORS.idle;
        g.strokeStyle = rgba(col, (i === runs.length - 1 ? 0.95 : 0.45) * fade);
        g.lineWidth = i === runs.length - 1 ? 4 : 3;
        g.beginPath();
        const a0 = -Math.PI / 2 + i * seg + 0.06;
        g.arc(c.cx, c.cy, R, a0, a0 + seg - 0.12);
        g.stroke();
      });
    }

    // Health ring: loops or test warnings → rotating orange dashes.
    if (d.health.loops || d.health.testWarnings) {
      g.strokeStyle = rgba(PULSE_COLORS.warn, (0.55 + 0.25 * Math.sin(t * 3)) * fade);
      g.lineWidth = 2;
      g.setLineDash([10, 8]);
      g.lineDashOffset = this.opts.reducedMotion ? 0 : -t * 18;
      g.beginPath();
      g.arc(c.cx, c.cy, c.core * 2.45, 0, Math.PI * 2);
      g.stroke();
      g.setLineDash([]);
      g.lineDashOffset = 0;
    }

    // Core: halo, body, flash.
    const breath = this.opts.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(c.phase);
    const energy = alive ? 0.35 + c.energy * 0.65 : waiting ? 0.22 : 0.12;
    const halo = c.core * (2.4 + breath * 0.8 + c.energy * 1.2);
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = fade * (0.25 + energy * 0.5);
    g.drawImage(this.sprite(base), c.cx - halo, c.cy - halo, halo * 2, halo * 2);
    const body = c.core * (1.6 + breath * 0.25);
    g.globalAlpha = fade;
    g.drawImage(this.sprite(mix(base, [255, 255, 255], 0.25)), c.cx - body, c.cy - body, body * 2, body * 2);
    if (c.flash > 0.02) {
      const fr = c.core * (2 + 4 * c.flash);
      g.globalAlpha = c.flash;
      g.drawImage(this.sprite(c.flashColor), c.cx - fr, c.cy - fr, fr * 2, fr * 2);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
    // Solid center, so the core reads as an object even when dim.
    g.fillStyle = rgba(mix(base, [255, 255, 255], alive ? 0.55 : 0.2), 0.9 * fade);
    g.beginPath();
    g.arc(c.cx, c.cy, c.core * 0.42, 0, Math.PI * 2);
    g.fill();
  }
}
