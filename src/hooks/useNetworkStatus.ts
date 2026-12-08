import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import { useEffect, useState } from 'react';
import { useSettingsStore } from '@/store/settingsStore';
import { isEffectivelyOnline as checkEffectivelyOnline, type NetworkSnapshot } from '@/sync/types';

export interface NetworkStatusState {
  isConnected: boolean;
  isInternetReachable: boolean | null;
  networkType: string;
  manualOfflineMode: boolean;
  isEffectivelyOnline: boolean;
  networkSnapshot: NetworkSnapshot;
}

function toSnapshot(state: Pick<NetInfoState, 'isConnected' | 'isInternetReachable' | 'type'>): NetworkSnapshot {
  return {
    isConnected: Boolean(state.isConnected),
    isInternetReachable: state.isInternetReachable ?? null,
    type: state.type ?? 'unknown',
  };
}

export function useNetworkStatus(): NetworkStatusState {
  const manualOfflineMode = useSettingsStore((s) => s.settings.manualOfflineMode);
  const [snapshot, setSnapshot] = useState<NetworkSnapshot>({
    isConnected: true,
    isInternetReachable: true,
    type: 'unknown',
  });

  useEffect(() => {
    let active = true;

    NetInfo.fetch()
      .then((initial) => {
        if (active) {
          setSnapshot(toSnapshot(initial));
        }
      })
      .catch(() => {
        if (active) {
          setSnapshot({
            isConnected: false,
            isInternetReachable: false,
            type: 'unknown',
          });
        }
      });

    const unsubscribe = NetInfo.addEventListener((next) => {
      if (active) {
        setSnapshot(toSnapshot(next));
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const isEffectivelyOnline = checkEffectivelyOnline(snapshot, { manualOfflineMode });

  return {
    isConnected: snapshot.isConnected,
    isInternetReachable: snapshot.isInternetReachable,
    networkType: snapshot.type,
    manualOfflineMode,
    isEffectivelyOnline,
    networkSnapshot: snapshot,
  };
}
