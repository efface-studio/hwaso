import type { UseUpdatesReturnType } from 'expo-updates';

const RECHECK_MS = 15 * 60_000;
const RETRY_MS = 60_000;
type NativeState = Pick<
  UseUpdatesReturnType,
  'isStartupProcedureRunning' | 'isChecking' | 'isDownloading' | 'isRestarting' | 'isUpdatePending'
>;

interface UpdateClient {
  checkForUpdateAsync: () => Promise<{
    isAvailable: boolean;
    isRollBackToEmbedded: boolean;
    manifest?: { id?: string };
  }>;
  fetchUpdateAsync: () => Promise<unknown>;
  isEmergencyLaunch: boolean;
}

/** 시작 시에는 네이티브가 확인한다. 복귀와 네트워크 재연결이 겹쳐도 한 번만 요청한다. */
export function createOtaRefresh(client: UpdateClient, now = Date.now) {
  let nextCheck = now() + RECHECK_MS;
  let busy = false;
  return async (state: NativeState, pendingId: string | undefined, canFetch: () => boolean) => {
    if (
      busy ||
      state.isStartupProcedureRunning ||
      state.isChecking ||
      state.isDownloading ||
      state.isRestarting ||
      now() < nextCheck ||
      !canFetch()
    )
      return;
    busy = true;
    try {
      nextCheck = now() + RECHECK_MS;
      // 이미 받은 버전이 있으면 새 긴급 배포·되돌리기만 받고, 복구 실행에서는 실패 이력도 확인한다.
      if (state.isUpdatePending || client.isEmergencyLaunch) {
        const update = await client.checkForUpdateAsync();
        if (!update.isAvailable && !update.isRollBackToEmbedded) return;
        if (
          state.isUpdatePending &&
          (update.isRollBackToEmbedded ? !pendingId : pendingId === update.manifest?.id)
        )
          return;
        if (!canFetch()) {
          nextCheck = 0;
          return;
        }
      }
      // fetch 자체가 서명된 매니페스트를 조회하고 새 버전이 있을 때만 파일을 받는다.
      await client.fetchUpdateAsync();
    } catch {
      // 주기적으로 깨우지 않고 다음 복귀·재연결 때만 재시도한다.
      nextCheck = now() + RETRY_MS;
    } finally {
      busy = false;
    }
  };
}
