import { useSyncExternalStore } from 'react';

/** 경매 상세와 입장 응답에 포함된 서버 시각을 이용한다 (docs/AUCTION.md §9). */
let offset = 0;
let lastRequest = 0;
let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function tick() {
  now = Date.now() + offset;
  listeners.forEach((notify) => notify());
}

export function recordServerTime(serverTime: string, start: number) {
  const server = Date.parse(serverTime);
  const end = Date.now();
  if (!Number.isFinite(server) || start < lastRequest || end < start) return;
  lastRequest = start;
  offset = server - (start + (end - start) / 2);
  tick();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  if (!timer) {
    now = Date.now() + offset;
    timer = setInterval(tick, 1000);
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const paused = () => () => undefined;
const snapshot = () => now;

/** 화면에 보이는 진행·예정 경매만 하나의 타이머를 공유한다. */
export function useServerNow(active: boolean): number {
  return useSyncExternalStore(active ? subscribe : paused, snapshot, snapshot);
}
