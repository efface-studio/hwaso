/** 구버전·웹·푸시에서도 의미가 통하는 고정 TEXT 본문. 표시용 번역이 달라져도 이 값은 유지한다. */
export const STICKERS = [
  { id: 'hello', body: '[소담이] 안녕하세요!' },
  { id: 'thanks', body: '[소담이] 감사합니다' },
  { id: 'like', body: '[소담이] 좋아요!' },
  { id: 'heart', body: '[소담이] 마음에 들어요' },
  { id: 'okay', body: '[소담이] 확인했어요' },
  { id: 'laugh', body: '[소담이] 너무 웃겨요' },
  { id: 'sorry', body: '[소담이] 죄송해요' },
  { id: 'question', body: '[소담이] 궁금해요' },
  { id: 'parcel', body: '[소담이] 배송할게요' },
  { id: 'cheer', body: '[소담이] 축하해요!' },
] as const;

export type Sticker = (typeof STICKERS)[number];

const byBody = new Map<string, Sticker>(STICKERS.map((sticker) => [sticker.body, sticker]));

export function stickerFor(body: string | null) {
  return body ? byBody.get(body) : undefined;
}

/** 입력창 안쪽 폭 기준. 휴대폰은 보통 3열, 작은 화면은 2열, 넓은 화면은 최대 5열이다. */
export function stickerLayout(availableWidth: number, windowHeight: number) {
  const columns = Math.max(2, Math.min(5, Math.floor(availableWidth / 110)));
  const cell = Math.min(140, Math.floor(availableWidth / columns));
  const rows = Math.ceil(STICKERS.length / columns);
  // 대화가 보이도록 높이를 제한하고, 스크롤할 수 있으면 다음 줄 일부가 보이게 한다.
  const contentHeight = rows * cell + 8;
  const trayHeight = Math.min(contentHeight, Math.floor(windowHeight * 0.37), Math.floor(cell * 2.5) + 8);
  return { columns, cell, trayHeight, scrollable: trayHeight < contentHeight };
}
