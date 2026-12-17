/** Keyboard, mouse, and touch. Keys are tracked by event.code and cleared on blur. */

export class Input {
  readonly keys = new Set<string>();
  lmb = false;
  rmb = false;
  touchForward = 0;
  touchStrafe = 0;
  /** Latched by the Run button. Full-tilt on the stick also sprints. */
  touchRun = false;
  /** Right-side drag turns the body. Free-look leaves facing alone. */
  touchSteer = true;
  stickSprint = false;
  readonly coarse = navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches;
  lookDx = 0;
  lookDy = 0;
  attackQueued = false;
  jumpQueued = false;
  interactQueued = false;
  /** Left tap, under the drag threshold. Screen position for the ray. */
  selectQueued: { x: number; y: number } | null = null;
  /** Right tap, under the drag threshold. */
  actQueued: { x: number; y: number } | null = null;
  onSelect: (x: number, y: number) => void = () => {};
  onAct: (x: number, y: number) => void = () => {};

  private stickId: number | null = null;
  private stickOrigin = { x: 0, y: 0 };
  private lookId: number | null = null;
  private lookLast = { x: 0, y: 0 };
  private lastClient = { x: 0, y: 0, valid: false };
  private zoomAcc = 0;
  private lookSteers = false;
  private pinchDist = 0;
  private tapStart: { id: number; x: number; y: number; t: number } | null = null;
  private press = new Map<number, { x: number; y: number; dragged: boolean; suppress: boolean }>();

  constructor(canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      this.keys.add(e.code);
      if (e.repeat) return;
      if (e.code === 'Space') this.jumpQueued = true;
      if (e.code === 'KeyF') this.interactQueued = true;
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.lmb = false;
      this.rmb = false;
      this.touchForward = 0;
      this.touchStrafe = 0;
      this.stickSprint = false;
      this.stickId = null;
      this.lookId = null;
      this.press.clear();
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousedown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('#menu, #touch, button, input, a, label')) return;
      this.onMouseDown(e);
    });
    window.addEventListener('mousemove', (e) => this.onMouseMove(e));
    window.addEventListener('mouseup', (e) => this.onMouseUp(e));
    canvas.addEventListener('wheel', (e) => {
      if (this.coarse) return;
      e.preventDefault();
      this.zoomAcc += e.deltaY;
    }, { passive: false });
    this.bindTouch();
  }

  /** Desktop no longer captures the cursor. Touch never could. */
  requestLock(): void {}

  private onMouseDown(e: MouseEvent): void {
    if (this.coarse || (e.button !== 0 && e.button !== 2)) return;
    if (e.button === 0) this.lmb = true;
    if (e.button === 2) this.rmb = true;
    const otherDown = e.button === 0 ? this.press.has(2) : this.press.has(0);
    if (otherDown) {
      const other = this.press.get(e.button === 0 ? 2 : 0);
      if (other) other.suppress = true;
    }
    this.press.set(e.button, {
      x: e.clientX,
      y: e.clientY,
      dragged: otherDown,
      suppress: otherDown,
    });
    this.lastClient = { x: e.clientX, y: e.clientY, valid: true };
  }

  private onMouseMove(e: MouseEvent): void {
    if (this.coarse || !this.lastClient.valid || (!this.lmb && !this.rmb)) return;
    const dx = e.clientX - this.lastClient.x;
    const dy = e.clientY - this.lastClient.y;
    this.lastClient = { x: e.clientX, y: e.clientY, valid: true };
    let dragging = false;
    for (const press of this.press.values()) {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press.dragged = true;
      if (press.dragged) dragging = true;
    }
    if (dragging) {
      this.lookDx += dx;
      this.lookDy += dy;
    }
  }

  private onMouseUp(e: MouseEvent): void {
    if (e.button !== 0 && e.button !== 2) return;
    if (e.button === 0) this.lmb = false;
    if (e.button === 2) this.rmb = false;
    const press = this.press.get(e.button);
    this.press.delete(e.button);
    if (this.coarse || !press || press.dragged || press.suppress) return;
    const at = { x: e.clientX, y: e.clientY };
    if (e.button === 0) {
      this.selectQueued = at;
      this.onSelect(at.x, at.y);
    } else {
      this.actQueued = at;
      this.onAct(at.x, at.y);
    }
  }

  toggleRun(): boolean {
    this.touchRun = !this.touchRun;
    return this.touchRun;
  }

  toggleSteer(): boolean {
    this.touchSteer = !this.touchSteer;
    return this.touchSteer;
  }

  axis(): { forward: number; strafe: number; run: boolean } {
    let forward = 0;
    let strafe = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp') || (this.lmb && this.rmb)) forward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) strafe += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) strafe -= 1;
    const len = Math.hypot(forward, strafe);
    if (len > 1) {
      forward /= len;
      strafe /= len;
    }
    return {
      forward,
      strafe,
      run: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchRun || this.stickSprint,
    };
  }

  consumeLook(): { x: number; y: number; steer: boolean } {
    const d = { x: this.lookDx, y: this.lookDy, steer: this.rmb || this.lookSteers };
    this.lookDx = 0;
    this.lookDy = 0;
    this.lookSteers = false;
    return d;
  }

  consumeZoom(): number {
    const z = this.zoomAcc;
    this.zoomAcc = 0;
    return z;
  }

  private bindTouch(): void {
    const stick = document.getElementById('stick');
    const look = document.getElementById('lookpad');
    const jump = document.getElementById('btn-jump');
    const attack = document.getElementById('btn-attack');
    const use = document.getElementById('btn-use');
    if (!stick || !look) return;

    const setStick = (clientX: number, clientY: number) => {
      const dx = clientX - this.stickOrigin.x;
      const dy = clientY - this.stickOrigin.y;
      const max = 54;
      const mag = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, mag / max);
      this.touchStrafe = (dx / mag) * k;
      this.touchForward = (-dy / mag) * k;
      this.stickSprint = k >= 0.75;
      const knob = document.getElementById('knob');
      if (knob) {
        const ox = (dx / mag) * k * 28;
        const oy = (dy / mag) * k * 28;
        knob.style.transform = `translate(${ox}px, ${oy}px)`;
      }
    };

    stick.addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      this.stickId = t.identifier;
      const rect = stick.getBoundingClientRect();
      this.stickOrigin = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      setStick(t.clientX, t.clientY);
      e.preventDefault();
    }, { passive: false });
    stick.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier === this.stickId) setStick(t.clientX, t.clientY);
      }
      e.preventDefault();
    }, { passive: false });
    const endStick = (e: TouchEvent) => {
      for (const t of e.changedTouches) {
        if (t.identifier === this.stickId) {
          this.stickId = null;
          this.touchForward = 0;
          this.touchStrafe = 0;
          this.stickSprint = false;
          const knob = document.getElementById('knob');
          if (knob) knob.style.transform = 'translate(0px, 0px)';
        }
      }
    };
    stick.addEventListener('touchend', endStick);
    stick.addEventListener('touchcancel', endStick);

    look.addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      this.lookId = t.identifier;
      this.lookLast = { x: t.clientX, y: t.clientY };
      e.preventDefault();
    }, { passive: false });
    look.addEventListener('touchmove', (e) => {
      if (e.touches.length >= 2) return;
      for (const t of e.changedTouches) {
        if (t.identifier !== this.lookId) continue;
        this.lookDx += t.clientX - this.lookLast.x;
        this.lookDy += t.clientY - this.lookLast.y;
        this.lookLast = { x: t.clientX, y: t.clientY };
        if (this.touchSteer) this.lookSteers = true;
      }
      e.preventDefault();
    }, { passive: false });
    const endLook = (e: TouchEvent) => {
      for (const t of e.changedTouches) {
        if (t.identifier === this.lookId) this.lookId = null;
      }
    };
    look.addEventListener('touchend', endLook);
    look.addEventListener('touchcancel', endLook);

    jump?.addEventListener('touchstart', (e) => {
      this.jumpQueued = true;
      e.preventDefault();
    }, { passive: false });
    attack?.addEventListener('touchstart', (e) => {
      this.attackQueued = true;
      e.preventDefault();
    }, { passive: false });
    use?.addEventListener('touchstart', (e) => {
      this.interactQueued = true;
      e.preventDefault();
    }, { passive: false });
    jump?.addEventListener('click', () => { this.jumpQueued = true; });
    attack?.addEventListener('click', () => { this.attackQueued = true; });
    use?.addEventListener('click', () => { this.interactQueued = true; });
    this.bindPinchAndTap();
  }

  private bindPinchAndTap(): void {
    const track = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        this.pinchDist = 0;
        return;
      }
      const a = e.touches[0];
      const b = e.touches[1];
      const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (this.pinchDist > 0) this.zoomAcc += (this.pinchDist - dist) * 1.6;
      this.pinchDist = dist;
      this.tapStart = null;
      e.preventDefault();
    };
    window.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) {
        const t = e.touches[0];
        const el = t.target as HTMLElement | null;
        if (el?.closest?.('#stick, #touch-buttons, button, input, a')) this.tapStart = null;
        else this.tapStart = { id: t.identifier, x: t.clientX, y: t.clientY, t: performance.now() };
      } else {
        this.tapStart = null;
      }
      track(e);
    }, { passive: false });
    window.addEventListener('touchmove', (e) => track(e), { passive: false });
    window.addEventListener('touchend', (e) => {
      track(e);
      const start = this.tapStart;
      this.tapStart = null;
      if (!start || e.touches.length > 0) return;
      const t = [...e.changedTouches].find((touch) => touch.identifier === start.id);
      if (!t) return;
      const moved = Math.hypot(t.clientX - start.x, t.clientY - start.y);
      if (moved < 14 && performance.now() - start.t < 400) this.onSelect(t.clientX, t.clientY);
    });
    window.addEventListener('touchcancel', () => {
      this.pinchDist = 0;
      this.tapStart = null;
    });
  }
}
