import assert from 'node:assert/strict';
import { setImmediate as nextTick } from 'node:timers/promises';
import { test } from 'node:test';
import { defaultAuction, emptyDraft } from '@shop/shared';
import { parseSearches, recentSearchKey } from '../src/lib/recent-searches';
import { createRevoker } from '../src/lib/revoke';
import { createSellDraft } from '../src/lib/sell-draft';
import { serialQueue } from '../src/lib/serial';

function memoryStorage() {
  const items = new Map<string, string>();
  const get = async (key: string) => items.get(key) ?? null;
  const set = async (key: string, value: string) => {
    items.set(key, value);
  };
  const remove = async (key: string) => {
    items.delete(key);
  };
  return { items, get, set, remove, getItem: get, setItem: set, removeItem: remove };
}

const draft = (title: string) => ({ d: { ...emptyDraft(), title }, auction: defaultAuction() });

test('서로 다른 사용자와 비회원의 최근 검색어를 분리하고 손상된 데이터는 건너뛴다', () => {
  assert.equal(
    new Set([recentSearchKey(), recentSearchKey('guest'), recentSearchKey('a'), 'hwaso.recentSearches']).size,
    4,
  );
  assert.deepEqual(parseSearches(null), []);
  assert.deepEqual(parseSearches('{'), []);
  assert.deepEqual(parseSearches('{}'), []);
  assert.deepEqual(parseSearches('["도자기",false,1,null,"","도자기","회화"]'), ['도자기', '회화']);
  assert.equal(parseSearches(JSON.stringify(Array.from({ length: 20 }, (_, i) => String(i)))).length, 10);
});

test('공용 초안은 그대로 두고 저장자만 자기 초안을 복구한다', async () => {
  const storage = memoryStorage();
  const legacy = JSON.stringify(draft('공용'));
  storage.items.set('hwaso.sell-draft', legacy);
  const a = createSellDraft(storage, 'a');
  const b = createSellDraft(storage, 'b');
  assert.equal(await a.load(), null);
  a.schedule(draft('첫 사용자'));
  a.flush();
  assert.equal(await b.load(), null);
  b.schedule(draft('두 번째 사용자'));
  b.flush();
  assert.equal((await a.load())?.d.title, '첫 사용자');
  await a.discard();
  assert.equal((await b.load())?.d.title, '두 번째 사용자');
  assert.equal(storage.items.get('hwaso.sell-draft'), legacy);
});

test('연속 입력 100회 후 화면 종료 시 가장 최근 초안만 한 번 저장한다', async () => {
  const storage = memoryStorage();
  let writes = 0;
  storage.setItem = async (key, value) => {
    writes++;
    await storage.set(key, value);
  };
  const a = createSellDraft(storage, 'a');
  for (let i = 1; i <= 100; i++) a.schedule(draft(String(i)));
  assert.equal(writes, 0);
  a.flush();
  a.flush();
  assert.equal((await createSellDraft(storage, 'a').load())?.d.title, '100');
  assert.equal(writes, 1);
});

test('잠시 멈추면 저장하고 등록·초기화 뒤 대기 중인 저장으로 초안을 되살리지 않는다', async () => {
  const storage = memoryStorage();
  const a = createSellDraft(storage, 'a');
  a.schedule(draft('자동 저장'));
  await new Promise((resolve) => setTimeout(resolve, 330));
  assert.equal((await a.load())?.d.title, '자동 저장');
  a.schedule(draft('등록 완료'));
  await a.discard();
  a.flush();
  assert.equal(await a.load(), null);
});

test('첫 키체인 쓰기가 실패해도 뒤에 들어온 로그아웃 정리가 실행된다', async () => {
  const enqueue = serialQueue();
  const events: string[] = [];
  const first = enqueue(async () => {
    await nextTick();
    events.push('write');
    throw new Error('locked');
  });
  const second = enqueue(async () => {
    events.push('clear');
  });
  await assert.rejects(first);
  await second;
  assert.deepEqual(events, ['write', 'clear']);
});

test('이전 버전의 로그아웃 재시도와 새 로그아웃이 겹쳐도 성공한 것만 지운다', async () => {
  const storage = memoryStorage();
  const key = 'hwaso.session.revoke';
  storage.items.set(key, JSON.stringify({ refreshToken: 'old', pushToken: 'push' }));
  const sent: string[] = [];
  let complete!: () => void;
  const waiting = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const revoker = createRevoker(storage, async (token, push) => {
    sent.push(token);
    if (token === 'old') {
      assert.equal(push, 'push');
      await waiting;
    } else throw new Error('offline');
  });
  await revoker.retry();
  await revoker.retry();
  await revoker.revoke('new');
  complete();
  await nextTick();
  assert.deepEqual(sent, ['old', 'new']);
  assert.deepEqual(JSON.parse(storage.items.get(key)!), [{ refreshToken: 'new' }]);
  await createRevoker(storage, async (token) => {
    sent.push(token);
  }).retry();
  await nextTick();
  assert.deepEqual(sent, ['old', 'new', 'new']);
  assert.equal(storage.items.size, 0);
});
