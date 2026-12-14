import { focusManager } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import { useSyncExternalStore } from 'react';

const subscribe = (notify: () => void) => focusManager.subscribe(notify);
const isForeground = () => focusManager.isFocused();

/** 탭·스택과 앱 자체가 모두 활성화됐을 때만 화면별 실시간 작업을 실행한다. */
export function useScreenActive() {
  const focused = useIsFocused();
  const foreground = useSyncExternalStore(subscribe, isForeground, isForeground);
  return focused && foreground;
}
