import { useEffect, useMemo, useRef } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { RoundedBox } from '@react-three/drei';
import type { AtmEngine } from '../atm/engine';
import { CARD, CASH, F, RECEIPT } from './layout';
import { PAPER_W, cardTexture, noteTexture, receiptTexture } from './textures';
import { hover, useAtm } from './hooks';

// ----------------------------------------------------------------------------- card reader
export function CardReader({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const grp = useRef<THREE.Group>(null);
  const led = useRef<THREE.MeshStandardMaterial>(null);
  const ze = useRef(F + 0.0);
  const prevSlot = useRef(st.cardSlot);
  const cardTex = useMemo(() => (st.card ? cardTexture(st.card) : null), [st.card]);

  useEffect(() => {
    if (st.cardSlot === 'INSERTING' && prevSlot.current !== 'INSERTING') ze.current = F + 0.22;
    prevSlot.current = st.cardSlot;
  }, [st.cardSlot]);

  const mats = useMemo(() => {
    const side = new THREE.MeshStandardMaterial({ color: '#1f2937', roughness: 0.5 });
    const top = new THREE.MeshStandardMaterial({ map: cardTex ?? undefined, color: cardTex ? '#ffffff' : '#334155', roughness: 0.35 });
    return [side, side, top, side, side, side];
  }, [cardTex]);

  useFrame((s) => {
    const t = s.clock.elapsedTime;
    const target = st.cardSlot === 'EJECTED' ? F + 0.1 : st.cardSlot === 'INSERTING' ? F - 0.01 : F - 0.02;
    ze.current += (target - ze.current) * 0.09;
    if (grp.current) {
      grp.current.position.z = ze.current - 0.0315;
      const tiltTarget = st.cardSlot === 'EJECTED' ? 0.5 : 0;
      grp.current.rotation.x += (tiltTarget - grp.current.rotation.x) * 0.1;
      grp.current.visible = st.cardSlot !== 'EMPTY';
    }
    if (led.current) {
      let col = '#0a1a33';
      let k = 0.2;
      if (st.mode !== 'IN_SERVICE') {
        col = '#ef4444';
        k = 1;
      } else if (st.cardSlot === 'EJECTED') {
        col = '#fbbf24';
        k = 1.2 + Math.sin(t * 9) * 1;
      } else if (st.phase === 'IDLE') {
        col = '#38bdf8';
        k = 1.2 + Math.sin(t * 3) * 0.8;
      }
      led.current.emissive.set(col);
      led.current.emissiveIntensity = Math.max(k, 0);
    }
  });

  return (
    <group>
      <RoundedBox args={[0.24, 0.075, 0.014]} radius={0.006} position={[CARD.x, CARD.y, F + 0.005]}>
        <meshStandardMaterial color="#20262d" metalness={0.7} roughness={0.35} />
      </RoundedBox>
      <mesh position={[CARD.x, CARD.y, F + 0.0125]}>
        <boxGeometry args={[0.15, 0.018, 0.004]} />
        <meshStandardMaterial color="#000" roughness={0.9} />
      </mesh>
      <mesh position={[CARD.x, CARD.y + 0.026, F + 0.0125]}>
        <boxGeometry args={[0.2, 0.006, 0.003]} />
        <meshStandardMaterial ref={led} color="#05101f" emissive="#38bdf8" emissiveIntensity={0.5} />
      </mesh>
      <group ref={grp} position={[CARD.x, CARD.y - 0.004, 0]}>
        <mesh material={mats}>
          <boxGeometry args={[0.1, 0.002, 0.063]} />
        </mesh>
        <mesh
          visible
          position={[0, 0.01, 0]}
          onPointerDown={(e: ThreeEvent<PointerEvent>) => {
            e.stopPropagation();
            engine.takeCard();
          }}
          {...(st.cardSlot === 'EJECTED' ? hover : {})}
        >
          <boxGeometry args={[0.14, 0.04, 0.09]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      </group>
    </group>
  );
}

// ----------------------------------------------------------------------------- receipt printer
export function ReceiptPrinter({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const r = st.receipt;
  const paper = useRef<THREE.Mesh>(null);
  const led = useRef<THREE.MeshStandardMaterial>(null);
  const prog = useRef(0);
  const fall = useRef(0);
  const info = useMemo(() => (r.rows.length ? receiptTexture(r.rows, r.cols) : null), [r.id, r.rows.length]); // eslint-disable-line
  const slotY = RECEIPT.y;
  const clip = useMemo(() => new THREE.Plane(new THREE.Vector3(0, -1, 0), slotY - 0.004), [slotY]);

  useEffect(() => {
    if (r.status === 'PRINTING') {
      prog.current = 0;
      fall.current = 0;
    }
  }, [r.status, r.id]);

  useFrame((s, dt) => {
    const t = s.clock.elapsedTime;
    if (r.status === 'PRINTING') prog.current = Math.min(1, prog.current + dt / 2.0);
    else if (r.status === 'PRESENTED') prog.current = 1;
    if (r.status === 'TAKEN' || r.status === 'CUT') fall.current += dt * 0.9;
    if (paper.current && info) {
      const L = info.length;
      paper.current.visible = r.status !== 'NONE';
      paper.current.position.set(
        RECEIPT.x + (r.status === 'PRINTING' ? Math.sin(t * 70) * 0.0007 : 0),
        slotY - L * prog.current + L / 2 - fall.current,
        F + 0.014
      );
    }
    if (led.current) {
      const on = r.status === 'PRESENTED';
      led.current.emissive.set(on ? '#facc15' : '#05101f');
      led.current.emissiveIntensity = on ? 1.2 + Math.sin(t * 8) : r.status === 'PRINTING' ? 0.8 : 0.1;
    }
  });

  return (
    <group>
      <RoundedBox args={[0.2, 0.075, 0.014]} radius={0.006} position={[RECEIPT.x, RECEIPT.y, F + 0.005]}>
        <meshStandardMaterial color="#20262d" metalness={0.7} roughness={0.35} />
      </RoundedBox>
      <mesh position={[RECEIPT.x, RECEIPT.y - 0.004, F + 0.0125]}>
        <boxGeometry args={[0.12, 0.012, 0.004]} />
        <meshStandardMaterial color="#000" roughness={0.9} />
      </mesh>
      <mesh position={[RECEIPT.x, RECEIPT.y + 0.026, F + 0.0125]}>
        <boxGeometry args={[0.15, 0.006, 0.003]} />
        <meshStandardMaterial ref={led} color="#05101f" emissive="#05101f" emissiveIntensity={0.1} />
      </mesh>
      {info && (
        <mesh
          ref={paper}
          onPointerDown={(e: ThreeEvent<PointerEvent>) => {
            e.stopPropagation();
            engine.takeReceipt();
          }}
          {...(r.status === 'PRESENTED' ? hover : {})}
        >
          <planeGeometry args={[PAPER_W, info.length]} />
          <meshStandardMaterial map={info.texture} side={THREE.DoubleSide} roughness={0.95} clippingPlanes={[clip]} transparent alphaTest={0.5} />
        </mesh>
      )}
    </group>
  );
}

// ----------------------------------------------------------------------------- cash dispenser
const SHEET_W = 0.15;
const SHEET_L = 0.11;

// [atm_ui_ndc_monitor] Upgraded 3D CashDispenser with smooth animated cash-in deposit feeding
export function CashDispenser({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const d = st.dispenser;
  const dep = st.deposit;
  const shutter = useRef<THREE.Mesh>(null);
  const stack = useRef<THREE.Group>(null);
  const light = useRef<THREE.MeshStandardMaterial>(null);
  const open = useRef(0);
  const emerge = useRef(0);
  const feedPhase = useRef(0);
  const shutterClip = useMemo(() => new THREE.Plane(new THREE.Vector3(0, -1, 0), CASH.y + 0.0625), []);

  const textures = useMemo(() => {
    const m: Record<number, THREE.Texture> = {};
    [1000, 500, 200, 100, 50, 20, 10, 5, 2].forEach((v) => (m[v] = noteTexture(v)));
    return m;
  }, []);

  const depActive = st.phase === 'DEPOSIT' && (dep.status === 'COUNTING' || dep.status === 'STACKING' || dep.status === 'RETURNING');
  const depNoteCount = Object.values(dep.notes).reduce((a, b) => a + b, 0);

  const sheets = useMemo(() => {
    const sourceNotes = depActive
      ? Object.entries(dep.notes)
          .filter(([, cnt]) => cnt > 0)
          .map(([den, cnt]) => ({ denom: +den, count: cnt }))
      : d.notes;
    const total = sourceNotes.reduce((a, n) => a + n.count, 0);
    if (!total) return [] as { denom: number; jx: number; jz: number; rot: number }[];
    const maxSheets = 14;
    const out: { denom: number; jx: number; jz: number; rot: number }[] = [];
    sourceNotes.forEach((n) => {
      const k = Math.max(1, Math.round((n.count / total) * maxSheets));
      for (let i = 0; i < k; i++) out.push({ denom: n.denom, jx: (Math.random() - 0.5) * 0.008, jz: (Math.random() - 0.5) * 0.01, rot: (Math.random() - 0.5) * 0.05 });
    });
    return out.slice(0, maxSheets);
  }, [d.id, dep.id, depActive, depNoteCount]); // eslint-disable-line

  useEffect(() => {
    if (d.status === 'COUNTING') {
      open.current = 0;
      emerge.current = 0;
    }
  }, [d.status, d.id]);

  useEffect(() => {
    if (dep.status === 'COUNTING' || dep.status === 'STACKING') {
      emerge.current = 1.25;
      feedPhase.current = 0;
    } else if (dep.status === 'RETURNING') {
      emerge.current = 0.0;
    }
  }, [dep.status, dep.id, depNoteCount]);

  useFrame((s, dt) => {
    const t = s.clock.elapsedTime;
    const k = 1 - Math.pow(0.002, dt);
    const accepting = st.phase === 'DEPOSIT' && (dep.status === 'ACCEPTING' || dep.status === 'COUNTING' || dep.status === 'STACKING' || dep.status === 'RETURNING');
    open.current += ((d.status === 'PRESENTED' || accepting ? 1 : 0) - open.current) * k;

    let tgt = 0;
    let speed = k * 0.8;
    if (depActive) {
      if (dep.status === 'COUNTING' || dep.status === 'STACKING') {
        feedPhase.current += dt * 4.2;
        tgt = open.current > 0.65 ? -0.25 : 1.25;
        speed = k * 0.55;
      } else if (dep.status === 'RETURNING') {
        tgt = open.current > 0.75 ? 1.15 : 0;
        speed = k * 0.85;
      }
    } else if (d.status === 'PRESENTED') {
      tgt = open.current > 0.85 ? 1 : 0;
    } else if (d.status === 'TAKEN') {
      tgt = 2.2;
      speed = k * 1.4;
    } else if (d.status === 'RETRACTING') {
      tgt = 0;
    }
    emerge.current += (tgt - emerge.current) * speed;

    if (shutter.current) shutter.current.position.y = CASH.y + open.current * 0.085;
    if (stack.current) {
      const showDep = depActive && (dep.status === 'RETURNING' || emerge.current > 0.02);
      const showDisp = d.status === 'PRESENTED' || d.status === 'TAKEN' || d.status === 'RETRACTING';
      stack.current.visible = showDep || showDisp;
      const flutter = depActive && (dep.status === 'COUNTING' || dep.status === 'STACKING') ? Math.sin(feedPhase.current * 5) * 0.0035 : 0;
      stack.current.position.z = F + 0.02 + 0.12 * emerge.current;
      stack.current.position.y = CASH.y - 0.02 + flutter + (d.status === 'TAKEN' ? Math.min(emerge.current - 1, 1) * 0.05 : 0);
    }
    if (light.current) {
      const on = d.status === 'PRESENTED' || dep.status === 'STACKING';
      const counting = d.status === 'COUNTING' || dep.status === 'COUNTING';
      const invite = st.phase === 'DEPOSIT' && dep.status === 'ACCEPTING';
      light.current.emissive.set(on ? '#22ff88' : counting ? '#fbbf24' : invite ? '#38bdf8' : '#05101f');
      light.current.emissiveIntensity = on
        ? 1.1 + Math.sin(t * 9) * 0.6
        : counting
          ? 1.0 + Math.sin(t * 14) * 0.45
          : invite
            ? 0.9 + Math.sin(t * 4) * 0.4
            : 0.1;
    }
  });

  return (
    <group>
      {/* frame made of four bars so there is a real opening */}
      <RoundedBox args={[0.68, 0.03, 0.045]} radius={0.004} position={[0, CASH.y + 0.075, F + 0.02]}>
        <meshStandardMaterial color="#1c2128" metalness={0.7} roughness={0.35} />
      </RoundedBox>
      <RoundedBox args={[0.68, 0.03, 0.045]} radius={0.004} position={[0, CASH.y - 0.075, F + 0.02]}>
        <meshStandardMaterial color="#1c2128" metalness={0.7} roughness={0.35} />
      </RoundedBox>
      <RoundedBox args={[0.06, 0.18, 0.045]} radius={0.004} position={[-0.31, CASH.y, F + 0.02]}>
        <meshStandardMaterial color="#1c2128" metalness={0.7} roughness={0.35} />
      </RoundedBox>
      <RoundedBox args={[0.06, 0.18, 0.045]} radius={0.004} position={[0.31, CASH.y, F + 0.02]}>
        <meshStandardMaterial color="#1c2128" metalness={0.7} roughness={0.35} />
      </RoundedBox>
      {/* dark cavity */}
      <mesh position={[0, CASH.y, F + 0.002]}>
        <boxGeometry args={[0.56, 0.125, 0.004]} />
        <meshStandardMaterial color="#020305" roughness={1} />
      </mesh>
      {/* shutter slides up into the top bar */}
      <mesh ref={shutter} position={[0, CASH.y, F + 0.03]}>
        <boxGeometry args={[0.57, 0.125, 0.008]} />
        <meshStandardMaterial color="#4b5563" metalness={0.8} roughness={0.3} clippingPlanes={[shutterClip]} />
      </mesh>
      {/* status light under the slot */}
      <mesh position={[0, CASH.y - 0.098, F + 0.044]}>
        <boxGeometry args={[0.4, 0.008, 0.004]} />
        <meshStandardMaterial ref={light} color="#05101f" emissive="#05101f" emissiveIntensity={0.1} />
      </mesh>
      {/* notes */}
      <group ref={stack} position={[CASH.x, CASH.y, F]} visible={false}>
        {sheets.map((sh, i) => (
          <mesh key={`${d.id}-${i}`} position={[sh.jx, i * 0.0042 - sheets.length * 0.0021, sh.jz - SHEET_L / 2]} rotation={[0, sh.rot, 0]}>
            <boxGeometry args={[SHEET_W, 0.0032, SHEET_L]} />
            <meshStandardMaterial map={textures[sh.denom]} roughness={0.7} />
          </mesh>
        ))}
        <mesh
          position={[0, 0, -SHEET_L / 2]}
          onPointerDown={(e: ThreeEvent<PointerEvent>) => {
            e.stopPropagation();
            engine.takeCash();
          }}
          {...(d.status === 'PRESENTED' ? hover : {})}
        >
          <boxGeometry args={[0.22, 0.09, 0.14]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      </group>
    </group>
  );
}
