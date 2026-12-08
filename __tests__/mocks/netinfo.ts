export type NetInfoStateType = 'unknown' | 'none' | 'cellular' | 'wifi' | 'ethernet' | 'other';

export interface NetInfoState {
  type: NetInfoStateType;
  isConnected: boolean | null;
  isInternetReachable: boolean | null;
}

let currentState: NetInfoState = {
  type: 'wifi',
  isConnected: true,
  isInternetReachable: true,
};

const listeners = new Set<(state: NetInfoState) => void>();

export function addEventListener(listener: (state: NetInfoState) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function fetch(): Promise<NetInfoState> {
  return { ...currentState };
}

export function __setMockNetInfoState(state: Partial<NetInfoState>): void {
  currentState = { ...currentState, ...state };
  for (const listener of listeners) {
    listener({ ...currentState });
  }
}

export default {
  addEventListener,
  fetch,
};
