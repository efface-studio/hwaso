/** 키체인의 읽기-수정-쓰기가 서로 덮어쓰지 않게 한다. 실패해도 다음 작업은 실행한다. */
export function serialQueue() {
  let tail = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = tail.then(task);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}
