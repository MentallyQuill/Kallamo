import { useLayoutEffect, useRef } from 'react';

// brave/brave-browser#59940: a fresh Android tab can include the 63px
// bottom toolbar in every viewport metric. In portrait the top controls
// alone consume roughly 90–105px, both toolbars together about 155–170px.
function toolbarOverlap(viewport: VisualViewport) {
  const chromeHeight = window.screen.height - viewport.height;
  return viewport.height > viewport.width && chromeHeight >= 0 && chromeHeight < 130
    && window.matchMedia('(display-mode: browser)').matches ? 64 : 0;
}

export function useVisibleViewport<T extends HTMLElement>() {
  const shell = useRef<T>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const element = shell.current;
    if (!viewport || !element) return;
    const { brave } = navigator as Navigator & { brave?: { isBrave: () => Promise<boolean> } };
    let braveAndroid = /Android/i.test(navigator.userAgent) && typeof brave?.isBrave === 'function';
    // Some mobile browsers resize only the visual viewport when the IME opens.
    const fit = () => {
      if (Math.abs(viewport.scale - 1) > 0.01 || !viewport.height) {
        element.style.removeProperty('height');
        element.style.removeProperty('top');
        return;
      }
      // Recalculate on every resize, including keyboard dismissal while the
      // textarea is still focused. Focus alone says nothing about occlusion.
      const overlap = braveAndroid ? toolbarOverlap(viewport) : 0;
      element.style.height = `${viewport.height - overlap}px`;
      element.style.top = `${viewport.offsetTop}px`;
    };
    fit();
    if (braveAndroid && brave) {
      brave.isBrave().then(confirmed => {
        if (!confirmed && shell.current === element) {
          braveAndroid = false;
          fit();
        }
      }).catch(() => { /* Keep the conservative first-paint inset. */ });
    }
    window.addEventListener('pageshow', fit);
    window.addEventListener('resize', fit);
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    return () => {
      window.removeEventListener('pageshow', fit);
      window.removeEventListener('resize', fit);
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
    };
  }, []);
  return shell;
}
