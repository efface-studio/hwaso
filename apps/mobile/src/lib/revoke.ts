import { serialQueue } from './serial';

interface Storage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

type Logout = { refreshToken: string; pushToken?: string };
const KEY = 'hwaso.session.revoke';
const enqueue = serialQueue();

async function readQueue(secure: Storage): Promise<Logout[]> {
  const saved = await secure.get(KEY);
  if (!saved) return [];
  try {
    const parsed: unknown = JSON.parse(saved);
    // 이전 버전은 마지막 한 건만 저장했다.
    return (Array.isArray(parsed) ? parsed : [parsed]).filter(
      (v): v is Logout =>
        typeof v?.refreshToken === 'string' &&
        !!v.refreshToken &&
        (v.pushToken === undefined || typeof v.pushToken === 'string'),
    );
  } catch {
    return [];
  }
}

/** 오프라인 로그아웃은 기기에 먼저 기록하고, 성공한 건만 지운다. 네트워크를 기다리며 키체인을 잠그지 않는다. */
export function createRevoker(
  secure: Storage,
  logout: (refreshToken: string, pushToken?: string) => Promise<void>,
) {
  const sending = new Set<string>();
  async function send({ refreshToken, pushToken }: Logout) {
    if (sending.has(refreshToken)) return;
    sending.add(refreshToken);
    try {
      await logout(refreshToken, pushToken);
      await enqueue(async () => {
        const rest = (await readQueue(secure)).filter((item) => item.refreshToken !== refreshToken);
        if (rest.length) await secure.set(KEY, JSON.stringify(rest));
        else await secure.remove(KEY);
      });
    } catch {
      // 다음 실행에서 재전송
    } finally {
      sending.delete(refreshToken);
    }
  }

  return {
    async retry() {
      const pending = await enqueue(() => readQueue(secure)).catch(() => []);
      for (const item of pending) void send(item);
    },
    async revoke(refreshToken: string, pushToken?: string) {
      const item = { refreshToken, pushToken };
      await enqueue(async () => {
        const pending = await readQueue(secure);
        if (!pending.some((v) => v.refreshToken === refreshToken)) {
          await secure.set(KEY, JSON.stringify([...pending, item]));
        }
      }).catch(() => undefined);
      void send(item);
    },
  };
}
