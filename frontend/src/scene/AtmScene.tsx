import { useMemo } from 'react';
import { Canvas } from '@react-three/fiber';
import { ContactShadows, Environment, Lightformer, OrbitControls, RoundedBox } from '@react-three/drei';
import type { AtmEngine } from '../atm/engine';
import { CameraRig } from './CameraRig';
import { FdkColumns, Keypad } from './Controls';
import { CardReader, CashDispenser, ReceiptPrinter } from './Peripherals';
import { ScreenMesh } from './ScreenMesh';
import { D, F, H, SCREEN, VIEWS, W, type ViewId } from './layout';
import { headerTexture } from './textures';
import { useAtm } from './hooks';

function Cabinet({ engine }: { engine: AtmEngine }) {
  const st = useAtm(engine);
  const header = useMemo(() => headerTexture(), []);
  const beacon = st.mode === 'IN_SERVICE' ? '#22c55e' : st.mode === 'SUPERVISOR' ? '#f59e0b' : '#ef4444';
  return (
    <group>
      <RoundedBox args={[W, H, D]} radius={0.02} smoothness={4} position={[0, H / 2, 0]}>
        <meshStandardMaterial color="#323941" metalness={0.65} roughness={0.42} />
      </RoundedBox>
      {/* fascia plate */}
      <RoundedBox args={[W - 0.04, H - 0.05, 0.012]} radius={0.005} position={[0, H / 2, D / 2 + 0.006]}>
        <meshStandardMaterial color="#4a525c" metalness={0.7} roughness={0.36} />
      </RoundedBox>
      {/* sign */}
      <mesh position={[0, 1.9, F + 0.003]}>
        <planeGeometry args={[0.96, 0.14]} />
        <meshBasicMaterial map={header} toneMapped={false} />
      </mesh>
      {/* screen bezel */}
      <RoundedBox args={[0.94, 0.64, 0.05]} radius={0.012} position={[0, SCREEN.y, F + 0.02]}>
        <meshStandardMaterial color="#1a2028" metalness={0.7} roughness={0.3} />
      </RoundedBox>
      {/* lower safe door */}
      <RoundedBox args={[0.96, 0.4, 0.016]} radius={0.008} position={[0, 0.2, F + 0.006]}>
        <meshStandardMaterial color="#3a424b" metalness={0.75} roughness={0.4} />
      </RoundedBox>
      {[0, 1, 2, 3, 4].map((i) => (
        <mesh key={i} position={[-0.3, 0.1 + i * 0.035, F + 0.016]}>
          <boxGeometry args={[0.28, 0.01, 0.004]} />
          <meshStandardMaterial color="#14181d" />
        </mesh>
      ))}
      <mesh position={[0.3, 0.2, F + 0.02]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.045, 0.045, 0.012, 32]} />
        <meshStandardMaterial color="#9aa3ad" metalness={0.9} roughness={0.25} />
      </mesh>
      <mesh position={[0.3, 0.2, F + 0.028]} rotation={[Math.PI / 2, 0, 0]}>
        <cylinderGeometry args={[0.012, 0.012, 0.012, 16]} />
        <meshStandardMaterial color="#111" />
      </mesh>
      {/* top beacon */}
      <mesh position={[0, H + 0.012, 0.1]}>
        <boxGeometry args={[0.16, 0.02, 0.1]} />
        <meshStandardMaterial color="#111" emissive={beacon} emissiveIntensity={1.6} />
      </mesh>
    </group>
  );
}

export function AtmScene({ engine, view, nonce }: { engine: AtmEngine; view: ViewId; nonce: number }) {
  const v = VIEWS.main;
  return (
    <Canvas
      dpr={[1, 2]}
      camera={{ fov: 30, position: v.pos, near: 0.05, far: 60 }}
      onCreated={({ gl }) => {
        gl.localClippingEnabled = true;
      }}
    >
      <color attach="background" args={['#0a0e13']} />
      <fog attach="fog" args={['#0a0e13', 7, 16]} />
      <ambientLight intensity={0.5} />
      <directionalLight position={[2.5, 4, 3.5]} intensity={1.7} />
      <pointLight position={[-1.5, 1.6, 2]} intensity={2.5} color="#9fd4ff" />
      <Environment resolution={256}>
        <Lightformer form="rect" intensity={3} position={[0, 4, 3]} scale={[8, 2, 1]} rotation-x={Math.PI / 2} />
        <Lightformer form="rect" intensity={2} position={[-4, 1.5, 2]} scale={[3, 3, 1]} rotation-y={Math.PI / 2} />
        <Lightformer form="rect" intensity={2} position={[4, 1.5, 2]} scale={[3, 3, 1]} rotation-y={-Math.PI / 2} />
      </Environment>

      {/* lobby */}
      <mesh position={[0, 2.5, -D / 2 - 0.35]}>
        <planeGeometry args={[14, 7]} />
        <meshStandardMaterial color="#18202a" roughness={0.9} />
      </mesh>
      <mesh position={[0, 2.35, -D / 2 - 0.34]}>
        <boxGeometry args={[5, 0.03, 0.03]} />
        <meshStandardMaterial color="#111" emissive="#7dd3fc" emissiveIntensity={2.2} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 1]}>
        <planeGeometry args={[16, 14]} />
        <meshStandardMaterial color="#10151b" roughness={0.55} metalness={0.25} />
      </mesh>
      <ContactShadows position={[0, 0.002, 0]} opacity={0.75} scale={5} blur={2.4} far={2.5} />

      <Cabinet engine={engine} />
      <ScreenMesh engine={engine} />
      <FdkColumns engine={engine} />
      <Keypad engine={engine} />
      <CardReader engine={engine} />
      <ReceiptPrinter engine={engine} />
      <CashDispenser engine={engine} />

      <OrbitControls
        makeDefault
        enablePan={false}
        target={v.tgt}
        minDistance={0.9}
        maxDistance={7}
        minAzimuthAngle={-1.0}
        maxAzimuthAngle={1.0}
        minPolarAngle={0.55}
        maxPolarAngle={1.75}
        enableDamping
      />
      <CameraRig view={view} nonce={nonce} />
    </Canvas>
  );
}
