import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';
import { QueryClient, type InfiniteData } from '@tanstack/react-query';
import {
  chatPreview,
  containsProhibited,
  sendMessageSchema,
  type ChatMessageDto,
  type Page,
} from '@shop/shared';
import {
  createChatHistory,
  messageKey,
  visibleMessages,
  type PendingMessage,
} from '../src/components/chat/history';
import { STICKERS, stickerFor, stickerLayout } from '../src/components/chat/stickers';
import ko from '../src/i18n/locales/ko/chat';
import en from '../src/i18n/locales/en/chat';
import ja from '../src/i18n/locales/ja/chat';
import simplified from '../src/i18n/locales/zh-Hans/chat';
import traditional from '../src/i18n/locales/zh-Hant/chat';

test('소담이 10종은 앱에 내장되고 구버전·답장·알림에는 읽을 수 있는 문구로 전달된다', () => {
  const assets = new URL('../assets/sodam/', import.meta.url);
  assert.equal(STICKERS.length, 10);
  assert.equal(new Set(STICKERS.map((s) => s.body)).size, 10);
  assert.deepEqual(readdirSync(assets).sort(), STICKERS.map((s) => s.id + '.webp').sort());
  for (const sticker of STICKERS) {
    const file = readFileSync(new URL(sticker.id + '.webp', assets));
    assert.equal(file.toString('ascii', 8, 12), 'WEBP');
    for (const locale of [ko, en, ja, simplified, traditional]) assert.ok(locale.stickers[sticker.id]);
    const body = sticker.body;
    assert.equal(containsProhibited(body), false);
    assert.ok(sendMessageSchema.safeParse({ kind: 'TEXT', body }).success);
    assert.equal(stickerFor(chatPreview({ kind: 'TEXT', body, deleted: false })), sticker);
    assert.equal(stickerFor(chatPreview({ kind: 'TEXT', body, deleted: true })), undefined);
    assert.equal(stickerFor(body + ' 다른 글'), undefined);
  }
  assert.equal(stickerFor(null), undefined);
  assert.equal(stickerFor('[소담이] 아직 없는 그림'), undefined);
});

test('일반 iPhone에서 소담이 10개는 3열 4줄이고 패널만 스크롤한다', () => {
  for (const width of [360, 375, 390, 393, 402, 414, 430, 440]) {
    const available = width - 16;
    const { columns, cell, trayHeight, scrollable } = stickerLayout(available, 812);
    assert.equal(columns, 3);
    assert.equal(Math.ceil(STICKERS.length / columns), 4);
    assert.ok(cell - 16 > Math.floor(available / 5) - 10);
    assert.ok(trayHeight > cell * 2 && trayHeight < cell * 3);
    assert.ok(scrollable);
  }
});

test('화면이 좁거나 넓어져도 열이 넘치지 않고 공간이 충분하면 스크롤하지 않는다', () => {
  for (const [width, height, expected] of [
    [320, 568, 2],
    [375, 667, 3],
    [480, 800, 4],
    [600, 960, 5],
    [1024, 1366, 5],
  ] as const) {
    const available = Math.min(720, width) - 16;
    const { columns, cell, trayHeight, scrollable } = stickerLayout(available, height);
    assert.equal(columns, expected);
    assert.ok(cell * columns <= available);
    assert.ok(trayHeight <= height * 0.37);
    assert.equal(scrollable, columns < 5);
  }
});

type Pages = InfiniteData<Page<ChatMessageDto>>;
const page = (...items: ChatMessageDto[]): Pages => ({
  pages: [{ items, nextCursor: null }],
  pageParams: [undefined],
});
function message(id: string, extra: Partial<ChatMessageDto> = {}): ChatMessageDto {
  return {
    id,
    roomId: 'room',
    senderId: 'a',
    kind: 'TEXT',
    body: '본문',
    image: null,
    images: [],
    product: null,
    appointment: null,
    system: null,
    replyTo: null,
    warning: false,
    clientId: null,
    deleted: false,
    createdAt: '2026-12-20T03:00:00.000Z',
    ...extra,
  };
}
const key = ['chat', 'messages', 'room'];

test('보낸 사람별로 clientId를 구분하고 소켓·HTTP가 역순으로 와도 말풍선을 한 번만 표시한다', () => {
  const qc = new QueryClient();
  qc.setQueryData(key, page());
  const history = createChatHistory(qc, key);
  const sent = message('m1', { clientId: 'same' });
  const pending: PendingMessage = { ...sent, id: 'same', pending: 'sending' };
  const other = message('m2', { senderId: 'b', clientId: 'same' });
  history.receive(other);
  assert.equal(visibleMessages(qc.getQueryData(key), [pending]).length, 2);
  history.receive(sent);
  history.receive(sent);
  history.receive(message('m3', { createdAt: '2026-12-19T00:00:00.000Z' }));
  assert.equal(messageKey(pending), messageKey(sent));
  assert.deepEqual(
    visibleMessages(qc.getQueryData(key), [pending]).map((m) => m.id),
    ['m2', 'm1', 'm3'],
  );
  qc.clear();
});

test('첫 조회가 늦어도 도착한 실시간 메시지를 보존한다', async () => {
  const qc = new QueryClient();
  const history = createChatHistory(qc, key);
  const request = Promise.withResolvers<Pages>();
  const loading = qc.fetchQuery({ queryKey: key, queryFn: () => request.promise });
  history.receive(message('m2'));
  history.afterFetch();
  request.resolve(page(message('m1')));
  await loading;
  history.afterFetch();
  assert.deepEqual(
    visibleMessages(qc.getQueryData(key), []).map((m) => m.id),
    ['m2', 'm1'],
  );
  qc.clear();
});

test('이전 페이지를 읽는 중 삭제·전송이 겹치면 본문과 인용을 함께 지우고 새 메시지는 유지한다', async () => {
  const qc = new QueryClient();
  const history = createChatHistory(qc, key);
  const first = message('a', { body: STICKERS[0].body, warning: true });
  const reply = message('b', {
    replyTo: { id: 'a', kind: 'TEXT', senderId: 'a', preview: first.body!, deleted: false },
  });
  qc.setQueryData(key, page(reply, first));
  const request = Promise.withResolvers<Pages>();
  const loading = qc.fetchQuery({ queryKey: key, queryFn: () => request.promise });
  history.remove('a');
  history.receive(message('c'));
  request.resolve({
    pages: [
      { items: [reply, first], nextCursor: 'a' },
      { items: [message('0')], nextCursor: null },
    ],
    pageParams: [undefined, 'a'],
  });
  await loading;
  history.afterFetch();
  history.receive(first);
  const data = qc.getQueryData<Pages>(key)!;
  const items = visibleMessages(data, []);
  assert.deepEqual(
    items.map((m) => m.id),
    ['c', 'b', 'a', '0'],
  );
  assert.equal(items[1]?.replyTo?.deleted, true);
  assert.equal(items[1]?.replyTo?.preview, '');
  assert.equal(items[2]?.body, null);
  assert.equal(items[2]?.warning, false);
  assert.deepEqual(data.pageParams, [undefined, 'a']);
  assert.equal(data.pages[0]?.nextCursor, 'a');
  qc.clear();
});
