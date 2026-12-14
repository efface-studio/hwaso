import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

// 앱에서 직접 가져오지 않는 전이 의존성이다. Expo Router가 실제로 쓰는 버전을 검사한다.
const fromApp = createRequire(import.meta.url);
const fromRouter = createRequire(fromApp.resolve('expo-router/package.json'));
const queryString: {
  parseUrl(url: string): { query: Record<string, unknown> };
} = fromRouter('query-string');

test('앱 딥링크에서 한글·공백·이모지와 이스케이프된 퍼센트를 한 번만 디코딩한다', () => {
  const keyword = '화소 산책 🌿';
  const { query } = queryString.parseUrl(
    `hwaso://search?q=${encodeURIComponent(keyword)}&label=30%25+off&literal=%2520`,
  );
  assert.equal(query.q, keyword);
  assert.equal(query.label, '30% off');
  assert.equal(query.literal, '%20');
});
