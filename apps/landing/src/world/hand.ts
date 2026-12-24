/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Hand on the world: a pointer sways the camera a little, a drag turns it further and lets it spring back. */

const SWAY = { azimuth: 2.6, elevation: 1.6 };
const REACH = { azimuth: 26, elevation: 11 };
/** Degrees per CSS pixel dragged, before the limit is felt. */
const PULL = 0.16;
/** A press that moves less than this, in pixels, is a click. */
const SLOP = 5;
/** A finger that stays down longer than this, in milliseconds, wants something else than a tap. */
const TAP = 300;

export interface HandEvents {
  onMove(): void;
  onClick(x: number, y: number): void;
  /** A short touch, by finger or pen. */
  onTap(x: number, y: number): void;
}

/** Approaches `reach` ever more slowly, so the limit is felt and not hit. */
const soft = (value: number, reach: number): number => reach * Math.tanh(value / reach);

export class Hand {
  /** Eased pointer in -1..1, as levels see it. */
  readonly pointer = { x: 0, y: 0 };
  /** Last pointer place in CSS pixels, null when there is none to hover with. */
  place: { x: number; y: number } | null = null;
  dragging = false;
  private readonly aim = { x: 0, y: 0 };
  private readonly turn = { azimuth: 0, elevation: 0 };
  private readonly speed = { azimuth: 0, elevation: 0 };
  private press: { id: number; x: number; y: number; azimuth: number; elevation: number; moved: boolean; since: number } | null = null;
  private moved = Number.NEGATIVE_INFINITY;
  private readonly listening = new AbortController();

  /** `surfaces` are the elements a press may start on; links, buttons and text keep theirs. */
  constructor(private readonly canvas: HTMLCanvasElement, surfaces: readonly EventTarget[], private readonly events: HandEvents) {
    const options = { passive: true, signal: this.listening.signal } as const;
    canvas.style.touchAction = 'pan-y pinch-zoom';
    addEventListener('pointermove', (event) => this.move(event), options);
    addEventListener('pointerdown', (event) => {
      // A second finger means pinching, and then the first one was no tap either.
      if (!event.isPrimary) return this.letGo();
      if (event.button !== 0 || !event.target || !surfaces.includes(event.target)) return;
      this.press = { id: event.pointerId, x: event.clientX, y: event.clientY, ...this.turn, moved: false, since: event.timeStamp };
    }, options);
    addEventListener('pointerup', (event) => this.release(event, true), options);
    addEventListener('pointercancel', (event) => this.release(event, false), options);
    document.documentElement.addEventListener('pointerleave', (event) => {
      if (event.pointerType !== 'mouse') return;
      this.place = null;
      this.moved = performance.now();
      events.onMove();
    }, options);
  }

  /** Milliseconds since the pointer last moved. */
  calm(now: number): number {
    return this.dragging ? 0 : now - this.moved;
  }

  /** Degrees to add to the camera's azimuth and elevation. */
  get orbit(): { azimuth: number; elevation: number } {
    return {
      azimuth: this.pointer.x * SWAY.azimuth + soft(this.turn.azimuth, REACH.azimuth),
      elevation: this.pointer.y * SWAY.elevation + soft(this.turn.elevation, REACH.elevation),
    };
  }

  /** Moves everything on by dt seconds. `rest` lets go of the sway so the camera can settle. */
  step(dt: number, rest: boolean): boolean {
    const ease = 1 - Math.exp(-dt * (rest ? 3.2 : 5));
    const [x, y] = rest ? [0, 0] : [this.aim.x, this.aim.y];
    this.pointer.x += (x - this.pointer.x) * ease;
    this.pointer.y += (y - this.pointer.y) * ease;
    let busy = Math.abs(x - this.pointer.x) + Math.abs(y - this.pointer.y) > 2e-4;
    if (!busy) Object.assign(this.pointer, { x, y });
    if (!this.dragging) {
      for (const axis of ['azimuth', 'elevation'] as const) {
        // Critically damped, solved exactly so a slow frame cannot make it overshoot.
        const omega = 4.2;
        const pull = this.speed[axis] + omega * this.turn[axis];
        const fade = Math.exp(-omega * dt);
        const next = (this.turn[axis] + pull * dt) * fade;
        this.speed[axis] = (this.speed[axis] - omega * pull * dt) * fade;
        this.turn[axis] = Math.abs(next) < 1e-3 && Math.abs(this.speed[axis]) < 1e-2 ? 0 : next;
        busy ||= this.turn[axis] !== 0;
      }
    }
    return busy || this.dragging;
  }

  private move(event: PointerEvent): void {
    const box = this.canvas.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    this.moved = performance.now();
    if (event.pointerType === 'mouse') {
      this.place = { x, y };
      this.aim.x = Math.min(1, Math.max(-1, (x / box.width) * 2 - 1));
      this.aim.y = Math.min(1, Math.max(-1, (y / box.height) * 2 - 1));
    }
    const { press } = this;
    if (press && press.id === event.pointerId) {
      const [dx, dy] = [event.clientX - press.x, event.clientY - press.y];
      if (!press.moved && Math.hypot(dx, dy) > SLOP) {
        press.moved = true;
        // A finger that starts up or down scrolls the page. The browser says so only a few moves later, by a cancel.
        if (event.pointerType !== 'touch' || Math.abs(dx) > Math.abs(dy)) {
          this.dragging = true;
          this.canvas.dataset.dragging = 'true';
        }
      }
      if (this.dragging) {
        this.turn.azimuth = press.azimuth - dx * PULL;
        this.turn.elevation = press.elevation + dy * PULL * 0.7;
        this.speed.azimuth = this.speed.elevation = 0;
      }
    }
    this.events.onMove();
  }

  private release(event: PointerEvent, done: boolean): void {
    const { press } = this;
    if (!press || press.id !== event.pointerId) return;
    this.letGo();
    const box = this.canvas.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    if (done && !press.moved && !getSelection()?.toString()) {
      if (event.pointerType === 'mouse') this.events.onClick(x, y);
      else if (event.timeStamp - press.since < TAP) this.events.onTap(x, y);
    }
    this.events.onMove();
  }

  private letGo(): void {
    this.press = null;
    this.dragging = false;
    delete this.canvas.dataset.dragging;
    this.moved = performance.now();
  }

  dispose(): void {
    this.listening.abort();
    this.canvas.style.touchAction = '';
  }
}
