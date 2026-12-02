import { useSyncExternalStore } from 'react';
import type { AtmEngine } from '../atm/engine';
import type { AtmState } from '../atm/types';

export function useAtm(engine: AtmEngine): AtmState {
  return useSyncExternalStore(engine.subscribe, engine.getState, engine.getState);
}

export const hover = {
  onPointerOver: () => {
    document.body.style.cursor = 'pointer';
  },
  onPointerOut: () => {
    document.body.style.cursor = 'auto';
  }
};
