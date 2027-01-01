/** Phone landscape play: rotate prompt, visual viewport, orientation lock. */

export interface ViewportGuess {
  width: number;
  height: number;
  coarse: boolean;
}

export function isPhonePortrait(view: ViewportGuess): boolean {
  if (!view.coarse) return false;
  if (view.height <= view.width) return false;
  return Math.min(view.width, view.height) <= 500;
}

export function viewportSize(view: {
  innerWidth: number;
  innerHeight: number;
  visualWidth?: number;
  visualHeight?: number;
}): { width: number; height: number } {
  const width = Math.max(1, Math.round(view.visualWidth || view.innerWidth));
  const height = Math.max(1, Math.round(view.visualHeight || view.innerHeight));
  return { width, height };
}

export function currentViewport(): { width: number; height: number } {
  const vv = window.visualViewport;
  return viewportSize({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    visualWidth: vv?.width,
    visualHeight: vv?.height,
  });
}

export async function lockLandscape(): Promise<void> {
  const root = document.documentElement;
  try {
    if (!document.fullscreenElement && root.requestFullscreen) {
      await root.requestFullscreen();
    }
  } catch {
    /* Fullscreen is optional. iOS Safari and some in-app browsers refuse it. */
  }
  const orientation = screen.orientation as ScreenOrientation & {
    lock?: (mode: string) => Promise<void>;
  };
  try {
    await orientation.lock?.('landscape');
  } catch {
    /* Android Chrome can lock after a gesture. iOS Safari cannot. */
  }
}

export function bindLandscapeShell(): void {
  const prompt = document.getElementById('rotate-prompt');
  const sync = () => {
    const coarse = document.body.classList.contains('touch')
      || navigator.maxTouchPoints > 0
      || window.matchMedia('(pointer: coarse)').matches;
    const portrait = isPhonePortrait({
      width: window.innerWidth,
      height: window.innerHeight,
      coarse,
    });
    document.body.classList.toggle('phone-portrait', portrait);
    if (prompt) prompt.hidden = !portrait;
    const size = currentViewport();
    document.documentElement.style.setProperty('--app-width', `${size.width}px`);
    document.documentElement.style.setProperty('--app-height', `${size.height}px`);
  };
  sync();
  window.addEventListener('resize', sync);
  window.addEventListener('orientationchange', sync);
  window.visualViewport?.addEventListener('resize', sync);
  window.visualViewport?.addEventListener('scroll', sync);
}
