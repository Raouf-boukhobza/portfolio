import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PassLanyard } from './PassLanyard';
import './HangingWorkPass.css';

/**
 * A work-pass badge hanging from a hidden pivot fixed at the top of the hero.
 *
 * Physics: a pendulum plus a small damped tilt around the clip.
 * Dragging grabs the card without jumping, follows the pointer
 * along the rope's arc and throws with the pointer's release velocity. Limits
 * are recalculated from the real layout so the card never clips the viewport.
 * All per-frame work happens in refs inside one rAF loop, never React state.
 */

interface CardSpec {
  w: number;
  h: number;
  r: number;
  scale: number;
  stacked: boolean;
}

interface Sim {
  w: number;
  h: number;
  r: number;
  L: number;
  stacked: boolean;
  limitLeft: number;
  limitRight: number;
  initialized: boolean;
  visible: boolean;
  angle: number;
  omega: number;
  tilt: number;
  tiltVel: number;
  alphaSmooth: number;
  dragging: boolean;
  pointerId: number | null;
  grabOffset: number;
  targetAngle: number;
  samples: Array<{ t: number; a: number }>;
  pointerStart: { x: number; y: number } | null;
}

const BASE_CARD_W = 268;
const CARD_RATIO = 394 / 268;
const CLIP_OFFSET = 8; // centre of the clasp below the card top at base scale
const MAX_ANGLE_LEFT = (32 * Math.PI) / 180;
const MAX_ANGLE_RIGHT = (42 * Math.PI) / 180;

const GRAVITY = 4000; // px / s²
const ZETA = 0.068; // pendulum damping ratio
const QUAD_DRAG = 0.016; // extra air drag at high speed
const MAX_OMEGA = 7.5;

const DRAG_K = 430;
const DRAG_C = 41;
const DRAG_MAX_OMEGA = 7.5;

const TILT_K = 168;
const TILT_C = 9.5;
const TILT_COUPLE = 0.5;
const TILT_MAX = 0.125; // about 7 degrees

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function ribbonPaths(clipX: number, clipY: number, flex: number, scale: number) {
  const points = [
    { x: 0, y: -12 },
    { x: clipX * 0.27 + flex, y: clipY * 0.38 },
    { x: clipX * 0.72 + flex, y: clipY * 0.79 },
    { x: clipX, y: clipY },
  ];
  const halfWidths = [13, 13, 12, 12];
  const offset = (direction: number) => points.map(({ x, y }, index) => {
    if (index === 0) return `${x + direction * halfWidths[0] * scale} ${y}`;
    const before = points[Math.max(index - 1, 0)];
    const after = points[Math.min(index + 1, 3)];
    const dx = after.x - before.x;
    const dy = after.y - before.y;
    const width = direction * halfWidths[index] * scale / Math.hypot(dx, dy);
    return `${x + dy * width} ${y - dx * width}`;
  });
  const [a, b, c, d] = offset(1);
  const [e, f, g, h] = offset(-1);
  const [start, control1, control2, end] = points.map(({ x, y }) => `${x} ${y}`);
  return {
    outline: `M ${a} C ${b} ${c} ${d} L ${h} C ${g} ${f} ${e} Z`,
    center: `M ${start} C ${control1} ${control2} ${end}`,
  };
}

function getCardSpec(vw: number): CardSpec {
  let w: number;
  let r: number;
  if (vw < 400) {
    w = 204;
    r = 94;
  } else if (vw < 640) {
    w = 222;
    r = 106;
  } else if (vw < 1024) {
    w = 244;
    r = 128;
  } else if (vw < 1280) {
    w = 232;
    r = 152;
  } else if (vw < 1536) {
    w = 268;
    r = 170;
  } else {
    w = 284;
    r = 182;
  }
  return {
    w,
    h: Math.round(w * CARD_RATIO),
    r,
    scale: w / BASE_CARD_W,
    stacked: vw < 1024,
  };
}

function windAccel(t: number) {
  return 0.11 * Math.sin(t * 0.9) + 0.055 * Math.sin(t * 1.7 + 1.2) + 0.025 * Math.sin(t * 2.9 + 0.5);
}

function createSim(): Sim {
  return {
    w: BASE_CARD_W,
    h: Math.round(BASE_CARD_W * CARD_RATIO),
    r: 142,
    L: 142 - CLIP_OFFSET + Math.round(BASE_CARD_W * CARD_RATIO) / 2,
    stacked: false,
    limitLeft: -0.35,
    limitRight: 0.35,
    initialized: false,
    visible: true,
    angle: 0,
    omega: 0,
    tilt: 0,
    tiltVel: 0,
    alphaSmooth: 0,
    dragging: false,
    pointerId: null,
    grabOffset: 0,
    targetAngle: 0,
    samples: [],
    pointerStart: null,
  };
}

export function HangingWorkPass() {
  const [spec, setSpec] = useState<CardSpec>(() =>
    getCardSpec(typeof window === 'undefined' ? 1440 : window.innerWidth)
  );
  const [reducedMotion, setReducedMotion] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const [dragging, setDragging] = useState(false);
  const [flipped, setFlipped] = useState(false);

  const rigRef = useRef<HTMLDivElement>(null);
  const pendulumRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const strap = useRef<SVGPathElement>(null);
  const strapCenter = useRef<SVGPathElement>(null);
  const simRef = useRef<Sim | null>(null);
  if (!simRef.current) simRef.current = createSim();

  useEffect(() => {
    const onResize = () => {
      setSpec((previous) => {
        const next = getCardSpec(window.innerWidth);
        return previous.w === next.w && previous.stacked === next.stacked ? previous : next;
      });
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReducedMotion(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const renderPose = useCallback(() => {
    const s = simRef.current;
    if (!s) return;
    if (pendulumRef.current) {
      pendulumRef.current.style.transform = `rotate(${-s.angle}rad)`;
    }
    if (cardRef.current) {
      const twist = clamp(s.omega * 5, -14, 14);
      const pitch = clamp(s.omega * s.angle * 8, -7, 7);
      cardRef.current.style.transform = `perspective(950px) rotate(${s.tilt}rad) rotateY(${twist}deg) rotateX(${pitch}deg)`;
    }

    // The strap bends between the fixed anchor and the moving clasp.
    const scale = s.w / BASE_CARD_W;
    const clipRadius = s.r - 36 * scale;
    const clipX = Math.sin(s.angle) * clipRadius;
    const clipY = Math.cos(s.angle) * clipRadius;
    const flex = clamp(-s.omega * 3, -12, 12);
    const ribbon = ribbonPaths(clipX, clipY, flex, scale);
    strap.current?.setAttribute('d', ribbon.outline);
    strapCenter.current?.setAttribute('d', ribbon.center);
  }, []);

  /**
   * Find the largest angles (within the design caps) at which the card's
   * bounding box stays inside the visible viewport. A small margin covers the
   * local clip tilt during a swing or a fast drag.
   */
  const computeLimits = useCallback(() => {
    const s = simRef.current;
    const rig = rigRef.current;
    if (!s || !rig) return;
    const rect = rig.getBoundingClientRect();
    if (rect.width === 0) return;

    const pivotX = rect.left + rect.width / 2;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const margin = s.stacked ? 10 : 16;
    const tiltBuffer = (s.h / 2) * Math.sin(TILT_MAX) * 0.6 + 4;
    const leftBound = margin + tiltBuffer;
    const rightBound = vw - margin - tiltBuffer;

    const fits = (angle: number, direction: 1 | -1) => {
      const cx = pivotX + s.L * Math.sin(angle);
      const halfWidth = (s.w / 2) * Math.cos(angle) + (s.h / 2) * Math.abs(Math.sin(angle));
      return direction > 0 ? cx + halfWidth <= rightBound : cx - halfWidth >= leftBound;
    };

    const deg = Math.PI / 180;
    let right = 0;
    for (let d = 1; d <= 42; d += 0.5) {
      if (!fits(d * deg, 1)) break;
      right = d * deg;
    }
    if (right > MAX_ANGLE_RIGHT) right = MAX_ANGLE_RIGHT;

    let leftAbs = 0;
    for (let d = 1; d <= 42; d += 0.5) {
      if (!fits(-d * deg, -1)) break;
      leftAbs = d * deg;
    }
    if (leftAbs > MAX_ANGLE_LEFT) leftAbs = MAX_ANGLE_LEFT;

    s.limitRight = Math.max(right, 0.04);
    s.limitLeft = -Math.max(leftAbs, 0.04);
    if (s.dragging) {
      s.targetAngle = clamp(s.targetAngle, s.limitLeft, s.limitRight);
    }
  }, []);

  useLayoutEffect(() => {
    const s = simRef.current;
    if (!s) return;
    s.w = spec.w;
    s.h = spec.h;
    s.r = spec.r;
    s.stacked = spec.stacked;
    s.L = spec.r - CLIP_OFFSET * spec.scale + spec.h / 2;

    computeLimits();

    if (!s.initialized) {
      s.initialized = true;
      s.omega = 0;
      s.tilt = 0;
      s.tiltVel = 0;
      s.alphaSmooth = 0;
      if (reducedMotion) {
        s.angle = 0;
      } else {
        const amplitude = Math.min(0.15, Math.abs(s.limitLeft) * 0.72, s.limitRight * 0.72);
        s.angle = -amplitude;
      }
      s.targetAngle = s.angle;
    } else {
      s.angle = clamp(s.angle, s.limitLeft, s.limitRight);
      s.targetAngle = s.angle;
    }
    renderPose();
  }, [spec, reducedMotion, computeLimits, renderPose]);

  useEffect(() => {
    const s = simRef.current;
    const rig = rigRef.current;
    if (!s || !rig) return;

    const FIXED = 1 / 120;
    let raf = 0;
    let last = performance.now();
    let accumulator = 0;
    let alive = true;

    const step = (dt: number, t: number) => {
      const previousOmega = s.omega;

      if (s.dragging) {
        // Critically-damped spring chasing the pointer's angular target.
        const accel = DRAG_K * (s.targetAngle - s.angle) - DRAG_C * s.omega;
        s.omega = clamp(s.omega + accel * dt, -DRAG_MAX_OMEGA, DRAG_MAX_OMEGA);
        s.angle += s.omega * dt;
        if (s.angle > s.limitRight) {
          s.angle = s.limitRight;
          if (s.omega > 0) s.omega = 0;
        } else if (s.angle < s.limitLeft) {
          s.angle = s.limitLeft;
          if (s.omega < 0) s.omega = 0;
        }
      } else {
        const w0sq = GRAVITY / s.L;
        const damping = 2 * ZETA * Math.sqrt(w0sq);
        let accel = -w0sq * Math.sin(s.angle) - damping * s.omega - QUAD_DRAG * s.omega * Math.abs(s.omega);
        if (!reducedMotion) accel += windAccel(t);
        s.omega = clamp(s.omega + accel * dt, -MAX_OMEGA, MAX_OMEGA);
        s.angle += s.omega * dt;

        // Soft bumper at the safe envelope: a small bounce instead of a cut.
        if (s.angle > s.limitRight) {
          const overshoot = s.angle - s.limitRight;
          s.angle = s.limitRight - overshoot * 0.4;
          s.omega = -Math.abs(s.omega) * 0.34;
        } else if (s.angle < s.limitLeft) {
          const overshoot = s.limitLeft - s.angle;
          s.angle = s.limitLeft + overshoot * 0.4;
          s.omega = Math.abs(s.omega) * 0.34;
        }
      }

      // The pass lags behind the swing around its clip.
      const rawAlpha = clamp((s.omega - previousOmega) / dt, -70, 70);
      s.alphaSmooth += (rawAlpha - s.alphaSmooth) * (1 - Math.exp(-dt * 16));
      const tiltAccel = -TILT_K * s.tilt - TILT_C * s.tiltVel - TILT_COUPLE * s.alphaSmooth;
      s.tiltVel += tiltAccel * dt;
      s.tilt += s.tiltVel * dt;
      if (s.tilt > TILT_MAX) {
        s.tilt = TILT_MAX;
        s.tiltVel = Math.min(0, s.tiltVel) * 0.2;
      } else if (s.tilt < -TILT_MAX) {
        s.tilt = -TILT_MAX;
        s.tiltVel = Math.max(0, s.tiltVel) * 0.2;
      }
    };

    const frame = (now: number) => {
      if (!alive) return;
      raf = requestAnimationFrame(frame);
      if (!s.visible) {
        last = now;
        accumulator = 0;
        return;
      }
      let dt = (now - last) / 1000;
      last = now;
      if (dt > 0.1) {
        dt = 0.05;
        accumulator = 0;
      } else if (dt < 0) {
        dt = 0;
      }
      accumulator += dt;
      let iterations = 0;
      while (accumulator >= FIXED && iterations < 8) {
        step(FIXED, now / 1000);
        accumulator -= FIXED;
        iterations += 1;
      }
      if (iterations === 8) accumulator = 0;
      renderPose();
    };

    raf = requestAnimationFrame(frame);

    const onResize = () => computeLimits();
    window.addEventListener('resize', onResize, { passive: true });

    let resizeObserver: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(onResize);
      resizeObserver.observe(rig);
    }

    let intersectionObserver: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (entry) s.visible = entry.isIntersecting;
        },
        { threshold: 0.01 }
      );
      intersectionObserver.observe(rig);
    }

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
    };
  }, [spec, reducedMotion, computeLimits, renderPose]);

  const getPivot = () => {
    const rig = rigRef.current;
    if (!rig) return null;
    const rect = rig.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top };
  };

  const finishDrag = (pointerId?: number, cancelled = false) => {
    const s = simRef.current;
    if (!s || !s.dragging) return;
    if (pointerId !== undefined && s.pointerId !== null && pointerId !== s.pointerId) return;

    const now = performance.now();
    let targetVelocity = 0;
    if (!cancelled) {
      const recent = s.samples.filter((sample) => now - sample.t <= 110 && now - sample.t >= 8);
      if (recent.length >= 2) {
        const first = recent[0];
        const latest = recent[recent.length - 1];
        const elapsed = (latest.t - first.t) / 1000;
        if (elapsed > 0.012) targetVelocity = clamp((latest.a - first.a) / elapsed, -6.5, 6.5);
      }
    }
    s.omega = clamp(targetVelocity * 0.78 + s.omega * 0.22, -7, 7);
    s.dragging = false;
    s.pointerId = null;
    s.samples = [];
    s.pointerStart = null;
    setDragging(false);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const s = simRef.current;
    if (!s || s.dragging || !event.isPrimary || event.button !== 0) return;

    const pivot = getPivot();
    if (!pivot) return;

    computeLimits();
    const dx = event.clientX - pivot.x;
    const dy = event.clientY - pivot.y;
    const pointerAngle = Math.atan2(dx, dy);

    // Keep the offset between the grabbed point and the card's line so the
    // card never jumps when the pointer lands off-centre.
    s.grabOffset = pointerAngle - s.angle;
    s.targetAngle = s.angle;
    s.dragging = true;
    s.pointerId = event.pointerId;
    s.pointerStart = { x: event.clientX, y: event.clientY };
    s.samples = [{ t: performance.now(), a: s.angle }];
    s.alphaSmooth = 0;

    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const s = simRef.current;
    if (!s || !s.dragging || event.pointerId !== s.pointerId) return;
    const start = s.pointerStart;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) return;
    s.pointerStart = null;
    const pivot = getPivot();
    if (!pivot) return;

    const dx = event.clientX - pivot.x;
    const dy = event.clientY - pivot.y;
    if (Math.abs(dx) + Math.abs(dy) < 6) return;

    const rawTarget = Math.atan2(dx, dy) - s.grabOffset;
    const target = clamp(rawTarget, s.limitLeft, s.limitRight);
    s.targetAngle = target;
    s.samples.push({ t: performance.now(), a: target });
    if (s.samples.length > 14) s.samples.shift();
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const s = simRef.current;
    if (!s || !s.dragging || event.pointerId !== s.pointerId) return;
    const start = s.pointerStart;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) {
      setFlipped(value => !value);
    }
    finishDrag(event.pointerId, false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handlePointerCancel = (event: React.PointerEvent<HTMLDivElement>) => {
    const s = simRef.current;
    if (!s || !s.dragging || event.pointerId !== s.pointerId) return;
    finishDrag(event.pointerId, true);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const s = simRef.current;
    if (!s || s.dragging) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      computeLimits();
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      if (direction > 0 && s.angle > s.limitRight - 0.02) {
        s.omega = -Math.max(Math.abs(s.omega), 1.9);
      } else if (direction < 0 && s.angle < s.limitLeft + 0.02) {
        s.omega = Math.max(Math.abs(s.omega), 1.9);
      } else {
        s.omega = clamp(s.omega + direction * 2.4, -6, 6);
      }
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) setFlipped(value => !value);
    }
  };

  const { scale } = spec;
  const clipOffset = CLIP_OFFSET * scale;
  const cardTop = spec.r - clipOffset;
  const rigHeight = cardTop + spec.h;

  return (
    <div
      ref={rigRef}
      className="hanging-rig"
      style={{ width: spec.w, height: rigHeight }}
    >
      <PassLanyard strap={strap} center={strapCenter} length={spec.r} stacked={spec.stacked} />
      <div ref={pendulumRef} className="hanging-pendulum">
        <div className="work-card__clip" style={{ top: cardTop, fontSize: 16 * scale }} aria-hidden="true"><span /></div>
        <div
          ref={cardRef}
          className={`work-card${dragging ? ' is-dragging' : ''}`}
          style={{
            left: -spec.w / 2,
            top: cardTop,
            width: spec.w,
            height: spec.h,
            fontSize: `${16 * scale}px`,
            transformOrigin: `${spec.w / 2}px ${clipOffset}px`,
          }}
          tabIndex={0}
          role="group"
          aria-roledescription="hanging work pass"
          aria-label="Use the left and right arrow keys to swing the badge, or press Enter to flip it."
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={(event) => finishDrag(event.pointerId, true)}
          onKeyDown={handleKeyDown}
          onDragStart={(event) => event.preventDefault()}
        >
          <div className={`work-card__body${flipped ? ' is-flipped' : ''}`}>
            <div className="work-card__edge work-card__edge--left" aria-hidden="true" />
            <div className="work-card__edge work-card__edge--right" aria-hidden="true" />
            <div className="work-card__edge work-card__edge--top" aria-hidden="true" />
            <div className="work-card__edge work-card__edge--bottom" aria-hidden="true" />
            <div className="work-card__back" aria-hidden={!flipped}>
              <svg className="work-card__print" viewBox="0 0 240 340" preserveAspectRatio="none" fill="none">
                <path d="M254 80H203L160 123V215L110 265H-10M254 105H212L180 137V225L126 280H-10M254 130H224L200 153V234L143 295H-10M254 155H235L221 170V247L157 310H-10" />
                <circle cx="160" cy="123" r="3" /><circle cx="180" cy="225" r="3" /><circle cx="110" cy="265" r="3" />
              </svg>
              <span className="work-card__eyebrow">Engineering portfolio</span>
              <strong>AB</strong>
              <div className="work-card__back-info">
                <p>Scalable APIs &amp; AI systems</p>
                <dl className="work-card__details">
                  <div><dt>Stack</dt><dd>NestJS, PostgreSQL, Redis</dd></div>
                  <div><dt>Education</dt><dd>M.Sc. in AI (in progress)</dd></div>
                </dl>
                <p>Jijel, Algeria</p>
              </div>
            </div>
            <div className="work-card__face" aria-hidden={flipped}>
              <div className="work-card__header">
                <span>Portfolio pass</span>
                <span>2026</span>
              </div>
              <div className="work-card__photo">
                <img src="/profile.png" alt="" draggable={false} />
                <span className="work-card__availability">Available for work</span>
              </div>
              <div className="work-card__info">
                <p className="work-card__name">Abderraouf<br />Boukhobza</p>
                <p className="work-card__role">Backend Engineer</p>
              </div>
              <dl className="work-card__footer">
                <div><dt>GitHub</dt><dd>@Raouf-boukhobza</dd></div>
                <div><dt>Pass no.</dt><dd>0001</dd></div>
                <div className="work-card__barcode" aria-hidden="true" />
              </dl>
            </div>
          </div>
        </div>
      </div>

    </div>
  );
}
