import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { OverlayEvent } from "../../electron/shared/types";

const HALO_TTL_MS = 820;
const MARK_TTL_MS = 6500;
const CLICK_LABEL_TTL_MS = 1800;
const CURSOR_ACTIVE_TTL_MS = 1600;
const MAX_HALOS = 32;
const MAX_MARKS = 24;

interface ViewportSize {
  width: number;
  height: number;
}

interface CursorState {
  visible: boolean;
  active: boolean;
  normX: number;
  normY: number;
  px?: number;
  py?: number;
  screenWidth?: number;
  screenHeight?: number;
  label: string;
}

interface HaloItem {
  id: number;
  x: number;
  y: number;
  ok: boolean;
}

interface MarkItem {
  id: number;
  action: "box" | "label" | "line";
  x: number;
  y: number;
  w?: number;
  h?: number;
  text?: string;
  ephemeral?: boolean;
}

interface NumberBadgeItem {
  n: number;
  x: number;
  y: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

function normToViewport(nx: number, ny: number, vw: number, vh: number): { x: number; y: number } {
  const safeX = Number.isFinite(nx) ? clamp(nx / 1000, 0, 1) : 0;
  const safeY = Number.isFinite(ny) ? clamp(ny / 1000, 0, 1) : 0;
  return {
    x: safeX * vw,
    y: safeY * vh,
  };
}

function desktopToViewport(
  px: number,
  py: number,
  screenWidth: number | undefined,
  screenHeight: number | undefined,
  vw: number,
  vh: number,
): { x: number; y: number } {
  const hasScreen =
    typeof screenWidth === "number" &&
    typeof screenHeight === "number" &&
    Number.isFinite(screenWidth) &&
    Number.isFinite(screenHeight) &&
    screenWidth > 0 &&
    screenHeight > 0;

  if (!hasScreen) {
    return {
      x: clamp(px, 0, vw),
      y: clamp(py, 0, vh),
    };
  }

  // Match logical 1:1 desktop coordinates when overlay covers display without DPI scaling.
  if (Math.abs(screenWidth - vw) <= 2 && Math.abs(screenHeight - vh) <= 2) {
    return {
      x: clamp(px, 0, vw),
      y: clamp(py, 0, vh),
    };
  }

  return {
    x: clamp((px / screenWidth) * vw, 0, vw),
    y: clamp((py / screenHeight) * vh, 0, vh),
  };
}

function BoxMarkView({ mark, vw, vh }: { mark: MarkItem; vw: number; vh: number }) {
  const captionRef = useRef<HTMLSpanElement | null>(null);
  const origin = normToViewport(mark.x, mark.y, vw, vh);
  const rawW = Number.isFinite(mark.w) ? clamp((mark.w ?? 0) / 1000, 0, 1) * vw : 0;
  const rawH = Number.isFinite(mark.h) ? clamp((mark.h ?? 0) / 1000, 0, 1) * vh : 0;

  const pad = 8;
  const edge = 6;
  const left = clamp(origin.x - pad, edge, Math.max(edge, vw - edge - 16));
  const top = clamp(origin.y - pad, edge, Math.max(edge, vh - edge - 16));
  const right = clamp(origin.x + rawW + pad, left + 16, Math.max(left + 16, vw - edge));
  const bottom = clamp(origin.y + rawH + pad, top + 16, Math.max(top + 16, vh - edge));
  const boxW = Math.max(16, right - left);
  const boxH = Math.max(16, bottom - top);

  const text = mark.text?.trim() ?? "";
  const [captionPos, setCaptionPos] = useState<{ x: number; y: number }>(() => ({
    x: clamp(left, 8, Math.max(8, vw - 160)),
    y: clamp(top + boxH + 10, 8, Math.max(8, vh - 44)),
  }));

  useLayoutEffect(() => {
    if (!text || !captionRef.current) return;
    const capW = captionRef.current.offsetWidth;
    const capH = captionRef.current.offsetHeight;
    const gap = 10;
    const margin = 8;
    const underY = top + boxH + gap;
    const desiredY = underY + capH <= vh - margin ? underY : top - gap - capH;
    const desiredX = left + (boxW - capW) / 2;
    setCaptionPos({
      x: clamp(desiredX, margin, Math.max(margin, vw - capW - margin)),
      y: clamp(desiredY, margin, Math.max(margin, vh - capH - margin)),
    });
  }, [boxH, boxW, left, text, top, vh, vw]);

  return (
    <>
      <div
        className="mark-box-anchor"
        style={{ transform: `translate3d(${left}px, ${top}px, 0)` }}
      >
        <div
          className="mark-box"
          style={{
            width: `${boxW}px`,
            height: `${boxH}px`,
          }}
        />
      </div>
      {text ? (
        <span
          ref={captionRef}
          className="mark-pill"
          dir="auto"
          style={{ transform: `translate3d(${captionPos.x}px, ${captionPos.y}px, 0)` }}
        >
          {text}
        </span>
      ) : null}
    </>
  );
}

function LabelMarkView({ mark, vw, vh }: { mark: MarkItem; vw: number; vh: number }) {
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const raw = normToViewport(mark.x, mark.y, vw, vh);
  const px = clamp(raw.x, 8, Math.max(8, vw - 8));
  const py = clamp(raw.y, 8, Math.max(8, vh - 8));
  const text = mark.text?.trim() ?? "";
  const isClickPill = Boolean(mark.ephemeral);

  const [placement, setPlacement] = useState<{ relX: number; relY: number; below: boolean }>(() => {
    const nearTop = py < 72 && py < vh * 0.55;
    return {
      relX: -54,
      relY: nearTop ? (isClickPill ? 20 : 24) : isClickPill ? -48 : -56,
      below: nearTop,
    };
  });

  useLayoutEffect(() => {
    if (!pillRef.current) return;
    const w = pillRef.current.offsetWidth;
    const h = pillRef.current.offsetHeight;
    const offset = isClickPill ? 20 : 24;
    const margin = 8;
    const below = py < h + offset + margin && py < vh * 0.55;
    const absX = clamp(px - w / 2, margin, Math.max(margin, vw - w - margin));
    const absY = clamp(
      below ? py + offset : py - offset - h,
      margin,
      Math.max(margin, vh - h - margin),
    );
    setPlacement({
      relX: absX - px,
      relY: absY - py,
      below,
    });
  }, [isClickPill, px, py, text, vh, vw]);

  return (
    <div
      className={`mark-label${placement.below ? " is-below" : ""}${isClickPill ? " is-click-pill" : ""}`}
      style={{ transform: `translate3d(${px}px, ${py}px, 0)` }}
    >
      {!isClickPill && (
        <div className="mark-label-anchor" aria-hidden="true">
          <span className="mark-label-stem" />
          <span className="mark-label-dot" />
        </div>
      )}
      {text ? (
        <span
          ref={pillRef}
          className={`mark-pill${isClickPill ? " is-click-pill" : ""}`}
          dir="auto"
          style={{ transform: `translate3d(${placement.relX}px, ${placement.relY}px, 0)` }}
        >
          {isClickPill && <span className="mark-pill-dot" aria-hidden="true" />}
          {text}
        </span>
      ) : null}
    </div>
  );
}

function LineMarkView({ mark, vw, vh }: { mark: MarkItem; vw: number; vh: number }) {
  const captionRef = useRef<HTMLSpanElement | null>(null);
  const start = normToViewport(mark.x, mark.y, vw, vh);
  const x1 = clamp(start.x, 4, Math.max(4, vw - 4));
  const y1 = clamp(start.y, 4, Math.max(4, vh - 4));
  const rawDx = Number.isFinite(mark.w) ? ((mark.w ?? 0) / 1000) * vw : 0;
  const rawDy = Number.isFinite(mark.h) ? ((mark.h ?? 0) / 1000) * vh : 0;
  const x2 = clamp(x1 + rawDx, 4, Math.max(4, vw - 4));
  const y2 = clamp(y1 + rawDy, 4, Math.max(4, vh - 4));

  const text = mark.text?.trim() ?? "";
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;

  const [captionPos, setCaptionPos] = useState<{ x: number; y: number }>(() => ({
    x: clamp(midX - 60, 8, Math.max(8, vw - 160)),
    y: clamp(maxY + 12, 8, Math.max(8, vh - 44)),
  }));

  useLayoutEffect(() => {
    if (!text || !captionRef.current) return;
    const capW = captionRef.current.offsetWidth;
    const capH = captionRef.current.offsetHeight;
    const gap = 12;
    const margin = 8;
    const underY = maxY + gap;
    const desiredY = underY + capH <= vh - margin ? underY : minY - gap - capH;
    const desiredX = midX - capW / 2;
    setCaptionPos({
      x: clamp(desiredX, margin, Math.max(margin, vw - capW - margin)),
      y: clamp(desiredY, margin, Math.max(margin, vh - capH - margin)),
    });
  }, [maxY, midX, minY, text, vh, vw]);

  return (
    <>
      <svg
        className="mark-line-svg"
        width={vw}
        height={vh}
        viewBox={`0 0 ${Math.max(1, vw)} ${Math.max(1, vh)}`}
        style={{ transformOrigin: `${midX}px ${midY}px` }}
        aria-hidden="true"
      >
        <line className="mark-line-outline" x1={x1} y1={y1} x2={x2} y2={y2} />
        <line className="mark-line-stroke" x1={x1} y1={y1} x2={x2} y2={y2} />
      </svg>
      {text ? (
        <span
          ref={captionRef}
          className="mark-pill"
          dir="auto"
          style={{ transform: `translate3d(${captionPos.x}px, ${captionPos.y}px, 0)` }}
        >
          {text}
        </span>
      ) : null}
    </>
  );
}

export function OverlayApp() {
  const cursorGradId = useId();
  const [viewport, setViewport] = useState<ViewportSize>(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1920,
    height: typeof window !== "undefined" ? window.innerHeight : 1080,
  }));
  const [cursor, setCursor] = useState<CursorState>({
    visible: false,
    active: false,
    normX: 0,
    normY: 0,
    label: "",
  });
  const [halos, setHalos] = useState<HaloItem[]>([]);
  const [marks, setMarks] = useState<MarkItem[]>([]);
  const [numbers, setNumbers] = useState<NumberBadgeItem[]>([]);

  const nextIdRef = useRef(1);
  const cursorActiveTimerRef = useRef<number | null>(null);
  const numbersTimerRef = useRef<number | null>(null);
  const haloTimersRef = useRef<Set<number>>(new Set());
  const markTimersRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener("resize", onResize);

    const clearMarksAndNumbers = () => {
      markTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
      markTimersRef.current.clear();
      haloTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
      haloTimersRef.current.clear();
      if (numbersTimerRef.current !== null) {
        window.clearTimeout(numbersTimerRef.current);
        numbersTimerRef.current = null;
      }
      if (cursorActiveTimerRef.current !== null) {
        window.clearTimeout(cursorActiveTimerRef.current);
        cursorActiveTimerRef.current = null;
      }
      setCursor((prev) => ({ ...prev, visible: false, active: false, label: "" }));
      setHalos([]);
      setMarks([]);
      setNumbers([]);
    };

    const handleEvent = (ev: OverlayEvent) => {
      if (!ev || typeof ev !== "object") return;

      switch (ev.type) {
        case "cursor": {
          const hasPixels =
            typeof ev.px === "number" &&
            typeof ev.py === "number" &&
            Number.isFinite(ev.px) &&
            Number.isFinite(ev.py);
          const hasNorm =
            typeof ev.x === "number" &&
            typeof ev.y === "number" &&
            Number.isFinite(ev.x) &&
            Number.isFinite(ev.y);
          if (!hasPixels && !hasNorm) return;

          setCursor((prev) => {
            const nextLabel =
              typeof ev.label === "string"
                ? ev.label.trim().slice(0, 120)
                : prev.active
                  ? prev.label
                  : "";
            return {
              visible: true,
              active: true,
              normX: hasNorm ? ev.x : 0,
              normY: hasNorm ? ev.y : 0,
              px: hasPixels ? (ev.px as number) : undefined,
              py: hasPixels ? (ev.py as number) : undefined,
              screenWidth:
                typeof ev.screenWidth === "number" && Number.isFinite(ev.screenWidth)
                  ? ev.screenWidth
                  : undefined,
              screenHeight:
                typeof ev.screenHeight === "number" && Number.isFinite(ev.screenHeight)
                  ? ev.screenHeight
                  : undefined,
              label: nextLabel,
            };
          });

          if (cursorActiveTimerRef.current !== null) {
            window.clearTimeout(cursorActiveTimerRef.current);
          }
          cursorActiveTimerRef.current = window.setTimeout(() => {
            cursorActiveTimerRef.current = null;
            setCursor((prev) => (prev.active ? { ...prev, active: false, label: "" } : prev));
          }, CURSOR_ACTIVE_TTL_MS);
          break;
        }

        case "cursor-hide": {
          if (cursorActiveTimerRef.current !== null) {
            window.clearTimeout(cursorActiveTimerRef.current);
            cursorActiveTimerRef.current = null;
          }
          setCursor((prev) => ({ ...prev, visible: false, active: false, label: "" }));
          break;
        }

        case "halo": {
          if (!Number.isFinite(ev.x) || !Number.isFinite(ev.y)) return;
          const id = nextIdRef.current++;
          const halo: HaloItem = {
            id,
            x: ev.x,
            y: ev.y,
            ok: ev.ok !== false,
          };
          setHalos((prev) => [...prev.slice(-(MAX_HALOS - 1)), halo]);

          const timerId = window.setTimeout(() => {
            haloTimersRef.current.delete(timerId);
            setHalos((prev) => prev.filter((item) => item.id !== id));
          }, HALO_TTL_MS);
          haloTimersRef.current.add(timerId);
          break;
        }

        case "mark": {
          if (!Number.isFinite(ev.x) || !Number.isFinite(ev.y)) return;
          const id = nextIdRef.current++;
          const isEphemeral = Boolean(ev.ephemeral);
          const mark: MarkItem = {
            id,
            action: ev.action,
            x: ev.x,
            y: ev.y,
            w: ev.w,
            h: ev.h,
            text: ev.text,
            ephemeral: isEphemeral,
          };
          // Replace previous ephemeral click labels immediately so arrows/pills never pile up.
          setMarks((prev) =>
            isEphemeral
              ? [...prev.filter((item) => !item.ephemeral).slice(-(MAX_MARKS - 1)), mark]
              : [...prev.slice(-(MAX_MARKS - 1)), mark],
          );

          const ttl = isEphemeral ? CLICK_LABEL_TTL_MS : MARK_TTL_MS;
          const timerId = window.setTimeout(() => {
            markTimersRef.current.delete(timerId);
            setMarks((prev) => prev.filter((item) => item.id !== id));
          }, ttl);
          markTimersRef.current.add(timerId);
          break;
        }

        case "numbers": {
          if (numbersTimerRef.current !== null) {
            window.clearTimeout(numbersTimerRef.current);
            numbersTimerRef.current = null;
          }
          const validPoints = Array.isArray(ev.points)
            ? ev.points
                .filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y))
                .map((pt, index) => ({
                  n: index + 1,
                  x: pt.x,
                  y: pt.y,
                }))
            : [];
          setNumbers(validPoints);
          if (validPoints.length > 0) {
            numbersTimerRef.current = window.setTimeout(() => {
              numbersTimerRef.current = null;
              setNumbers([]);
            }, MARK_TTL_MS);
          }
          break;
        }

        case "clear": {
          clearMarksAndNumbers();
          break;
        }

        default:
          break;
      }
    };

    const unsubscribe = window.skydeskOverlay?.onOverlayEvent(handleEvent);

    return () => {
      window.removeEventListener("resize", onResize);
      unsubscribe?.();
      if (cursorActiveTimerRef.current !== null) {
        window.clearTimeout(cursorActiveTimerRef.current);
        cursorActiveTimerRef.current = null;
      }
      if (numbersTimerRef.current !== null) {
        window.clearTimeout(numbersTimerRef.current);
        numbersTimerRef.current = null;
      }
      haloTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
      haloTimersRef.current.clear();
      markTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
      markTimersRef.current.clear();
    };
  }, []);

  const cursorPt =
    cursor.px !== undefined && cursor.py !== undefined
      ? desktopToViewport(
          cursor.px,
          cursor.py,
          cursor.screenWidth,
          cursor.screenHeight,
          viewport.width,
          viewport.height,
        )
      : normToViewport(cursor.normX, cursor.normY, viewport.width, viewport.height);
  const flipTagX = cursorPt.x > viewport.width - 280;
  const flipTagY = cursorPt.y > viewport.height - 82;

  return (
    <main className="overlay-root" aria-hidden="true">
      <div className="overlay-layer mark-layer">
        {marks.map((mark) => {
          if (mark.ephemeral && cursor.visible && mark.text && cursor.label === mark.text) {
            return null;
          }
          if (mark.action === "label") {
            return <LabelMarkView key={mark.id} mark={mark} vw={viewport.width} vh={viewport.height} />;
          }
          if (mark.action === "line") {
            return <LineMarkView key={mark.id} mark={mark} vw={viewport.width} vh={viewport.height} />;
          }
          return <BoxMarkView key={mark.id} mark={mark} vw={viewport.width} vh={viewport.height} />;
        })}
      </div>

      <div className="overlay-layer numbers-layer">
        {numbers.map((badge) => {
          const pt = normToViewport(badge.x, badge.y, viewport.width, viewport.height);
          const bx = clamp(pt.x, 18, Math.max(18, viewport.width - 18));
          const by = clamp(pt.y, 18, Math.max(18, viewport.height - 18));
          return (
            <div
              key={badge.n}
              className="number-badge"
              style={{ transform: `translate3d(${bx}px, ${by}px, 0)` }}
            >
              <span className="number-badge-pill">{badge.n}</span>
            </div>
          );
        })}
      </div>

      <div className="overlay-layer">
        {halos.map((halo) => {
          const pt = normToViewport(halo.x, halo.y, viewport.width, viewport.height);
          return (
            <div
              key={halo.id}
              className={`halo${halo.ok ? "" : " is-fail"}`}
              style={{ transform: `translate3d(${pt.x}px, ${pt.y}px, 0)` }}
            >
              <span className="halo-ring halo-ring--inner" />
              <span className="halo-ring halo-ring--outer" />
            </div>
          );
        })}
      </div>

      <div
        className={`agent-cursor${cursor.active ? " is-active" : ""}`}
        hidden={!cursor.visible}
        style={{ transform: `translate3d(${cursorPt.x}px, ${cursorPt.y}px, 0)` }}
      >
        <span className="agent-cursor-reticle" aria-hidden="true" />
        <svg
          className="agent-cursor-arrow"
          viewBox="0 0 26 30"
          width="26"
          height="30"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={cursorGradId} x1="8%" y1="4%" x2="90%" y2="96%">
              <stop offset="0%" stopColor="#313644" />
              <stop offset="48%" stopColor="#1b1e26" />
              <stop offset="100%" stopColor="#0f1116" />
            </linearGradient>
            <linearGradient id={`${cursorGradId}-rim`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="55%" stopColor="#ece8fb" />
              <stop offset="100%" stopColor="#f6e3dc" />
            </linearGradient>
          </defs>
          <path
            d="M2.2 2.2 Q2.2 1.1 3.4 1.6 L23.2 11.4 Q24.8 12.2 23.0 13.6 L14.4 15.8 Q12.9 16.2 12.2 17.6 L8.8 26.2 Q7.9 28.0 6.5 26.1 L2.3 3.4 Q2.2 2.8 2.2 2.2 Z"
            fill={`url(#${cursorGradId})`}
            stroke={`url(#${cursorGradId}-rim)`}
            strokeWidth="1.9"
            strokeLinejoin="round"
            strokeLinecap="round"
            style={{ paintOrder: "stroke fill" }}
          />
          <path
            d="M5.0 5.4 L17.6 11.6"
            fill="none"
            stroke="#ffffff"
            strokeWidth="1.15"
            strokeLinecap="round"
            opacity="0.62"
          />
        </svg>
        <span
          className={`agent-cursor-tag${cursor.label ? " is-visible" : ""}${flipTagX ? " is-flip-x" : ""}${flipTagY ? " is-flip-y" : ""}`}
          dir="auto"
        >
          <span className="agent-cursor-tag-dot" aria-hidden="true" />
          <span className="agent-cursor-tag-text">{cursor.label}</span>
        </span>
      </div>
    </main>
  );
}
