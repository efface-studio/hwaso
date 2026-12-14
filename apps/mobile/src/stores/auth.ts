import type { AuthTokens, MeDto } from '@shop/shared';
import { create } from 'zustand';
import { secure } from '@/lib/secure';
import { serialQueue } from '@/lib/serial';

export const REFRESH_KEY = 'hwaso.refresh';
/**
 * 자동 로그인을 끈 세션 표시. 있으면 다음 실행 때 세션을 이어 쓰지 않고 서버 세션까지 끝낸다 (lib/api restoreSession).
 * refresh 토큰은 그대로 키체인에 둔다 — 같은 실행 안의 토큰 갱신과 다음 실행의 서버 로그아웃에 필요하다
 */
export const EPHEMERAL_KEY = 'hwaso.session.ephemeral';

interface AuthState {
  /** access 토큰은 메모리, refresh 토큰은 SecureStore (docs/AUTH.md) */
  accessToken: string | null;
  user: MeDto | null;
  /** 앱 시작 시 refresh 시도가 끝났는지 */
  ready: boolean;
  /** 자동 로그인: false 면 이번 실행 동안만 로그인 상태를 유지한다 (로그인 화면에서 고른다) */
  persistent: boolean;
  /** 로그인·로그아웃 경계. 같은 세션 안에서 토큰만 회전할 때는 유지한다. */
  version: number;
  setSession: (t: AuthTokens, refreshVersion?: number) => Promise<void>;
  setUser: (user: MeDto) => void;
  setPersistent: (v: boolean) => void;
  clear: () => Promise<string | null>;
  markReady: () => void;
}

/** 표시를 이미 맞춰 둔 값 — 토큰을 갱신할 때마다 키체인을 다시 쓰지 않게 */
let ephemeralStored: boolean | null = null;
export const sessionStorageQueue = serialQueue();

export const useAuthStore = create<AuthState>((set, get) => ({
  accessToken: null,
  user: null,
  ready: false,
  persistent: true,
  version: 0,
  setSession: (t, refreshVersion) => {
    const version = refreshVersion ?? get().version;
    const ephemeral = !get().persistent;
    return sessionStorageQueue(async () => {
      if (get().version !== version) return;
      if (t.refreshToken) {
        // 자동 로그인 해제 표시는 토큰보다 먼저 기록한다. 중간에 앱이 종료되어도 이어 쓰지 않는다.
        if (ephemeral && !ephemeralStored) {
          await secure.set(EPHEMERAL_KEY, '1');
          ephemeralStored = true;
        }
        await secure.set(REFRESH_KEY, t.refreshToken);
        if (!ephemeral && ephemeralStored !== false) {
          await secure.remove(EPHEMERAL_KEY);
          ephemeralStored = false;
        }
      }
      if (get().version !== version) return;
      set({
        accessToken: t.accessToken,
        user: t.user,
        ready: true,
        version: refreshVersion === undefined ? version + 1 : version,
      });
    });
  },
  setUser: (user) => {
    if (get().user?.id === user.id) set({ user });
  },
  setPersistent: (persistent) => set({ persistent }),
  clear: () => {
    // 네트워크와 키체인을 기다리는 동안에도 이전 계정으로 요청을 보낼 수 없게 한다.
    set({ accessToken: null, user: null, ready: true, version: get().version + 1 });
    return sessionStorageQueue(async () => {
      const token = await secure.get(REFRESH_KEY).catch(() => null);
      try {
        await secure.remove(REFRESH_KEY);
        await secure.remove(EPHEMERAL_KEY);
        ephemeralStored = false;
      } catch {
        // 저장소 문제로 토큰을 지우지 못했으면 다음 시작 때 복구하지 않도록 표시한다.
        ephemeralStored = null;
        await secure.set(EPHEMERAL_KEY, '1').catch(() => undefined);
      }
      return token;
    });
  },
  markReady: () => set({ ready: true }),
}));
