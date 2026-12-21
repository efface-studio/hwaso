import type { ChatMessageDto, Page, SendMessageInput } from '@shop/shared';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';

type Pages = InfiniteData<Page<ChatMessageDto>>;
export type PendingMessage = ChatMessageDto & { pending?: 'sending' | 'failed'; retry?: SendMessageInput };

// 재전송 키는 보낸 사람별로 유일하다. 저장 응답이 도착해도 같은 말풍선을 유지한다.
export function messageKey(m: ChatMessageDto) {
  return m.clientId ? `c:${m.senderId}:${m.clientId}` : `m:${m.id}`;
}

function newestFirst(a: ChatMessageDto, b: ChatMessageDto) {
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
  return a.id === b.id ? 0 : a.id > b.id ? -1 : 1;
}

export function visibleMessages(data: Pages | undefined, pending: PendingMessage[]): PendingMessage[] {
  const saved = new Map<string, ChatMessageDto>();
  for (const page of data?.pages ?? []) {
    for (const message of page.items) {
      const key = messageKey(message);
      if (message.deleted || !saved.has(key)) saved.set(key, message);
    }
  }
  const unsent = pending.filter((p) => !saved.has(messageKey(p)));
  return [...unsent.reverse(), ...Array.from(saved.values()).sort(newestFirst)];
}

function redact(m: ChatMessageDto, deleted: ReadonlySet<string>): ChatMessageDto {
  if (deleted.has(m.id) && !m.deleted) {
    return {
      ...m,
      deleted: true,
      body: null,
      image: null,
      images: [],
      product: null,
      appointment: null,
      replyTo: null,
      warning: false,
    };
  }
  if (m.replyTo && !m.replyTo.deleted && deleted.has(m.replyTo.id)) {
    return { ...m, replyTo: { ...m.replyTo, preview: '', deleted: true } };
  }
  return m;
}

/** 목록 조회가 진행 중이면 실시간 변경도 잠시 보관해, 늦게 도착한 응답 위에 다시 적용한다. */
export function createChatHistory(qc: QueryClient, key: readonly string[]) {
  const duringFetch = new Map<string, ChatMessageDto>();
  const deleted = new Set<string>();
  function apply(incoming: readonly ChatMessageDto[]) {
    qc.setQueryData<Pages>(key, (current) => {
      if (!current?.pages.length) return;
      const extra = new Map(incoming.map((m) => [m.id, m]));
      let changed = false;
      const pages = current.pages.map((page) => {
        let edited = false;
        const items = page.items.map((msg) => {
          extra.delete(msg.id);
          const next = redact(msg, deleted);
          if (next !== msg) edited = true;
          return next;
        });
        if (edited) changed = true;
        return edited ? { ...page, items } : page;
      });
      if (extra.size) {
        const first = pages[0]!;
        const added = Array.from(extra.values(), (m) => redact(m, deleted));
        pages[0] = { ...first, items: [...added, ...first.items] };
        changed = true;
      }
      return changed ? { ...current, pages } : undefined;
    });
  }
  return {
    receive(m: ChatMessageDto) {
      if (qc.getQueryState(key)?.fetchStatus !== 'idle') duringFetch.set(m.id, m);
      apply([m]);
    },
    remove(id: string) {
      deleted.add(id);
      apply([]);
    },
    afterFetch() {
      if (!duringFetch.size && !deleted.size) return;
      if (!qc.getQueryData(key) || qc.getQueryState(key)?.fetchStatus !== 'idle') return;
      apply([...duringFetch.values()]);
      duringFetch.clear();
    },
  };
}
