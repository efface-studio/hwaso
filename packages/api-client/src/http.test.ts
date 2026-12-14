import { describe, expect, it, vi } from 'vitest';
import { type ApiError, buildQuery, createHttp } from './http';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('buildQuery', () => {
  it('빈 값은 제외하고 배열은 콤마로 합친다', () => {
    expect(buildQuery({ q: 'a b', saleType: ['FIXED', 'AUCTION'], empty: '', none: undefined })).toBe(
      '?q=a+b&saleType=FIXED%2CAUCTION',
    );
  });
});

describe('createHttp', () => {
  it('서버 에러 본문을 ApiError 로 변환한다', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        json(400, { error: { code: 'BID_TOO_LOW', message: 'm', details: { minAmount: 1 } } }),
      );
    const http = createHttp({ baseUrl: 'http://x', getAccessToken: () => null, fetch });
    await expect(http.get('/a')).rejects.toMatchObject({
      status: 400,
      code: 'BID_TOO_LOW',
      details: { minAmount: 1 },
    });
  });

  it('401 이면 refresh 를 한 번만 호출하고 재시도한다 (동시 요청 포함)', async () => {
    let token = 'old';
    const refresh = vi.fn(async () => {
      token = 'new';
      return token;
    });
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const auth = (init.headers as Record<string, string>).Authorization;
      return auth === 'Bearer new'
        ? json(200, { ok: true })
        : json(401, { error: { code: 'UNAUTHORIZED', message: '' } });
    });
    const http = createHttp({
      baseUrl: 'http://x',
      getAccessToken: () => token,
      refresh,
      fetch: fetch as never,
    });
    const results = await Promise.all([http.get('/a'), http.get('/b'), http.get('/c')]);
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('JSON 이 아닌 5xx 는 INTERNAL 메시지로 감춘다', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('<html>stack</html>', { status: 502 }));
    const http = createHttp({ baseUrl: 'http://x', getAccessToken: () => null, fetch });
    const err = (await http.get('/a').catch((e) => e)) as ApiError;
    expect(err.code).toBe('INTERNAL');
    expect(err.message).toBe('잠시 문제가 발생했습니다. 다시 시도해주세요.');
  });
});

describe('재인증 (403 REAUTH_REQUIRED)', () => {
  const reauthRequired = () => json(403, { error: { code: 'REAUTH_REQUIRED', message: '본인 확인' } });
  const headerOf = (init: RequestInit) => (init.headers as Record<string, string>)['x-reauth-token'];

  it('동시 요청 2개가 막혀도 훅은 한 번만 부르고 둘 다 헤더를 붙여 재시도한다', async () => {
    const reauth = vi.fn(async () => 'rt-1');
    const fetch = vi.fn(async (_url: string, init: RequestInit) =>
      headerOf(init) === 'rt-1' ? json(200, { ok: true }) : reauthRequired(),
    );
    const http = createHttp({
      baseUrl: 'http://x',
      getAccessToken: () => 'a',
      reauth,
      fetch: fetch as never,
    });
    const results = await Promise.all([http.post('/a', {}), http.patch('/b', {})]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(reauth).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(4);
    // 받은 토큰은 저장되어 다음 요청에 바로 붙는다
    await http.post('/c', {});
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(headerOf(fetch.mock.calls[4]![1])).toBe('rt-1');
  });

  it('훅이 null 이면(취소) 403 REAUTH_REQUIRED 를 던지고 다시 보내지 않는다', async () => {
    const reauth = vi.fn(async () => null);
    const fetch = vi.fn(async () => reauthRequired());
    const http = createHttp({
      baseUrl: 'http://x',
      getAccessToken: () => 'a',
      reauth,
      fetch: fetch as never,
    });
    await expect(http.post('/a', {})).rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('직접 준 reauthToken 이 거부되면 훅을 부르지 않는다', async () => {
    const reauth = vi.fn(async () => 'rt-new');
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => reauthRequired());
    const http = createHttp({
      baseUrl: 'http://x',
      getAccessToken: () => 'a',
      reauth,
      fetch: fetch as never,
    });
    await expect(http.post('/a', {}, { reauthToken: 'mine' })).rejects.toMatchObject({
      code: 'REAUTH_REQUIRED',
    });
    expect(headerOf(fetch.mock.calls[0]![1])).toBe('mine');
    expect(reauth).not.toHaveBeenCalled();
  });

  it('setReauthToken 으로 저장한 토큰은 만료 전까지만 붙고, 거부되면 지우고 새로 받는다', async () => {
    const reauth = vi.fn(async () => 'fresh');
    const fetch = vi.fn(async (_url: string, init: RequestInit) =>
      headerOf(init) === 'fresh' ? json(200, { ok: true }) : reauthRequired(),
    );
    const http = createHttp({
      baseUrl: 'http://x',
      getAccessToken: () => 'a',
      reauth,
      fetch: fetch as never,
    });
    http.setReauthToken('expired', new Date(Date.now() - 1000).toISOString());
    await http.post('/a', {});
    expect(headerOf(fetch.mock.calls[0]![1])).toBeUndefined();

    http.setReauthToken('stale', new Date(Date.now() + 60_000).toISOString());
    await expect(http.post('/b', {})).resolves.toEqual({ ok: true });
    expect(headerOf(fetch.mock.calls[2]![1])).toBe('stale');
    expect(headerOf(fetch.mock.calls[3]![1])).toBe('fresh');
    expect(reauth).toHaveBeenCalledTimes(2);
  });

  it('다른 403 은 훅 없이 그대로 에러, 401 은 기존대로 refresh 후 재시도', async () => {
    const reauth = vi.fn(async () => 'rt');
    const refresh = vi.fn(async () => 'new');
    let token = 'old';
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/forbidden')) return json(403, { error: { code: 'FORBIDDEN', message: '' } });
      return (init.headers as Record<string, string>).Authorization === 'Bearer new'
        ? json(200, { ok: true })
        : json(401, { error: { code: 'INVALID_TOKEN', message: '' } });
    });
    const http = createHttp({
      baseUrl: 'http://x',
      getAccessToken: () => token,
      refresh: async () => {
        token = await refresh();
        return token;
      },
      reauth,
      fetch: fetch as never,
    });
    await expect(http.get('/forbidden')).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(http.get('/a')).resolves.toEqual({ ok: true });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(reauth).not.toHaveBeenCalled();
  });
});

describe('세션 경계와 요청 취소', () => {
  it('뒤늦은 401은 같은 세션에서 이미 갱신한 access 토큰을 사용한다', async () => {
    let token = 'first';
    const refresh = vi.fn(async () => 'unnecessary');
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => {
        token = 'rotated';
        return json(401, {});
      })
      .mockResolvedValueOnce(json(200, { ok: true }));
    const http = createHttp({
      baseUrl: 'http://x',
      getSessionVersion: () => 1,
      getAccessToken: () => token,
      refresh,
      fetch,
    });
    await expect(http.get('/orders')).resolves.toEqual({ ok: true });
    expect(refresh).not.toHaveBeenCalled();
    expect(fetch.mock.calls[1]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer rotated' });
  });

  it.each([200, 401, 403])('계정 전환 뒤 도착한 %i 응답을 버리고 재시도하지 않는다', async (status) => {
    let version = 1;
    const refresh = vi.fn();
    const reauth = vi.fn();
    const fetch = vi.fn(async () => json(status, { error: { code: 'REAUTH_REQUIRED', message: '확인' } }));
    const http = createHttp({
      baseUrl: 'http://x',
      getSessionVersion: () => version,
      getAccessToken: () => String(version),
      refresh,
      reauth,
      fetch,
    });
    const old = http.post('/orders', {});
    version++;
    await expect(old).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(reauth).not.toHaveBeenCalled();
  });

  it('계정이 바뀌면 본인 확인 중이던 요청과 토큰을 새 계정에서 쓰지 않는다', async () => {
    let version = 1;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json(403, { error: { code: 'REAUTH_REQUIRED', message: '확인' } }))
      .mockResolvedValueOnce(json(200, { ok: true }));
    const http = createHttp({
      baseUrl: 'http://x',
      getSessionVersion: () => version,
      getAccessToken: () => String(version),
      fetch,
      reauth: async () => {
        version++;
        return 'old-reauth';
      },
    });
    http.setReauthToken('expired');
    await expect(http.post('/secret')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(http.get('/me')).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]?.[1]?.headers).not.toHaveProperty('x-reauth-token');
  });

  it('갱신 중 계정이 바뀌어도 새 계정의 갱신 요청을 따로 보낸다', async () => {
    let version = 1;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(json(401, {}))
      .mockResolvedValueOnce(json(401, {}))
      .mockResolvedValueOnce(json(200, { ok: true }));
    let complete!: (token: string) => void;
    const pending = new Promise<string>((resolve) => {
      complete = resolve;
    });
    const refresh = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce('second');
    const http = createHttp({
      baseUrl: 'http://x',
      getSessionVersion: () => version,
      getAccessToken: () => String(version),
      refresh,
      fetch,
    });
    const old = http.post('/first');
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    version++;
    await expect(http.get('/second')).resolves.toEqual({ ok: true });
    complete('first');
    await expect(old).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('취소한 요청은 토큰이 갱신되어도 다시 전송하지 않는다', async () => {
    const ctrl = new AbortController();
    const fetch = vi.fn(async () => json(401, {}));
    const http = createHttp({
      baseUrl: 'http://x',
      getAccessToken: () => 'first',
      fetch,
      refresh: async () => {
        ctrl.abort();
        return 'second';
      },
    });
    await expect(http.get('/orders', undefined, ctrl.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledOnce();
  });
});
