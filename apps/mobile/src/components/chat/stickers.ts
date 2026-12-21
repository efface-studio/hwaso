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
