(function () {
  'use strict';

  const HOTSPOT_X = 3;
  const HOTSPOT_Y = 3;
  const arrow = document.getElementById('arrow');
  const dragLine = document.getElementById('drag-line');
  const dragSegment = document.getElementById('drag-segment');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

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
    return `translate3d(${Math.round(x - HOTSPOT_X)}px, ${Math.round(y - HOTSPOT_Y)}px, 0)`;
  }

  desk.on('move', (point) => {
    arrow.getAnimations().forEach((anim) => anim.cancel());
    clearDrag();

    const w = Math.max(window.innerWidth, 100);
    const h = Math.max(window.innerHeight, 100);

    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      const end = tx(point.x, point.y);
      if (point.to && Number.isFinite(point.to.x) && Number.isFinite(point.to.y)) {
        showDrag(point, point.to);
      }
      if (reduceMotion.matches) {
        arrow.style.transform = end;
        return;
      }
      const start = tx(w * 0.25, h * 0.65);
      const anim = arrow.animate(
        [{ transform: start }, { transform: end }],
        { duration: 480, easing: 'cubic-bezier(.25,.1,.2,1)', fill: 'forwards' }
      );
      anim.onfinish = () => {
        arrow.style.transform = end;
      };
      return;
    }

    const p1 = tx(w * 0.15, h * 0.72);
    const p2 = tx(w * 0.45, h * 0.31);
    const p3 = tx(w * 0.73, h * 0.53);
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
