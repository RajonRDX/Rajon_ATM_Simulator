import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import type { AtmEngine } from '../atm/engine';
import { SCREEN_H, SCREEN_W, drawScreen } from '../atm/screen';
import { SCREEN } from './layout';
import { makeCanvas, tex } from './textures';

export function ScreenMesh({ engine }: { engine: AtmEngine }) {
  const canvas = useMemo(() => makeCanvas(SCREEN_W, SCREEN_H), []);
  const texture = useMemo(() => tex(canvas), [canvas]);
  const last = useRef(-1);
  useFrame((st) => {
    const now = st.clock.elapsedTime;
    if (now - last.current < 1 / 15) return;
    last.current = now;
    const c = canvas.getContext('2d');
    if (!c) return;
    drawScreen(c, engine.getState(), now);
    texture.needsUpdate = true;
  });
  return (
    <group position={[SCREEN.x, SCREEN.y, SCREEN.z]}>
      <mesh>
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
