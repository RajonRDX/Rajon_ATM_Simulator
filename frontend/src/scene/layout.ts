// All ATM geometry constants (metres-ish units). Front of the cabinet faces +Z.
export const W = 1.1;
export const H = 2.0;
export const D = 0.85;
export const Z0 = D / 2;
/** Front surface of the fascia plate. */
export const F = Z0 + 0.012;

export const SCREEN = { x: 0, y: 1.5, w: 0.7, h: 0.525, z: F + 0.047 };
export const FDK_X = 0.41;
export const FDK_Y = [0.19, 0.0633, -0.0633, -0.19]; // offsets from screen centre, top to bottom

export const CARD = { x: 0.3, y: 1.15 };
export const RECEIPT = { x: -0.3, y: 1.15 };
export const CASH = { x: 0, y: 0.5 };

export const SHELF = { y: 0.9, tilt: -0.5, z: F + 0.1 };

export type ViewId = 'main' | 'overview' | 'screen' | 'keypad' | 'card' | 'cash' | 'receipt';
export const VIEWS: Record<ViewId, { pos: [number, number, number]; tgt: [number, number, number] }> = {
  overview: { pos: [0.5, 1.5, 4.4], tgt: [0, 1.0, 0] },
  main: { pos: [0, 1.3, 3.5], tgt: [0, 1.22, 0.3] },
  screen: { pos: [0, 1.5, 1.75], tgt: [0, 1.5, 0.4] },
  keypad: { pos: [0, 1.2, 1.7], tgt: [0, 0.95, 0.45] },
  card: { pos: [0, 1.3, 2.4], tgt: [0, 1.12, 0.4] },
  cash: { pos: [0, 0.75, 1.75], tgt: [0, 0.55, 0.45] },
  receipt: { pos: [-0.25, 1.2, 1.35], tgt: [-0.3, 1.05, 0.45] }
};
