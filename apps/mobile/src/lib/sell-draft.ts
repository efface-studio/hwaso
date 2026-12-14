import type { AuctionDraft, ProductDraft } from '@shop/shared';
import { serialQueue } from './serial';

type Draft = { d: ProductDraft; auction: AuctionDraft };
interface Storage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

// 화면을 닫고 곧바로 다시 열어도 직전 저장을 먼저 끝낸다.
const enqueue = serialQueue();

export function createSellDraft(storage: Storage, userId: string) {
  // 예전 공용 키에는 작성자 정보가 없어 특정 계정의 초안으로 복구할 수 없다.
  const key = 'hwaso.sell-draft.' + userId;
  let pending: Draft | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    pending = null;
  }

  function flush() {
    const draft = pending;
    if (!draft) return;
    cancel();
    void enqueue(() => storage.setItem(key, JSON.stringify(draft))).catch(() => undefined);
  }

  return {
    async load(): Promise<Draft | null> {
      try {
        const raw = await enqueue(() => storage.getItem(key));
        if (!raw) return null;
        const draft = JSON.parse(raw) as Draft;
        if (!Array.isArray(draft?.d?.images) || typeof draft.d.title !== 'string') return null;
        return draft.d.images.length || draft.d.title ? draft : null;
      } catch {
        return null;
      }
    },
    schedule(draft: Draft) {
      cancel();
      pending = draft;
      timer = setTimeout(flush, 300);
    },
    flush,
    discard() {
      cancel();
      // 등록은 서버에서 끝났다. 기기 정리 실패를 등록 실패로 표시하면 중복 등록될 수 있다.
      return enqueue(() => storage.removeItem(key)).catch(() => undefined);
    },
  };
}
