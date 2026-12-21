import { CHAT_MESSAGE_MAX, containsProhibited } from '@shop/shared';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { BackHandler, Keyboard, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/ui/text';
import { Icon } from '@/components/ui/icon';
import { getRealtime } from '@/lib/realtime';
import { useTheme } from '@/theme';
import { useLayout, useReadableGutter } from '@/hooks/use-layout';
import { StickerImage } from './sticker-image';
import { STICKERS, stickerLayout } from './stickers';

export type ComposerHandle = {
  focus: () => void;
  closeStickers: () => void;
  /** 자주 쓰는 문구를 입력 중인 글 뒤에 붙인다 */
  append: (phrase: string) => void;
};

/**
 * 채팅 입력칸 + 첨부·보내기 버튼. 입력 중인 글은 여기서만 들고 있어
 * 한 글자 칠 때마다 대화방 화면 전체(말풍선 목록·헤더)가 다시 그려지지 않는다.
 */
export function Composer({
  ref,
  roomId,
  onSend,
  onAttach,
}: {
  ref?: Ref<ComposerHandle>;
  roomId: string;
  onSend: (body: string) => void;
  onAttach: () => void;
}) {
  const t = useTheme();
  const { t: tr } = useTranslation(['chat', 'common']);
  const insets = useSafeAreaInsets();
  // 넓은 화면에서는 말풍선 목록과 같은 폭에 맞춘다 (배경·구분선은 화면 폭 그대로)
  const gutter = useReadableGutter(8);
  const { width, height: windowHeight } = useLayout();
  const { height: keyboardHeight } = useReanimatedKeyboardAnimation();
  const [stickers, setStickers] = useState(false);
  const tray = useSharedValue(0);
  const bottom = Math.max(insets.bottom - 8, 0);
  const { columns, cell, trayHeight, scrollable } = stickerLayout(width - gutter * 2, windowHeight);
  useEffect(() => {
    tray.value = withTiming(stickers ? trayHeight : 0, { duration: t.senior ? 0 : 170 });
    if (!stickers) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setStickers(false);
      return true;
    });
    return () => back.remove();
  }, [stickers, tray, trayHeight, t.senior]);
  // 키보드와 이모티콘이 같은 공간을 쓴다. 전환 중 두 높이를 더하면 입력창이 위로 튄다.
  const dock = useAnimatedStyle(() => ({
    height: Math.max(-keyboardHeight.value, bottom + tray.value),
  }));
  const [text, setText] = useState('');
  const draft = useRef('');
  const [issue, setIssue] = useState<'prohibited' | 'tooLong' | null>(null);
  const input = useRef<TextInput>(null);
  const lastTyping = useRef(0);
  const change = useCallback((value: string) => {
    draft.current = value;
    setText(value);
    setIssue(null);
  }, []);
  const focus = useCallback(() => {
    setStickers(false);
    input.current?.focus();
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      focus,
      closeStickers: () => setStickers(false),
      append: (phrase) => {
        const v = draft.current;
        const next = v.trim() ? `${v.trimEnd()} ${phrase}` : phrase;
        if (next.length > CHAT_MESSAGE_MAX) return setIssue('tooLong');
        change(next);
      },
    }),
    [change, focus],
  );

  const ready = !!text.trim();
  const send = () => {
    const body = draft.current.trim();
    if (!body) return;
    if (containsProhibited(body)) return setIssue('prohibited');
    change('');
    onSend(body);
  };
  const touch = { width: t.touch, height: t.touch };

  return (
    <>
      {issue && (
        <Text
          variant="caption"
          color="destructive"
          accessibilityLiveRegion="polite"
          style={[styles.issue, { paddingHorizontal: gutter + 8 }]}
        >
          {issue === 'prohibited'
            ? tr('common:validation.prohibited')
            : tr('composer.tooLong', { count: CHAT_MESSAGE_MAX })}
        </Text>
      )}
      <View
        style={[
          styles.composer,
          {
            borderColor: t.colors.border,
            paddingHorizontal: gutter,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr('composer.attach')}
          onPress={() => {
            setStickers(false);
            Keyboard.dismiss();
            onAttach();
          }}
          style={({ pressed }) => [styles.round, touch, pressed && styles.pressed]}
        >
          <Icon ios="plus" android="add" />
        </Pressable>
        <View style={[styles.field, { backgroundColor: t.colors.surface2 }]}>
          <TextInput
            ref={input}
            testID="chat-input"
            accessibilityLabel={tr('composer.inputLabel')}
            placeholder={tr('composer.placeholder')}
            placeholderTextColor={t.colors.faint}
            multiline
            submitBehavior="newline"
            maxLength={CHAT_MESSAGE_MAX}
            onFocus={() => setStickers(false)}
            value={text}
            onChangeText={(v) => {
              change(v);
              if (v.trim() && Date.now() - lastTyping.current > 1000) {
                lastTyping.current = Date.now();
                getRealtime().volatile.emit('chat:typing', { roomId });
              }
            }}
            style={[
              t.inputType(true),
              styles.input,
              {
                color: t.colors.foreground,
                minHeight: t.touch,
                maxHeight: Math.max(t.touch, Math.min(128, Math.floor(windowHeight * 0.15))),
                // 한 줄일 때 글자가 입력칸 가운데 오도록 위아래 여백을 같게
                paddingTop: (t.touch - t.inputLineHeight) / 2,
                paddingBottom: (t.touch - t.inputLineHeight) / 2,
              },
            ]}
          />
          <Pressable
            testID="chat-stickers"
            accessibilityRole="button"
            accessibilityLabel={stickers ? tr('stickers.keyboard') : tr('stickers.title')}
            accessibilityState={{ expanded: stickers }}
            onPress={() => {
              if (stickers) return focus();
              Keyboard.dismiss();
              setStickers(true);
            }}
            style={({ pressed }) => [styles.round, touch, pressed && styles.pressed]}
          >
            {stickers ? (
              <Icon ios="keyboard" android="keyboard" color="primary" />
            ) : (
              <Icon ios="face.smiling" android="sentiment_satisfied" color="muted" />
            )}
          </Pressable>
        </View>
        <Pressable
          testID="chat-send"
          accessibilityRole="button"
          accessibilityLabel={tr('composer.send')}
          disabled={!ready}
          accessibilityState={{ disabled: !ready }}
          onPress={send}
          style={({ pressed }) => [
            styles.round,
            touch,
            pressed && styles.pressed,
            {
              backgroundColor: ready ? t.colors.primary : t.colors.surface2,
            },
          ]}
        >
          <Icon ios="arrow.up" android="arrow_upward" color={ready ? 'primaryForeground' : 'faint'} />
        </Pressable>
      </View>
      <Animated.View style={[styles.dock, dock]}>
        {stickers && (
          <ScrollView
            testID="sticker-tray"
            style={[styles.tray, { width: cell * columns, height: trayHeight }]}
            contentContainerStyle={styles.grid}
            scrollEnabled={scrollable}
            keyboardShouldPersistTaps="handled"
            contentInsetAdjustmentBehavior="never"
          >
            {STICKERS.map((sticker) => (
              <Pressable
                key={sticker.id}
                testID={`sticker-${sticker.id}`}
                accessibilityRole="button"
                accessibilityLabel={tr('stickers.send', { name: tr(`stickers.${sticker.id}`) })}
                onPress={() => {
                  setStickers(false);
                  onSend(sticker.body);
                }}
                style={({ pressed }) => [
                  styles.cell,
                  { width: cell, height: cell },
                  pressed && { backgroundColor: t.colors.primarySoft },
                ]}
              >
                <StickerImage sticker={sticker} size={cell - 16} preview />
              </Pressable>
            ))}
          </ScrollView>
        )}
      </Animated.View>
    </>
  );
}

const styles = StyleSheet.create({
  issue: { paddingVertical: 6 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  round: { borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  field: { flexDirection: 'row', alignItems: 'flex-end', flex: 1, borderRadius: 22 },
  input: { flex: 1, paddingLeft: 14, paddingRight: 2, textAlignVertical: 'top' },
  pressed: { opacity: 0.6 },
  dock: { overflow: 'hidden', alignItems: 'center' },
  tray: { flexGrow: 0, flexShrink: 0 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', paddingVertical: 4 },
  cell: { alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
});
