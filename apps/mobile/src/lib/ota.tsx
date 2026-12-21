import { onlineManager } from '@tanstack/react-query';
import * as Updates from 'expo-updates';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AppState } from 'react-native';

import { createOtaRefresh } from './ota-refresh';

const canFetch = () => AppState.currentState === 'active' && onlineManager.isOnline();

/** 서버가 매니페스트 extra.critical 로 표시한 업데이트 (docs/MOBILE_RELEASE.md 「OTA 업데이트」) */
function isCritical(update: Updates.UseUpdatesReturnType['downloadedUpdate']): boolean {
  const extra: unknown = update?.manifest && 'extra' in update.manifest ? update.manifest.extra : undefined;
  return typeof extra === 'object' && extra !== null && 'critical' in extra && extra.critical === true;
}

/**
 * OTA 업데이트: 실행할 때(네이티브가 확인)와 앱으로 돌아올 때 새 JS 번들을 조용히 받아 두고, 다음 실행 때 적용한다.
 * 긴급 업데이트만 받는 즉시 알리고 다시 시작한다. 개발 빌드·설정이 없는 빌드에서는 아무것도 하지 않는다.
 */
export function OtaSync() {
  const { t: tr } = useTranslation();
  const {
    isUpdatePending,
    downloadedUpdate,
    isStartupProcedureRunning,
    isChecking,
    isDownloading,
    isRestarting,
  } = Updates.useUpdates();
  const [refresh] = useState(() => createOtaRefresh(Updates));
  const pendingId = downloadedUpdate?.updateId;
  const alerted = useRef(false);

  useEffect(() => {
    if (!Updates.isEnabled || __DEV__) return;
    const resume = () =>
      void refresh(
        { isStartupProcedureRunning, isChecking, isDownloading, isRestarting, isUpdatePending },
        pendingId,
        canFetch,
      );
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') resume();
    });
    const unsubscribe = onlineManager.subscribe((online) => {
      if (online) resume();
    });
    return () => {
      sub.remove();
      unsubscribe();
    };
  }, [
    refresh,
    isStartupProcedureRunning,
    isChecking,
    isDownloading,
    isRestarting,
    isUpdatePending,
    pendingId,
  ]);

  const critical = isUpdatePending && !isStartupProcedureRunning && isCritical(downloadedUpdate);
  useEffect(() => {
    if (!critical) return;
    const show = () => {
      if (AppState.currentState !== 'active' || alerted.current) return;
      alerted.current = true;
      Alert.alert(tr('update.criticalTitle'), tr('update.criticalMessage'), [
        {
          text: tr('update.restart'),
          onPress: () =>
            void Updates.reloadAsync().catch(() => {
              alerted.current = false;
            }),
        },
      ]);
    };
    show();
    const sub = AppState.addEventListener('change', show);
    return () => sub.remove();
  }, [critical, tr]);

  return null;
}
