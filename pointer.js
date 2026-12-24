(function () {
  'use strict';

  const HOTSPOT_X = 3;
  const HOTSPOT_Y = 3;
  const RIPPLE_HALF = 22;
  const arrow = document.getElementById('arrow');
  const ripple = document.getElementById('ripple');
  const dragLine = document.getElementById('drag-line');
  const dragSegment = document.getElementById('drag-segment');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let lastPos = null;

  function clearDrag() {
    dragLine.hidden = true;
  }

  function showDrag(from, to) {
    dragSegment.setAttribute('x1', String(from.x));
    dragSegment.setAttribute('y1', String(from.y));
    dragSegment.setAttribute('x2', String(to.x));
    dragSegment.setAttribute('y2', String(to.y));
    dragLine.hidden = false;
  }

  function tx(x, y) {
    return `translate3d(${(x - HOTSPOT_X).toFixed(2)}px, ${(y - HOTSPOT_Y).toFixed(2)}px, 0)`;
  }

  function triggerRipple(x, y, delayMs, isDouble) {
    ripple.getAnimations().forEach((anim) => anim.cancel());
    const rx = (x - RIPPLE_HALF).toFixed(2);
    const ry = (y - RIPPLE_HALF).toFixed(2);
    if (reduceMotion.matches) {
      ripple.style.transform = `translate3d(${rx}px, ${ry}px, 0) scale(0.85)`;
      ripple.style.opacity = '0.75';
      return;
    }
    ripple.style.opacity = '0';
    ripple.animate(
      [
        { transform: `translate3d(${rx}px, ${ry}px, 0) scale(0.3)`, opacity: 0.95 },
        { transform: `translate3d(${rx}px, ${ry}px, 0) scale(1.3)`, opacity: 0 }
      ],
      { duration: 640, delay: delayMs || 0, iterations: isDouble ? 2 : 1, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'none' }
    );
  }

  desk.on('move', (point) => {
    arrow.getAnimations().forEach((anim) => anim.cancel());
    ripple.getAnimations().forEach((anim) => anim.cancel());
    ripple.style.opacity = '0';
    clearDrag();
    arrow.hidden = point?.hideArrow === true;

    const w = Math.max(window.innerWidth, 100);
    const h = Math.max(window.innerHeight, 100);

    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      const end = tx(point.x, point.y);
      if (point.to && Number.isFinite(point.to.x) && Number.isFinite(point.to.y)) {
        showDrag(point, point.to);
      }
      if (point.immediate === true) {
        lastPos = { x: point.x, y: point.y };
        if (!arrow.hidden) arrow.style.transform = end;
        if (point.pulse === true) triggerRipple(point.x, point.y, 0, point.double === true);
        return;
      }
      const from = lastPos || { x: w * 0.25, y: h * 0.65 };
      lastPos = { x: point.x, y: point.y };
      if (reduceMotion.matches) {
        arrow.style.transform = end;
        if (point.pulse !== false) triggerRipple(point.x, point.y, 0, point.double === true);
        return;
      }
      const start = tx(from.x, from.y);
      const duration = Math.min(520, Math.max(260, Math.round(Math.hypot(point.x - from.x, point.y - from.y) * 0.45)));
      const anim = arrow.animate(
        [{ transform: start }, { transform: end }],
        { duration, easing: 'cubic-bezier(.25,.1,.2,1)', fill: 'forwards' }
      );
      anim.onfinish = () => {
        arrow.style.transform = end;
      };
      if (point.pulse !== false) triggerRipple(point.x, point.y, Math.max(0, duration - 120), point.double === true);
      return;
    }

    const p1 = tx(w * 0.15, h * 0.72);
    const p2 = tx(w * 0.45, h * 0.31);
    const p3 = tx(w * 0.73, h * 0.53);
    lastPos = { x: w * 0.73, y: h * 0.53 };
    if (reduceMotion.matches) {
      arrow.style.transform = p3;
      return;
    }
    const anim = arrow.animate(
      [{ transform: p1 }, { transform: p2 }, { transform: p3 }],
      { duration: 1700, easing: 'cubic-bezier(.3,0,.2,1)', fill: 'forwards' }
    );
    anim.onfinish = () => {
      arrow.style.transform = p3;
    };
  });
})();
