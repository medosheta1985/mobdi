import { useEffect } from 'react';

import { fitWindowHeight } from './api';

/**
 * Sizes a standalone dialog window to the height of the form it renders, so the
 * action row sits right above the window edge with only its compact bottom
 * padding and no blank dark strip underneath. The desktop host keeps the window
 * hidden until the first fit arrives (see `armDialogReveal` in the main process).
 */
export function useDialogWindowFit(): void {
  useEffect(() => {
    if (!window.mobdi?.fitHeight) return;
    let frame = 0;
    let last = 0;

    // "ملف مكرر" replaces the file info panel inside the same overlay, so only
    // the panel actually on screen has a height to measure.
    const scope = () => document;

    const measure = () => {
      frame = 0;
      let desired = 0;
      for (const popup of scope().querySelectorAll<HTMLElement>('.dialog-fileinfo')) {
        const head = popup.querySelector<HTMLElement>('.popup-head');
        const body = popup.querySelector<HTMLElement>('.popup-body');
        const foot = popup.querySelector<HTMLElement>('.popup-foot');
        if (!head || !body || !foot) continue;
        // The body may be scrolled (tiny screen): scrollHeight is the full form.
        // A window that floats its card (file info, refresh) keeps a transparent
        // gap on every side; --dialog-float-gap carries its size here.
        const gap = parseFloat(getComputedStyle(document.body).getPropertyValue('--dialog-float-gap')) || 0;
        const margin = gap * 2;
        // The panel's own rim also takes room inside the frame it fills.
        const panelStyle = getComputedStyle(popup);
        const rim = (parseFloat(panelStyle.borderTopWidth) || 0) + (parseFloat(panelStyle.borderBottomWidth) || 0);
        const height = head.offsetHeight + body.scrollHeight + foot.offsetHeight + margin + rim;
        desired = Math.max(desired, height);
      }
      if (!desired || Math.abs(desired - last) < 2) return;
      last = desired;
      fitWindowHeight(desired + 1);
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };

    const resize = new ResizeObserver(schedule);
    const observePopups = () => {
      resize.disconnect();
      for (const popup of scope().querySelectorAll('.dialog-fileinfo')) resize.observe(popup);
    };
    const mutate = new MutationObserver(() => {
      observePopups();
      schedule();
    });

    observePopups();
    mutate.observe(document.body, { childList: true, subtree: true });
    schedule();

    return () => {
      resize.disconnect();
      mutate.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
}
