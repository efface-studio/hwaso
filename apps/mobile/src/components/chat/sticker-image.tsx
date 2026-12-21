import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import hello from '../../../assets/sodam/hello.webp';
import thanks from '../../../assets/sodam/thanks.webp';
import like from '../../../assets/sodam/like.webp';
import heart from '../../../assets/sodam/heart.webp';
import okay from '../../../assets/sodam/okay.webp';
import laugh from '../../../assets/sodam/laugh.webp';
import sorry from '../../../assets/sodam/sorry.webp';
import question from '../../../assets/sodam/question.webp';
import parcel from '../../../assets/sodam/parcel.webp';
import cheer from '../../../assets/sodam/cheer.webp';
import type { Sticker } from './stickers';

const art = { hello, thanks, like, heart, okay, laugh, sorry, question, parcel, cheer };

export function StickerImage({
  sticker,
  size,
  preview = false,
}: {
  sticker: Sticker;
  size: number;
  preview?: boolean;
}) {
  const { t: tr } = useTranslation('chat');
  return (
    <Image
      source={art[sticker.id]}
      contentFit="contain"
      cachePolicy="memory"
      style={{ width: size, height: size }}
      accessible={!preview}
      accessibilityRole="image"
      accessibilityLabel={tr(`stickers.${sticker.id}`)}
    />
  );
}
