import {
  ERROR_MESSAGES,
  REAUTH_HEADER,
  REAUTH_TTL_SEC,
  type ApiErrorBody,
  type ErrorCode,
} from '@shop/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export type Query = Record<string, string | number | boolean | string[] | null | undefined>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  signal?: AbortSignal;
  /** 401 시 토큰 갱신 후 재시도 (기본 true) */
  retryOnUnauthorized?: boolean;
  /**
   * 민감 작업 재인증 토큰을 직접 지정한다 (`x-reauth-token`). 지정하면 저장된 토큰 대신 이 값을 보내고,
   * 서버가 거부해도 `reauth` 훅을 부르지 않는다.
   */
  reauthToken?: string;
}

export interface HttpConfig {
  /** 예: https://api.shop.efface.dev/api/v1 */
  baseUrl: string;
  getAccessToken: () => string | null;
  /** 로그인·로그아웃마다 바뀌며, 같은 세션의 access 토큰 갱신 때는 유지한다. */
  getSessionVersion?: () => number;
  /** 새 access 토큰을 돌려준다. 실패 시 null (로그아웃 처리). */
  refresh?: () => Promise<string | null>;
  /** Web: 'include' (refresh 쿠키), Mobile: 'omit' */
  credentials?: RequestCredentials;
  fetch?: typeof fetch;
  /**
   * 서버가 403 REAUTH_REQUIRED 를 주면 호출된다. 사용자에게 본인 확인(생체·비밀번호·OTP)을 받아
   * `POST /auth/reauth` 로 얻은 재인증 토큰을 돌려준다. 사용자가 취소하면 null.
   * 동시에 여러 요청이 막혀도 한 번만 호출된다. 받은 토큰은 만료 전까지 저장되어 다음 요청에도 붙는다.
   */
  reauth?: () => Promise<string | null>;
}

/** 저장된 재인증 토큰을 만료 이 시간 전부터는 쓰지 않는다 (시계 오차·전송 시간) */
const REAUTH_SKEW_MS = 10_000;

export function buildQuery(query?: Query): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

async function toApiError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
  if (body?.error?.code)
    return new ApiError(res.status, body.error.code, body.error.message, body.error.details);
  const code: ErrorCode =
    res.status === 429 ? 'RATE_LIMITED' : res.status >= 500 ? 'INTERNAL' : 'VALIDATION_FAILED';
  return new ApiError(res.status, code, ERROR_MESSAGES[code]);
}

export function createHttp(config: HttpConfig) {
  const doFetch = config.fetch ?? globalThis.fetch.bind(globalThis);
  // 계정이 바뀌면 진행 중인 갱신·본인 확인도 이전 세션에 남겨 둔다.
  type Session = {
    version: number | undefined;
    refreshing?: Promise<string | null>;
    reauthing?: Promise<string | null>;
    reauth?: { token: string; expiresAt: number };
  };
  let current: Session = { version: config.getSessionVersion?.() };
  function session(): Session {
    const version = config.getSessionVersion?.();
    if (version !== current.version) current = { version };
    return current;
  }

  const setReauthToken = (token: string | null, expiresAt?: string) => {
    const exp = expiresAt ? Date.parse(expiresAt) : Date.now() + REAUTH_TTL_SEC * 1000;
    session().reauth = token && Number.isFinite(exp) ? { token, expiresAt: exp } : undefined;
  };

  function cachedReauth(auth: Session) {
    if (auth.reauth && auth.reauth.expiresAt - REAUTH_SKEW_MS > Date.now()) return auth.reauth.token;
    auth.reauth = undefined;
    return null;
  }

  function reauthOnce(auth: Session) {
    auth.reauthing ??= (config.reauth?.() ?? Promise.resolve(null))
      .then((token) => {
        if (token && auth === session() && auth.reauth?.token !== token) setReauthToken(token);
        return token;
      })
      .finally(() => {
        auth.reauthing = undefined;
      });
    return auth.reauthing;
  }

  function refreshOnce(auth: Session) {
    auth.refreshing ??= (config.refresh?.() ?? Promise.resolve(null)).finally(() => {
      auth.refreshing = undefined;
    });
    return auth.refreshing;
  }

  async function send(
    method: string,
    path: string,
    opts: RequestOptions,
    token: string | null,
    reauthToken: string | null,
  ): Promise<Response> {
    const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
    const headers: Record<string, string> = { Accept: 'application/json', 'X-Requested-With': 'shop' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (reauthToken) headers[REAUTH_HEADER] = reauthToken;
    if (opts.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
    try {
      return await doFetch(`${config.baseUrl}${path}${buildQuery(opts.query)}`, {
        method,
        headers,
        body:
          opts.body === undefined ? undefined : isForm ? (opts.body as FormData) : JSON.stringify(opts.body),
        credentials: config.credentials ?? 'omit',
        signal: opts.signal,
      });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      throw new ApiError(0, 'INTERNAL', '네트워크 연결을 확인해주세요.');
    }
  }

  async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const auth = session();
    function assertActive() {
      if (opts.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      if (session() !== auth) throw new ApiError(401, 'UNAUTHORIZED', ERROR_MESSAGES.UNAUTHORIZED);
    }

    async function sendWithRefresh(reauth: string | null) {
      assertActive();
      const initial = config.getAccessToken();
      const response = await send(method, path, opts, initial, reauth);
      assertActive();
      if (response.status !== 401 || opts.retryOnUnauthorized === false || !config.refresh) return response;
      // 늦게 온 401이라면 같은 세션에서 이미 회전한 토큰을 다시 쓴다.
      const latest = config.getAccessToken();
      const token =
        auth.version !== undefined && latest && latest !== initial ? latest : await refreshOnce(auth);
      assertActive();
      return token ? send(method, path, opts, token, reauth) : response;
    }

    const reauthToken = opts.reauthToken ?? cachedReauth(auth);
    let res = await sendWithRefresh(reauthToken);
    assertActive();
    if (res.status === 403 && !opts.reauthToken && config.reauth) {
      const error = await toApiError(res);
      assertActive();
      if (error.code !== 'REAUTH_REQUIRED') throw error;
      if (auth.reauth?.token === reauthToken) auth.reauth = undefined;
      const confirmed = cachedReauth(auth) ?? (await reauthOnce(auth));
      assertActive();
      if (!confirmed) throw new ApiError(403, 'REAUTH_REQUIRED', ERROR_MESSAGES.REAUTH_REQUIRED);
      res = await sendWithRefresh(confirmed);
      assertActive();
    }
    if (!res.ok) throw await toApiError(res);
    if (res.status === 204) return undefined as T;
    const body = (await res.json()) as T;
    assertActive();
    return body;
  }

  type Opts = Omit<RequestOptions, 'body'>;
  return {
    request,
    setReauthToken,
    get: <T>(path: string, query?: Query, signal?: AbortSignal) => request<T>('GET', path, { query, signal }),
    post: <T>(path: string, body?: unknown, opts?: Opts) => request<T>('POST', path, { ...opts, body }),
    put: <T>(path: string, body?: unknown, opts?: Opts) => request<T>('PUT', path, { ...opts, body }),
    patch: <T>(path: string, body?: unknown, opts?: Opts) => request<T>('PATCH', path, { ...opts, body }),
    delete: <T>(path: string, body?: unknown, opts?: Opts) => request<T>('DELETE', path, { ...opts, body }),
  };
}

export type Http = ReturnType<typeof createHttp>;
