/** Keyboard, mouse, and touch. Keys are tracked by event.code and cleared on blur. */

export class Input {
  readonly keys = new Set<string>();
  lmb = false;
  rmb = false;
  touchForward = 0;
  touchStrafe = 0;
  /** Latched by the Run button. Full-tilt on the stick also sprints. */
  touchRun = false;
  stickSprint = false;
  /** Touch HUD. Turns on for a touch screen, or on the first finger, not from window width. */
  private touchMode = navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches;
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
  /** Pointer-lock mouse look (menu setting). Drag-look stays the default. */
  lockEnabled = false;
  locked = false;
  onLockChange: ((locked: boolean) => void) | null = null;
  /** Host hook: true when a canvas press should capture the pointer instead of selecting. */
  shouldCaptureLock: (() => boolean) | null = null;
  private canvasEl: HTMLCanvasElement | null = null;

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

  get coarse(): boolean {
    return this.touchMode;
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvasEl = canvas;
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvasEl;
      if (!this.locked) {
        this.lmb = false;
        this.rmb = false;
        this.press.clear();
        this.lastClient.valid = false;
      }
      this.onLockChange?.(this.locked);
    });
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
    const swallowMenu = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea')) return;
      e.preventDefault();
    };
    canvas.addEventListener('contextmenu', swallowMenu);
    window.addEventListener('contextmenu', swallowMenu);
    window.addEventListener('mousedown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('#menu, #touch, button, input, a, label')) return;
      this.onMouseDown(e);
    });
    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        this.enableTouch();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('#menu, #touch, button, input, a, label')) return;
      this.onMouseDown(e);
    });
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      if (this.locked) {
        // Locked: client coords freeze; movementX/Y is the real delta.
        this.lookDx += e.movementX;
        this.lookDy += e.movementY;
        this.lookSteers = true;
        return;
      }
      this.noteLook(e.clientX, e.clientY, e.buttons);
    });
    window.addEventListener('mousemove', (e) => {
      if (this.locked) return;
      this.noteLook(e.clientX, e.clientY, e.buttons);
    });
    window.addEventListener('mouseup', (e) => this.onMouseUp(e));
    canvas.addEventListener('wheel', (e) => {
      if (this.coarse) return;
      e.preventDefault();
      this.zoomAcc += e.deltaY;
    }, { passive: false });
    this.bindTouch();
  }

  /** Capture the cursor for mouse-look when the menu setting asks for it. */
  requestLock(): void {
    if (!this.lockEnabled || this.locked || !this.canvasEl) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    try {
      const p = this.canvasEl.requestPointerLock() as unknown as Promise<void> | undefined;
      if (p && typeof p.catch === 'function') p.catch(() => undefined);
    } catch {
      /* Lock is a comfort, not a requirement. */
    }
  }

  releaseLock(): void {
    if (this.locked) document.exitPointerLock();
  }

  private onMouseDown(e: MouseEvent | PointerEvent): void {
    if (e.button !== 0 && e.button !== 2) return;
    if (this.locked) {
      // No cursor while locked: buttons act at the crosshair (screen center).
      // Both pointerdown and the compat mousedown reach here; answer once.
      if (!('pointerId' in e)) return;
      if (e.button === 0) this.lmb = true;
      if (e.button === 2) this.rmb = true;
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2;
      if (e.button === 0) {
        this.selectQueued = { x: cx, y: cy };
        this.onSelect(cx, cy);
      } else {
        this.actQueued = { x: cx, y: cy };
        this.onAct(cx, cy);
      }
      return;
    }
    if (this.shouldCaptureLock?.()) {
      this.requestLock();
      return;
    }
    // A touch screen still has a mouse. Right-drag must steer even then.
    if (this.coarse && e.button !== 2) return;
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

  /**
   * Pointer and mouse both report one drag. The second event shares the
   * same client point, so it adds no extra yaw. `buttons & 2` keeps a
   * right-drag steering even when the right-button down was swallowed.
   */
  private noteLook(x: number, y: number, buttons: number): void {
    const right = (buttons & 2) !== 0;
    const left = (buttons & 1) !== 0;
    if (right) this.rmb = true;
    if (left && !this.coarse) this.lmb = true;
    if (this.coarse && !right && !this.rmb) return;
    if (!this.lastClient.valid) {
      if (left || right || this.lmb || this.rmb) this.lastClient = { x, y, valid: true };
      return;
    }
    if (!left && !right && !this.lmb && !this.rmb) return;
    const dx = x - this.lastClient.x;
    const dy = y - this.lastClient.y;
    this.lastClient = { x, y, valid: true };
    if (dx === 0 && dy === 0) return;
    let dragging = false;
    for (const press of this.press.values()) {
      if (Math.hypot(x - press.x, y - press.y) > 4) press.dragged = true;
      if (press.dragged) dragging = true;
    }
    if (dragging || this.press.size === 0) {
      this.lookDx += dx;
      this.lookDy += dy;
    }
  }

  private onMouseUp(e: MouseEvent): void {
    if (e.button !== 0 && e.button !== 2) return;
    if (e.button === 0) this.lmb = false;
    if (e.button === 2) this.rmb = false;
    if (this.locked) return;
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

  axis(): { forward: number; strafe: number; turn: number; run: boolean; sneak: boolean } {
    let forward = 0;
    let strafe = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp') || (this.lmb && this.rmb)) forward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) forward -= 1;
    // mc4: Q/E strafe. A/D and the arrows turn the body.
    if (this.keys.has('KeyE')) strafe += 1;
    if (this.keys.has('KeyQ')) strafe -= 1;
    const turn = ((this.keys.has('KeyD') || this.keys.has('ArrowRight')) ? 1 : 0)
      - ((this.keys.has('KeyA') || this.keys.has('ArrowLeft')) ? 1 : 0);
    const len = Math.hypot(forward, strafe);
    if (len > 1) {
      forward /= len;
      strafe /= len;
    }
    return {
      forward,
      strafe,
      turn,
      run: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchRun || this.stickSprint,
      sneak: this.keys.has('ControlLeft') || this.keys.has('ControlRight'),
    };
  }

  consumeLook(): { x: number; y: number; steer: boolean } {
    // Any mouse or thumb look turns the body with the camera, the way mc4 does.
    const looking = this.lookDx !== 0 || this.lookDy !== 0;
    const d = { x: this.lookDx, y: this.lookDy, steer: looking || this.rmb || this.lmb || this.lookSteers };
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

  private enableTouch(): void {
    if (this.touchMode) return;
    this.touchMode = true;
    document.body.classList.add('touch');
  }

  private stickRadius(): number {
    const stick = document.getElementById('stick');
    return Math.max(48, (stick?.offsetWidth || 132) * 0.42);
  }

  private placeStick(x: number, y: number): void {
    const stick = document.getElementById('stick');
    if (!stick) return;
    const w = stick.offsetWidth || 132;
    const h = stick.offsetHeight || 132;
    stick.style.left = `${x - w / 2}px`;
    stick.style.top = `${y - h / 2}px`;
    stick.style.bottom = 'auto';
    stick.classList.add('alive');
  }

  private parkStick(): void {
    const stick = document.getElementById('stick');
    if (!stick) return;
    stick.style.left = '';
    stick.style.top = '';
    stick.style.bottom = '';
    stick.classList.remove('alive', 'sprinting');
    const knob = document.getElementById('knob');
    if (knob) knob.style.transform = 'translate(0px, 0px)';
  }

  private setStick(clientX: number, clientY: number): void {
    const dx = clientX - this.stickOrigin.x;
    const dy = clientY - this.stickOrigin.y;
    const max = this.stickRadius();
    const mag = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, mag / max);
    this.touchStrafe = (dx / mag) * k;
    this.touchForward = (-dy / mag) * k;
    this.stickSprint = k >= 0.85;
    const stick = document.getElementById('stick');
    stick?.classList.toggle('sprinting', this.stickSprint);
    const knob = document.getElementById('knob');
    if (knob) {
      const reach = Math.min(max, mag);
      knob.style.transform = `translate(${(dx / mag) * reach}px, ${(dy / mag) * reach}px)`;
    }
  }

  private onUi(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    return !!el?.closest?.('#touch-buttons, button, input, a, #audio-controls, #menu, #mic-note, #hotbar, #inventory, #rotate-prompt');
  }

  private inMoveZone(x: number, y: number): boolean {
    return x < window.innerWidth * 0.48 && y > window.innerHeight * 0.18;
  }

  private bindTouch(): void {
    const jump = document.getElementById('btn-jump');
    const attack = document.getElementById('btn-attack');
    const use = document.getElementById('btn-use');
    const press = (el: HTMLElement | null, flag: 'jumpQueued' | 'attackQueued' | 'interactQueued') => {
      el?.addEventListener('touchstart', (e) => {
        this.enableTouch();
        this[flag] = true;
        e.preventDefault();
      }, { passive: false });
      el?.addEventListener('click', () => { this[flag] = true; });
    };
    press(jump, 'jumpQueued');
    press(attack, 'attackQueued');
    press(use, 'interactQueued');

    window.addEventListener('touchstart', (e) => {
      this.enableTouch();
      if (e.touches.length >= 2) {
        this.lookId = null;
        this.tapStart = null;
        this.pinch(e);
        return;
      }
      const t = e.changedTouches[0];
      if (this.onUi(t.target)) {
        this.tapStart = null;
        return;
      }
      if (this.stickId == null && (this.inMoveZone(t.clientX, t.clientY) || (t.target as HTMLElement | null)?.closest?.('#stick'))) {
        this.stickId = t.identifier;
        this.stickOrigin = { x: t.clientX, y: t.clientY };
        this.placeStick(t.clientX, t.clientY);
        this.setStick(t.clientX, t.clientY);
        e.preventDefault();
        return;
      }
      if (this.lookId == null) {
        this.lookId = t.identifier;
        this.lookLast = { x: t.clientX, y: t.clientY };
        this.tapStart = { id: t.identifier, x: t.clientX, y: t.clientY, t: performance.now() };
        e.preventDefault();
      }
    }, { passive: false });

    window.addEventListener('touchmove', (e) => {
      const lookers = [...e.touches].filter((t) => t.identifier !== this.stickId);
      if (lookers.length >= 2) {
        this.lookId = null;
        this.tapStart = null;
        this.pinch(e);
        for (const t of e.changedTouches) {
          if (t.identifier === this.stickId) this.setStick(t.clientX, t.clientY);
        }
        e.preventDefault();
        return;
      }
      this.pinchDist = 0;
      for (const t of e.changedTouches) {
        if (t.identifier === this.stickId) this.setStick(t.clientX, t.clientY);
        if (t.identifier === this.lookId) {
          const dx = t.clientX - this.lookLast.x;
          const dy = t.clientY - this.lookLast.y;
          this.lookDx += dx;
          this.lookDy += dy;
          this.lookLast = { x: t.clientX, y: t.clientY };
          this.lookSteers = true;
          if (this.tapStart && Math.hypot(t.clientX - this.tapStart.x, t.clientY - this.tapStart.y) > 14) this.tapStart = null;
        }
      }
      if (this.stickId != null || this.lookId != null) e.preventDefault();
    }, { passive: false });

    const endTouch = (e: TouchEvent) => {
      for (const t of e.changedTouches) {
        if (t.identifier === this.stickId) {
          this.stickId = null;
          this.touchForward = 0;
          this.touchStrafe = 0;
          this.stickSprint = false;
          this.parkStick();
        }
        if (t.identifier === this.lookId) this.lookId = null;
      }
      if (e.touches.length < 2) this.pinchDist = 0;
      const start = this.tapStart;
      this.tapStart = null;
      if (!start || e.touches.length > 0) return;
      const t = [...e.changedTouches].find((touch) => touch.identifier === start.id);
      if (!t) return;
      const moved = Math.hypot(t.clientX - start.x, t.clientY - start.y);
      if (moved < 14 && performance.now() - start.t < 400) this.onSelect(t.clientX, t.clientY);
    };
    window.addEventListener('touchend', endTouch);
    window.addEventListener('touchcancel', (e) => {
      this.pinchDist = 0;
      this.tapStart = null;
      endTouch(e);
    });
  }

  private pinch(e: TouchEvent): void {
    const pts = [...e.touches].filter((t) => t.identifier !== this.stickId);
    const pair = pts.length >= 2 ? pts : [...e.touches];
    if (pair.length < 2) return;
    const dist = Math.hypot(pair[0].clientX - pair[1].clientX, pair[0].clientY - pair[1].clientY);
    if (this.pinchDist > 0) this.zoomAcc += (this.pinchDist - dist) * 1.6;
    this.pinchDist = dist;
    e.preventDefault();
  }
}
