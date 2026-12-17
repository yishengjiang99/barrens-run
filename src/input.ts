/** Keyboard, mouse, and touch. Keys are tracked by event.code and cleared on blur. */

export class Input {
  readonly keys = new Set<string>();
  rmb = false;
  touchForward = 0;
  touchStrafe = 0;
  /** Latched by the Run button. Full-tilt on the stick also sprints. */
  touchRun = false;
  stickSprint = false;
  readonly coarse = navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches;
  lookDx = 0;
  lookDy = 0;
  attackQueued = false;
  jumpQueued = false;
  interactQueued = false;

  private stickId: number | null = null;
  private stickOrigin = { x: 0, y: 0 };
  private lookId: number | null = null;
  private lookLast = { x: 0, y: 0 };
  private lastClient = { x: 0, y: 0, valid: false };

  constructor(private canvas: HTMLCanvasElement) {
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
      this.rmb = false;
      this.touchForward = 0;
      this.touchStrafe = 0;
      this.stickSprint = false;
      this.stickId = null;
      this.lookId = null;
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 2) this.rmb = false;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousemove', (e) => {
      const locked = document.pointerLockElement === canvas;
      let dx = e.movementX;
      let dy = e.movementY;
      if (!locked && (e.buttons & 2) !== 0 && this.lastClient.valid) {
        if (Math.abs(dx) + Math.abs(dy) < 0.5) {
          dx = e.clientX - this.lastClient.x;
          dy = e.clientY - this.lastClient.y;
        }
      }
      this.lastClient = { x: e.clientX, y: e.clientY, valid: true };
      if (locked || (e.buttons & 2) !== 0) {
        this.lookDx += dx;
        this.lookDy += dy;
      }
    });
    window.addEventListener('mousedown', (e) => {
      if (e.button === 2) {
        this.rmb = true;
        this.lastClient = { x: e.clientX, y: e.clientY, valid: true };
        return;
      }
      if (e.button === 0 && (e.target === canvas || document.pointerLockElement === canvas)) {
        this.attackQueued = true;
      }
    });
    this.bindTouch();
  }

  requestLock(): void {
    if (this.coarse) return;
    const lock = this.canvas.requestPointerLock?.bind(this.canvas);
    if (!lock) return;
    try {
      const pending = lock();
      if (pending && typeof (pending as Promise<void>).catch === 'function') {
        void (pending as Promise<void>).catch(() => { /* phones have no pointer lock */ });
      }
    } catch {
      /* phones have no pointer lock */
    }
  }

  toggleRun(): boolean {
    this.touchRun = !this.touchRun;
    return this.touchRun;
  }

  axis(): { forward: number; strafe: number; run: boolean } {
    let forward = this.touchForward;
    let strafe = this.touchStrafe;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) forward += 1;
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

  consumeLook(): { x: number; y: number } {
    const d = { x: this.lookDx, y: this.lookDy };
    this.lookDx = 0;
    this.lookDy = 0;
    return d;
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
      for (const t of e.changedTouches) {
        if (t.identifier !== this.lookId) continue;
        this.lookDx += t.clientX - this.lookLast.x;
        this.lookDy += t.clientY - this.lookLast.y;
        this.lookLast = { x: t.clientX, y: t.clientY };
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
  }
}
