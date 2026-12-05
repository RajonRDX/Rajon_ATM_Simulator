// ScreenMesh.tsx [atm_modern_touch_v2]
// 3D ATM LCD with capacitive touchscreen support: tap/click directly on any active on-screen FDK menu button
// (alongside the physical 3D FDK buttons), with live hover highlight and expanding touch ripple feedback.
import { useEffect, useMemo, useRef } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { fdkLabels, type AtmEngine } from '../atm/engine';
import { FDK_ROWS, LEFT_KEYS, RIGHT_KEYS, SCREEN_H, SCREEN_W, drawScreen } from '../atm/screen';
import type { FdkId } from '../atm/types';
import { SCREEN } from './layout';
import { makeCanvas, tex } from './textures';

interface Ripple {
  x: number;
  y: number;
  t0: number;
}

function hitTestFdk(px: number, py: number, engine: AtmEngine): FdkId | null {
  const st = engine.getState();
  if (st.mode !== 'IN_SERVICE') return null;
  const active = fdkLabels(st);
  const checkSide = (keys: FdkId[], left: boolean): FdkId | null => {
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!active[k]) continue;
      const rowY = FDK_ROWS[i];
      const inY = Math.abs(py - rowY) <= 36;
      const inX = left ? px >= 0 && px <= 228 : px >= SCREEN_W - 228 && px <= SCREEN_W;
      if (inX && inY) return k;
    }
    return null;
  };
  return checkSide(LEFT_KEYS, true) ?? checkSide(RIGHT_KEYS, false);
}

function drawTouchOverlay(c: CanvasRenderingContext2D, engine: AtmEngine, hovered: FdkId | null, ripple: Ripple | null, now: number) {
  const st = engine.getState();
  if (hovered && st.mode === 'IN_SERVICE') {
    const active = fdkLabels(st);
    if (active[hovered]) {
      const li = LEFT_KEYS.indexOf(hovered);
      const ri = RIGHT_KEYS.indexOf(hovered);
      const left = li >= 0;
      const rowIdx = left ? li : ri;
      if (rowIdx >= 0) {
        const y = FDK_ROWS[rowIdx];
        const w = 198;
        const h = 60;
        const x = left ? 5 : SCREEN_W - 5 - w;
        c.save();
        c.strokeStyle = 'rgba(56, 224, 255, 0.95)';
        c.fillStyle = 'rgba(56, 224, 255, 0.14)';
        c.lineWidth = 3;
        c.shadowColor = 'rgba(56, 224, 255, 0.75)';
        c.shadowBlur = 16;
        c.beginPath();
        c.roundRect(x, y - h / 2, w, h, 16);
        c.fill();
        c.stroke();
        c.restore();
      }
    }
  }
  if (ripple) {
    const age = now - ripple.t0;
    if (age >= 0 && age < 0.36) {
      const p = age / 0.36;
      const rad = 10 + p * 54;
      c.save();
      c.strokeStyle = `rgba(125, 211, 252, ${(1 - p) * 0.9})`;
      c.fillStyle = `rgba(56, 189, 248, ${(1 - p) * 0.28})`;
      c.lineWidth = 3;
      c.beginPath();
      c.arc(ripple.x, ripple.y, rad, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      c.restore();
    }
  }
}

export function ScreenMesh({ engine }: { engine: AtmEngine }) {
  const canvas = useMemo(() => makeCanvas(SCREEN_W, SCREEN_H), []);
  const texture = useMemo(() => tex(canvas), [canvas]);
  const last = useRef(-1);
  const clockRef = useRef(0);
  const hovered = useRef<FdkId | null>(null);
  const ripple = useRef<Ripple | null>(null);

  useEffect(() => {
    return () => {
      document.body.style.cursor = 'auto';
    };
  }, []);

  useFrame((st) => {
    const now = st.clock.elapsedTime;
    clockRef.current = now;
    const minStep = ripple.current && now - ripple.current.t0 < 0.4 ? 1 / 30 : 1 / 15;
    if (now - last.current < minStep) return;
    last.current = now;
    const c = canvas.getContext('2d');
    if (!c) return;
    drawScreen(c, engine.getState(), now);
    drawTouchOverlay(c, engine, hovered.current, ripple.current, now);
    texture.needsUpdate = true;
  });

  const uvToPixel = (e: ThreeEvent<PointerEvent | MouseEvent>): { px: number; py: number } | null => {
    if (!e.uv) return null;
    return { px: e.uv.x * SCREEN_W, py: (1 - e.uv.y) * SCREEN_H };
  };

  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    const pt = uvToPixel(e);
    const hit = pt ? hitTestFdk(pt.px, pt.py, engine) : null;
    if (hit !== hovered.current) {
      hovered.current = hit;
      document.body.style.cursor = hit ? 'pointer' : 'auto';
      last.current = -1; // redraw immediately on hover change
    }
  };

  const onPointerOut = () => {
    if (hovered.current !== null) {
      hovered.current = null;
      document.body.style.cursor = 'auto';
      last.current = -1;
    }
  };

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    const pt = uvToPixel(e);
    if (!pt) return;
    const hit = hitTestFdk(pt.px, pt.py, engine);
    if (!hit) return;
    e.stopPropagation();
    ripple.current = { x: pt.px, y: pt.py, t0: clockRef.current };
    last.current = -1;
    engine.fdk(hit);
  };

  return (
    <group position={[SCREEN.x, SCREEN.y, SCREEN.z]}>
      <mesh onPointerMove={onPointerMove} onPointerOut={onPointerOut} onClick={onClick}>
        <planeGeometry args={[SCREEN.w, SCREEN.h]} />
        <meshBasicMaterial map={texture} toneMapped={false} />
      </mesh>
      {/* glass */}
      <mesh position={[0, 0, 0.002]}>
        <planeGeometry args={[SCREEN.w, SCREEN.h]} />
        <meshPhysicalMaterial transparent opacity={0.07} roughness={0.02} metalness={0} envMapIntensity={2} depthWrite={false} />
      </mesh>
    </group>
  );
}
