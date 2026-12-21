import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { createAssetUploader } from '../scripts/ota-assets';
import { createOtaRefresh } from '../src/lib/ota-refresh';

test('테스트와 운영 주소를 번갈아 빌드할 때 변환 캐시는 같은 환경에서만 재사용한다', () => {
  const fromApp = createRequire(import.meta.url);
  const metro = fromApp.resolve('../metro.config.js');
  const previous = process.env.EXPO_PUBLIC_API_URL;
  function version(url: string) {
    process.env.EXPO_PUBLIC_API_URL = url;
    delete fromApp.cache[metro];
    const config: { cacheVersion: string } = fromApp(metro);
    return config.cacheVersion;
  }
  try {
    const qa = version('http://127.0.0.1:4000/api/v1');
    assert.notEqual(qa, version('https://shop.example/api/v1'));
    assert.equal(qa, version('http://127.0.0.1:4000/api/v1'));
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_API_URL;
    else process.env.EXPO_PUBLIC_API_URL = previous;
    delete fromApp.cache[metro];
  }
});

const idle = {
  isChecking: false,
  isDownloading: false,
  isStartupProcedureRunning: false,
  isRestarting: false,
  isUpdatePending: false,
};
const pending = { ...idle, isUpdatePending: true };
const online = () => true;
function setup() {
  let clock = 0;
  const calls: string[] = [];
  const client = {
    isEmergencyLaunch: false,
    async checkForUpdateAsync() {
      calls.push('check');
      return { isAvailable: true, isRollBackToEmbedded: false, manifest: { id: 'latest' } };
    },
    async fetchUpdateAsync() {
      calls.push('fetch');
    },
  };
  const refresh = createOtaRefresh(client, () => clock);
  return { client, calls, refresh, advance: (ms = 900_000) => (clock += ms) };
}

test('네이티브 시작·오프라인·복귀 직후에는 중복 확인하지 않고 15분 후 한 요청만 한다', async () => {
  const { refresh, advance, calls } = setup();
  advance(899_999);
  await refresh(idle, undefined, online);
  advance(1);
  for (const flag of ['isChecking', 'isStartupProcedureRunning', 'isRestarting', 'isDownloading']) {
    await refresh({ ...idle, [flag]: true }, undefined, online);
  }
  await refresh(idle, undefined, () => false);
  assert.deepEqual(calls, []);
  await Promise.all([refresh(idle, undefined, online), refresh(idle, undefined, online)]);
  await refresh(idle, undefined, online);
  assert.deepEqual(calls, ['fetch']);
});

test('이미 받은 버전은 재다운로드하지 않고 새 긴급 버전과 되돌리기는 확인한다', async () => {
  const { refresh, client, calls, advance } = setup();
  advance();
  await refresh(pending, 'latest', online);
  assert.deepEqual(calls, ['check']);
  advance();
  await refresh(pending, 'older', online);
  assert.deepEqual(calls, ['check', 'check', 'fetch']);
  client.checkForUpdateAsync = async () => ({
    isAvailable: false,
    isRollBackToEmbedded: true,
    manifest: { id: '' },
  });
  advance();
  await refresh(pending, 'latest', online);
  advance();
  await refresh(pending, undefined, online);
  assert.equal(calls.filter((v) => v === 'fetch').length, 2);
});

test('이전 실행이 실패했다면 네이티브의 재실행 판정을 거친다', async () => {
  const { refresh, client, calls, advance } = setup();
  client.isEmergencyLaunch = true;
  client.checkForUpdateAsync = async () => ({
    isAvailable: false,
    isRollBackToEmbedded: false,
    manifest: { id: '' },
  });
  advance();
  await refresh(idle, undefined, online);
  assert.deepEqual(calls, []);
});

test('느린 네트워크에서도 요청은 하나만 유지하고 실패 후 복귀 시 재시도한다', async () => {
  const { refresh, client, advance } = setup();
  let attempts = 0;
  const waiting = Promise.withResolvers<void>();
  client.fetchUpdateAsync = () => {
    attempts++;
    return waiting.promise;
  };
  advance();
  const first = refresh(idle, undefined, online);
  advance();
  await refresh(idle, undefined, online);
  waiting.reject(new Error('offline'));
  await first;
  advance(59_999);
  await refresh(idle, undefined, online);
  assert.equal(attempts, 1);
  advance(1);
  await refresh(idle, undefined, online);
  assert.equal(attempts, 2);
});

test('같은 export의 공통 파일과 동시 업로드만 재사용하고 실패·다른 확장자는 다시 보낸다', async () => {
  let requests = 0;
  const upload = createAssetUploader(async (file, contentType, fileExtension) => {
    if (++requests === 1) throw new Error('upload failed');
    return { hash: file, key: file, contentType, fileExtension, url: 'https://example.org/' + file };
  });
  const shared = () => upload('a', 'image/png', '.png');
  await assert.rejects(shared(), /upload failed/);
  const [one, two] = await Promise.all([shared(), shared()]);
  assert.equal(one, two);
  assert.equal(await shared(), one);
  assert.equal(requests, 2);
  await upload('a', 'image/webp', '.webp');
  await upload('b', 'image/png', '.png');
  assert.equal(requests, 4);
});
