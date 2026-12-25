import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { DevicesEngine, DevicesSnapshot } from './devices-engine';

const DevicesEngineContext = createContext<DevicesEngine | null>(null);

export interface DevicesProviderProps {
  engine: DevicesEngine;
  children: ReactNode;
}

export function DevicesProvider({ engine, children }: DevicesProviderProps) {
  return <DevicesEngineContext.Provider value={engine}>{children}</DevicesEngineContext.Provider>;
}

export function useDevicesEngine(): DevicesEngine {
  const engine = useContext(DevicesEngineContext);
  if (!engine) throw new Error('useDevicesEngine must be used inside DevicesProvider');
  return engine;
}

export function useDevicesSnapshot(): DevicesSnapshot {
  const engine = useDevicesEngine();
  return useSyncExternalStore(
    (listener) => engine.subscribe(listener),
    () => engine.getSnapshot(),
    () => engine.getSnapshot(),
  );
}
