import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { VIEWS, type ViewId } from './layout';

interface Orbit {
  target: THREE.Vector3;
  update: () => void;
  addEventListener: (t: string, f: () => void) => void;
  removeEventListener: (t: string, f: () => void) => void;
}

export function CameraRig({ view, nonce }: { view: ViewId; nonce: number }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as Orbit | null;
  const goal = useRef({ pos: new THREE.Vector3(), tgt: new THREE.Vector3(), active: false });

  useEffect(() => {
    const v = VIEWS[view];
    goal.current.pos.set(...v.pos);
    goal.current.tgt.set(...v.tgt);
    goal.current.active = true;
  }, [view, nonce]);

  useEffect(() => {
    if (!controls) return;
    const stop = () => {
      goal.current.active = false;
    };
    controls.addEventListener('start', stop);
    return () => controls.removeEventListener('start', stop);
  }, [controls]);

  useFrame((_, dt) => {
    const g = goal.current;
    if (!g.active || !controls) return;
    const k = 1 - Math.pow(0.002, dt);
    camera.position.lerp(g.pos, k);
    controls.target.lerp(g.tgt, k);
    controls.update();
    if (camera.position.distanceTo(g.pos) < 0.004 && controls.target.distanceTo(g.tgt) < 0.004) g.active = false;
  });
  return null;
}
