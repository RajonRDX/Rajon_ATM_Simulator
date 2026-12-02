import { useMemo, useRef } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { RoundedBox } from '@react-three/drei';
import type { AtmEngine } from '../atm/engine';
import { fdkLabels } from '../atm/engine';
import type { FdkId } from '../atm/types';
import { FDK_X, FDK_Y, SCREEN, SHELF } from './layout';
import { arrowTexture, labelTexture } from './textures';
import { hover, useAtm } from './hooks';

/** A key that sinks when pressed. */
function PressKey({
  position,
  size,
  faceTex,
  onPress,
  body = '#cfd4da',
  enabled = true
}: {
  position: [number, number, number];
  size: [number, number, number];
  faceTex: THREE.Texture;
  onPress: () => void;
  body?: string;
  enabled?: boolean;
}) {
  const g = useRef<THREE.Group>(null);
  const frames = useRef(0);
  const mats = useMemo(() => {
    const side = new THREE.MeshStandardMaterial({ color: body, metalness: 0.5, roughness: 0.4 });
    const face = new THREE.MeshStandardMaterial({ map: faceTex, metalness: 0.2, roughness: 0.35 });
    return [side, side, side, side, face, side];
  }, [faceTex, body]);
  useFrame(() => {
    if (!g.current) return;
    const pressed = frames.current > 0;
    if (pressed) frames.current -= 1;
    g.current.position.z += ((pressed ? -size[2] * 0.7 : 0) - g.current.position.z) * 0.4;
  });
  return (
    <group position={position}>
      <group ref={g}>
        <mesh
          material={mats}
          onPointerDown={(e: ThreeEvent<PointerEvent>) => {
            e.stopPropagation();
            if (!enabled) return;
            frames.current = 8;
            onPress();
          }}
          {...hover}
        >
          <boxGeometry args={size} />
        </mesh>
      </group>
    </group>
  );
}

export function Keypad({ engine }: { engine: AtmEngine }) {
  const keys = useMemo(() => {
    const rows = [
      ['1', '2', '3'],
      ['4', '5', '6'],
      ['7', '8', '9'],
      ['', '0', '']
    ];
    const out: { k: string; x: number; y: number; tex: THREE.Texture; body: string }[] = [];
    rows.forEach((row, r) =>
      row.forEach((k, c) => {
        if (!k) return;
        out.push({ k, x: -0.15 + c * 0.09, y: 0.105 - r * 0.07, tex: labelTexture(k, '#e9edf1', '#111827'), body: '#aeb5bd' });
      })
    );
    out.push({ k: 'ENTER', x: 0.18, y: 0.105, tex: labelTexture('ENTER', '#22c55e', '#052e16', 30), body: '#15803d' });
    out.push({ k: 'CLEAR', x: 0.18, y: 0.035, tex: labelTexture('CLEAR', '#facc15', '#422006', 30), body: '#a16207' });
    out.push({ k: 'CANCEL', x: 0.18, y: -0.035, tex: labelTexture('CANCEL', '#ef4444', '#450a0a', 26), body: '#991b1b' });
    return out;
  }, []);
  return (
    <group position={[0, SHELF.y, SHELF.z]} rotation={[SHELF.tilt, 0, 0]}>
      <RoundedBox args={[0.98, 0.42, 0.04]} radius={0.01} position={[0, 0, -0.02]}>
        <meshStandardMaterial color="#2a3038" metalness={0.7} roughness={0.38} />
      </RoundedBox>
      {/* privacy shields */}
      <mesh position={[-0.26, 0.0, 0.03]}>
        <boxGeometry args={[0.012, 0.4, 0.07]} />
        <meshStandardMaterial color="#14181e" metalness={0.5} roughness={0.5} />
      </mesh>
      <mesh position={[0.275, 0.0, 0.03]}>
        <boxGeometry args={[0.012, 0.4, 0.07]} />
        <meshStandardMaterial color="#14181e" metalness={0.5} roughness={0.5} />
      </mesh>
      <mesh position={[0.0, -0.205, 0.015]}>
        <boxGeometry args={[0.54, 0.012, 0.03]} />
        <meshStandardMaterial color="#14181e" metalness={0.5} roughness={0.5} />
      </mesh>
      {keys.map((k) => (
        <PressKey
          key={k.k}
          position={[k.x, k.y, 0.01]}
          size={[0.076, 0.052, 0.018]}
          faceTex={k.tex}
          body={k.body}
          onPress={() => engine.key(k.k)}
        />
      ))}
      {/* EPP label strip */}
      <mesh position={[-0.0, -0.165, 0.002]}>
        <planeGeometry args={[0.3, 0.02]} />
        <meshBasicMaterial color="#0f172a" />
      </mesh>
    </group>
  );
}

function FdkButton({ engine, id, side, row }: { engine: AtmEngine; id: FdkId; side: 'left' | 'right'; row: number }) {
  const st = useAtm(engine);
  const label = fdkLabels(st)[id];
  const active = Boolean(label);
  const arrow = useMemo(() => arrowTexture(side === 'left' ? 'right' : 'left'), [side]);
  const led = useRef<THREE.MeshStandardMaterial>(null);
  const x = side === 'left' ? -FDK_X : FDK_X;
  const y = SCREEN.y + FDK_Y[row];
  const mats = useMemo(() => {
    const body = new THREE.MeshStandardMaterial({ color: '#e2e7ec', metalness: 0.4, roughness: 0.35, emissive: new THREE.Color('#556070'), emissiveIntensity: 0.35 });
    const face = new THREE.MeshStandardMaterial({ map: arrow, metalness: 0.3, roughness: 0.4 });
    return [body, body, body, body, face, body];
  }, [arrow]);
  const g = useRef<THREE.Group>(null);
  const frames = useRef(0);
  useFrame((s) => {
    if (led.current) {
      const pulse = active ? 1.4 + Math.sin(s.clock.elapsedTime * 4) * 0.5 : 0;
      led.current.emissiveIntensity = pulse;
    }
    if (g.current) {
      const pressed = frames.current > 0;
      if (pressed) frames.current -= 1;
      g.current.position.z += ((pressed ? -0.008 : 0) - g.current.position.z) * 0.4;
    }
  });
  return (
    <group position={[x, y, SCREEN.z + 0.006]}>
      <group ref={g}>
        <mesh
          material={mats}
          onPointerDown={(e: ThreeEvent<PointerEvent>) => {
            e.stopPropagation();
            frames.current = 8;
            engine.fdk(id);
          }}
          {...hover}
        >
          <boxGeometry args={[0.07, 0.04, 0.016]} />
        </mesh>
        <mesh position={[side === 'left' ? 0.043 : -0.043, 0, 0]}>
          <boxGeometry args={[0.008, 0.03, 0.006]} />
          <meshStandardMaterial
            ref={led}
            color="#052e16"
            emissive={new THREE.Color('#22ff88')}
            emissiveIntensity={0}
          />
        </mesh>
      </group>
    </group>
  );
}

export function FdkColumns({ engine }: { engine: AtmEngine }) {
  const left: FdkId[] = ['F', 'G', 'H', 'I'];
  const right: FdkId[] = ['A', 'B', 'C', 'D'];
  return (
    <>
      {left.map((k, i) => (
        <FdkButton key={k} engine={engine} id={k} side="left" row={i} />
      ))}
      {right.map((k, i) => (
        <FdkButton key={k} engine={engine} id={k} side="right" row={i} />
      ))}
    </>
  );
}

