import { ApiError, createApiClient } from '@shop/api-client';
import { withDemo } from '@/demo/demo-fetch';
import { EPHEMERAL_KEY, REFRESH_KEY, sessionStorageQueue, useAuthStore } from '@/stores/auth';
import { env } from './env';
import { biometricKey, requestReauth, useReauth } from './reauth';
import { createRevoker } from './revoke';
import { secure } from './secure';
import { uploadAwareFetch } from './upload-fetch';

let inflight: { version: number; promise: Promise<string | null> } | null = null;
const sessionVersion = () => useAuthStore.getState().version;

// React Native 에서 AbortSignal.timeout 을 지원하지 않는 버전도 있다.
async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** 같은 세션은 동시에 한 번만 갱신한다. 다른 계정의 진행 중인 요청은 기다리지 않는다. */
export function refreshAccessToken(): Promise<string | null> {
  const version = sessionVersion();
  if (inflight?.version === version) return inflight.promise;
  const promise = doRefresh(version).finally(() => {
    if (inflight?.promise === promise) inflight = null;
  });
  inflight = { version, promise };
  return promise;
}

async function doRefresh(version: number): Promise<string | null> {
  const { user } = useAuthStore.getState();
  if (!user && version !== 0) return null;
  try {
    const [token, ephemeral] = await sessionStorageQueue(() =>
      Promise.all([secure.get(REFRESH_KEY), user ? null : secure.get(EPHEMERAL_KEY)]),
    );
    if (version !== sessionVersion()) return null;
    if (ephemeral) {
      await logout();
      return null;
    }
    if (!token) return null;
    const tokens = await withTimeout((signal) => api.auth.refresh(token, signal));
    if (version !== sessionVersion()) return null;
    if (user && user.id !== tokens.user.id) {
      await clearDeviceSession();
      return null;
    }
    await useAuthStore.getState().setSession(tokens, version);
    return version === sessionVersion() ? tokens.accessToken : null;
  } catch (e) {
    // 네트워크 오류·시간 초과는 다음에 다시 시도한다.
    if (version === sessionVersion() && e instanceof ApiError && (e.status === 401 || e.status === 403)) {
      await clearDeviceSession();
    }
    return null;
  }
}

const transport = {
  baseUrl: env.apiUrl,
  // 사진 업로드는 XHR, 시연 데이터는 개발·시연 빌드에서만 사용한다.
  fetch: withDemo(uploadAwareFetch),
};
export const api = createApiClient({
  ...transport,
  credentials: 'omit',
  getAccessToken: () => useAuthStore.getState().accessToken,
  getSessionVersion: sessionVersion,
  refresh: refreshAccessToken,
  reauth: requestReauth,
});

useAuthStore.subscribe((state, previous) => {
  if (state.version === previous.version) return;
  api.setReauthToken(null);
  useReauth.getState().pending?.(null);
});

// 오프라인에서 보류된 로그아웃에 새 계정의 access·재인증 토큰이 실리지 않도록 분리한다.
const anonymous = createApiClient({ ...transport, credentials: 'omit', getAccessToken: () => null });
const revoker = createRevoker(secure, (refresh, push) =>
  withTimeout((signal) => anonymous.auth.logout(refresh, push, signal)),
);

export async function restoreSession(): Promise<void> {
  void revoker.retry();
  await refreshAccessToken();
  useAuthStore.getState().markReady();
}

/** 탈퇴·세션 만료 때도 이 기기의 본인 확인 키와 푸시 리스너까지 정리한다. */
export async function clearDeviceSession() {
  const [refreshToken, pushToken] = await Promise.all([
    useAuthStore.getState().clear(),
    import('./push').then((m) => m.takeSavedPushToken()).catch(() => null),
    biometricKey.clear().catch(() => undefined),
  ]);
  return { refreshToken, pushToken };
}

export async function logout() {
  const { refreshToken, pushToken } = await clearDeviceSession();
  if (refreshToken) await revoker.revoke(refreshToken, pushToken ?? undefined);
}
