import { ApiError } from '@shop/api-client';
import {
  CHAT_IMAGES_MAX,
  CHAT_TRADE_STATUSES,
  chatPreview,
  type ChatMessageDto,
  type ChatRoomDto,
  type SendMessageInput,
  type ServerToClientEvents,
} from '@shop/shared';
import { skipToken, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, router, Stack, useLocalSearchParams, type NativeStackNavigationOptions } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Platform, Pressable, StyleSheet, View, type ListRenderItem } from 'react-native';
import { useTranslation } from 'react-i18next';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppointmentSheet } from '@/components/chat/appointment-sheet';
import { Bubble } from '@/components/chat/bubble';
import {
  createChatHistory,
  messageKey,
  visibleMessages,
  type PendingMessage,
} from '@/components/chat/history';
import { Composer, type ComposerHandle } from '@/components/chat/composer';
import { localizePreview, presenceText } from '@/components/chat/localize';
import { PhrasesSheet } from '@/components/chat/phrases-sheet';
import { Button } from '@/components/ui/button';
import { MediaImage } from '@/components/ui/media-image';
import { Empty, Loading } from '@/components/ui/state';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import i18n from '@/i18n';
import { formatPrice } from '@/i18n/format';
import { label } from '@/i18n/labels';
import { actionSheet } from '@/lib/action-sheet';
import { api } from '@/lib/api';
import { askPushInContext } from '@/lib/push-prompt';
import { goBack } from '@/lib/nav';
import { getRealtime } from '@/lib/realtime';
import { pickImages, uploadAll } from '@/lib/upload';
import { useAuthStore } from '@/stores/auth';
import { useTheme } from '@/theme';
import { readable, useReadableGutter } from '@/hooks/use-layout';
import { useScreenActive } from '@/hooks/use-screen-active';

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : i18n.t('common:state.actionFailed'));
const uuid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

export default function ChatRoomScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const session = useAuthStore((s) => s.version);
  // 같은 스택에서 다른 방이나 다른 계정으로 바뀔 때 작성 중인 내용이 따라가지 않게 한다.
  return <ChatRoom key={`${session}:${id}`} id={id} session={session} />;
}

function ChatRoom({ id, session }: { id: string; session: number }) {
  const t = useTheme();
  const { t: tr } = useTranslation(['chat', 'common']);
  const insets = useSafeAreaInsets();
  // 넓은 화면: 말풍선은 본문 폭(readable) 안에, 위·아래 바도 같은 폭에 맞춘다
  const gutter = useReadableGutter(12);
  const qc = useQueryClient();
  const meId = useAuthStore((s) => s.user?.id);
  const active = useScreenActive();
  const roomKey = useMemo(() => ['chat', 'room', id], [id]);
  const msgKey = useMemo(() => ['chat', 'messages', id], [id]);
  const history = useMemo(() => createChatHistory(qc, msgKey), [qc, msgKey]);
  const outboxKey = useMemo(() => ['chat', 'outbox', session, id], [session, id]);
  // 방을 다시 열어도 실패한 메시지를 재전송할 수 있도록 현재 세션의 메모리에만 둔다.
  const { data: pending } = useQuery<PendingMessage[]>({
    queryKey: outboxKey,
    queryFn: skipToken,
    initialData: [],
  });
  const setPending = useCallback(
    (change: (items: PendingMessage[]) => PendingMessage[]) => {
      if (useAuthStore.getState().version !== session) return;
      qc.setQueryData<PendingMessage[]>(outboxKey, (items) => items && change(items));
    },
    [qc, outboxKey, session],
  );
  const [disconnected, setDisconnected] = useState(false);
  const list = useRef<FlatList<PendingMessage>>(null);
  const [showLatest, setShowLatest] = useState(false);
  // 접속 상태를 보여주려고 1분마다 다시 불러온다
  const room = useQuery({
    queryKey: roomKey,
    queryFn: ({ signal }) => api.chat.room(id, signal),
    enabled: !!meId && active,
    subscribed: active,
    refetchInterval: 60_000,
  });
  const msgs = useInfiniteQuery({
    queryKey: msgKey,
    queryFn: ({ pageParam, signal }) => api.chat.messages(id, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: active && disconnected ? 12_000 : false,
    enabled: !!meId && active,
    subscribed: active,
  });
  useLayoutEffect(() => {
    if (msgs.fetchStatus !== 'idle' || !msgs.data) return;
    history.afterFetch();
    // 전송 응답과 소켓을 모두 놓쳤어도 재조회에서 저장이 확인되면 재전송 대상에서 뺀다.
    if (!pending?.length) return;
    const saved = new Set(msgs.data.pages.flatMap((page) => page.items.map(messageKey)));
    if (pending.some((m) => saved.has(messageKey(m)))) {
      setPending((items) => items.filter((m) => !saved.has(messageKey(m))));
    }
  }, [history, msgs.fetchStatus, msgs.data, pending, setPending]);
  const [typing, setTyping] = useState(false);
  const [appointment, setAppointment] = useState(false);
  const [phrases, setPhrases] = useState(false);
  const [replying, setReplying] = useState<PendingMessage | null>(null);
  const composer = useRef<ComposerHandle>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const markDeleted = useCallback(
    (mid: string) => {
      history.remove(mid);
      setReplying((m) => (m?.id === mid ? null : m));
    },
    [history],
  );
  const received = useCallback(
    (m: ChatMessageDto) => {
      if (m.roomId !== id || useAuthStore.getState().version !== session) return;
      history.receive(m);
      if (m.senderId === meId && m.clientId) {
        setPending((items) => items.filter((x) => x.clientId !== m.clientId));
      }
    },
    [history, setPending, meId, session, id],
  );
  const markRead = useCallback(() => {
    void api.chat
      .read(id)
      .then(() => {
        // 연결 중에는 AppSync가 내 CHAT_READ 이벤트를 모아서 반영한다.
        if (getRealtime().connected && !disconnected) return;
        void qc.invalidateQueries({ queryKey: ['chat', 'unread'] });
        void qc.invalidateQueries({ queryKey: ['chat', 'rooms'] });
      })
      .catch(() => undefined);
  }, [id, qc, disconnected]);

  useEffect(() => {
    if (!meId || !active) return;
    const socket = getRealtime();
    let closed = false;
    let retryJoin: ReturnType<typeof setTimeout> | undefined;
    const join = () => {
      clearTimeout(retryJoin);
      if (!socket.connected || closed) return;
      const connection = socket.id;
      // 비로그인으로도 소켓 연결은 가능하다. 방 입장 응답을 받아야 실제로 구독한 상태다.
      socket.timeout(5000).emit('chat:join', { roomId: id }, (error, result) => {
        if (closed || socket.id !== connection || !socket.connected) return;
        if (!error && result?.ok) {
          setDisconnected(false);
          return;
        }
        setDisconnected(true);
        retryJoin = setTimeout(join, 15_000);
      });
    };
    const onDisconnect = () => {
      clearTimeout(retryJoin);
      setDisconnected(true);
      setTyping(false);
    };
    const onMessage: ServerToClientEvents['CHAT_MESSAGE'] = (p) => {
      if (p.roomId !== id) return;
      received(p.message);
      // 거래 상태 안내가 오면 상품 바(상태)를 새로 불러온다
      if (p.message.kind === 'SYSTEM') void qc.invalidateQueries({ queryKey: roomKey });
      if (p.message.senderId !== meId) setTyping(false);
    };
    const onDeleted: ServerToClientEvents['CHAT_MESSAGE_DELETED'] = (p) =>
      p.roomId === id && markDeleted(p.messageId);
    const onRead: ServerToClientEvents['CHAT_READ'] = (p) => {
      if (p.roomId !== id || p.userId === meId) return;
      qc.setQueryData<ChatRoomDto>(['chat', 'room', id], (r) =>
        r && (!r.counterpartLastReadAt || p.lastReadAt > r.counterpartLastReadAt)
          ? { ...r, counterpartLastReadAt: p.lastReadAt }
          : r,
      );
    };
    const onTyping: ServerToClientEvents['CHAT_TYPING'] = (p) => {
      if (p.roomId !== id || p.userId === meId) return;
      setTyping(true);
      clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => setTyping(false), 3000);
    };
    const onConnect = () => {
      join();
      void qc.invalidateQueries({ queryKey: msgKey }, { cancelRefetch: false });
      void qc.invalidateQueries({ queryKey: roomKey }, { cancelRefetch: false });
    };
    socket.on('CHAT_MESSAGE', onMessage);
    socket.on('CHAT_MESSAGE_DELETED', onDeleted);
    socket.on('CHAT_READ', onRead);
    socket.on('CHAT_TYPING', onTyping);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    setDisconnected(!socket.connected);
    // 연결 전 emit을 큐에 넣으면 connect 때 같은 방에 두 번 들어간다.
    if (socket.connected) join();
    return () => {
      closed = true;
      clearTimeout(retryJoin);
      if (socket.connected) socket.emit('chat:leave', { roomId: id });
      // 가려진 동안 새 메시지·삭제가 있었을 수 있다. 복귀할 때 한 번만 다시 받는다.
      void qc.invalidateQueries({ queryKey: ['chat', 'messages', id], refetchType: 'none' });
      socket.off('CHAT_MESSAGE', onMessage);
      socket.off('CHAT_MESSAGE_DELETED', onDeleted);
      socket.off('CHAT_READ', onRead);
      socket.off('CHAT_TYPING', onTyping);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      setTyping(false);
      clearTimeout(typingTimer.current);
    };
  }, [id, meId, active, qc, roomKey, msgKey, received, markDeleted]);

  const deliver = useCallback(
    async (m: PendingMessage, input: SendMessageInput) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const saved = await api.chat.send(id, input, controller.signal);
        if (useAuthStore.getState().version !== session) return;
        received(saved);
        if (!getRealtime().connected || disconnected)
          void qc.invalidateQueries({ queryKey: ['chat', 'rooms'] });
        void askPushInContext('chat').catch(() => undefined);
      } catch (e) {
        // 실시간으로 이미 도착한 메시지의 HTTP 응답만 끊겼다면 실패로 되돌리지 않는다.
        if (!qc.getQueryData<PendingMessage[]>(outboxKey)?.some((x) => x.clientId === m.clientId)) return;
        setPending((ps) =>
          ps.map((x) => (x.clientId === m.clientId ? { ...x, pending: 'failed', retry: input } : x)),
        );
        if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
          Alert.alert(tr('errors.sendFailed'), errMsg(e));
        }
      } finally {
        clearTimeout(timeout);
      }
    },
    [id, session, received, outboxKey, setPending, qc, tr, disconnected],
  );

  // 말풍선에 넘기는 콜백은 메시지를 인자로 받아 한 번만 만든다 (바뀌지 않은 말풍선은 다시 그리지 않게)
  const onLongPress = useCallback(
    (m: PendingMessage) => {
      if (m.pending || m.deleted) return;
      const reply = {
        label: tr('message.reply'),
        onPress: () => {
          setReplying(m);
          composer.current?.focus();
        },
      };
      if (m.senderId === meId)
        actionSheet(tr('message.menuTitle'), [
          reply,
          {
            label: tr('common:action.delete'),
            destructive: true,
            onPress: () =>
              void api.chat
                .deleteMessage(id, m.id)
                .then(() => markDeleted(m.id))
                .catch((e: unknown) => Alert.alert(errMsg(e))),
          },
        ]);
      else
        actionSheet(tr('message.menuTitle'), [
          reply,
          {
            label: tr('common:action.report'),
            destructive: true,
            onPress: () => router.push({ pathname: '/report', params: { type: 'MESSAGE', id: m.id } }),
          },
        ]);
    },
    [id, meId, tr, markDeleted],
  );

  const onRetry = useCallback(
    (m: PendingMessage) => {
      if (
        !m.retry ||
        !qc
          .getQueryData<PendingMessage[]>(outboxKey)
          ?.some((x) => x.clientId === m.clientId && x.pending === 'failed')
      )
        return;
      setPending((ps) => ps.map((x) => (x.clientId === m.clientId ? { ...x, pending: 'sending' } : x)));
      void deliver(m, m.retry);
    },
    [deliver, qc, outboxKey, setPending],
  );

  const items = useMemo(() => visibleMessages(msgs.data, pending ?? []), [msgs.data, pending]);
  const latestReceived = items.find((m) => m.senderId !== meId)?.id;
  const loaded = !!room.data && !!msgs.data;
  // 첫 조회 전에는 읽음 처리하지 않는다. 재연결·폴링으로 받은 메시지도 같은 기준으로 반영한다.
  useEffect(() => {
    if (!active || !meId || !loaded) return;
    const timer = setTimeout(markRead, 120);
    return () => clearTimeout(timer);
  }, [active, meId, loaded, latestReceived, markRead]);
  const readAt = room.data?.counterpartLastReadAt;
  const lastRead = useMemo(
    () => items.find((m) => m.senderId === meId && !m.pending && readAt && m.createdAt <= readAt)?.id,
    [items, meId, readAt],
  );
  const counterpartName = room.data?.counterpart.nickname;
  const authorOf = useCallback(
    (senderId: string) => (senderId === meId ? tr('room.me') : (counterpartName ?? '')),
    [meId, tr, counterpartName],
  );

  const renderItem = useCallback<ListRenderItem<PendingMessage>>(
    ({ item, index }) => {
      const newer = items[index - 1];
      const showTime =
        !newer ||
        newer.senderId !== item.senderId ||
        newer.createdAt.slice(0, 16) !== item.createdAt.slice(0, 16);
      return (
        <Bubble
          m={item}
          mine={item.senderId === meId}
          showTime={showTime}
          read={item.id === lastRead}
          replyAuthor={item.replyTo && authorOf(item.replyTo.senderId)}
          onLongPress={onLongPress}
          onRetry={onRetry}
        />
      );
    },
    [items, meId, lastRead, authorOf, onLongPress, onRetry],
  );

  // 헤더(이름·접속 상태·메뉴)는 방 정보가 바뀔 때만 새로 만든다 — 렌더마다 setOptions 가 불리지 않게
  const r = room.data;
  const headerOptions = useMemo<NativeStackNavigationOptions | undefined>(() => {
    if (!r) return undefined;
    const presence = presenceText(r.counterpart);
    const menu = () =>
      actionSheet(r.counterpart.nickname, [
        {
          label: r.muted ? tr('menu.unmute') : tr('menu.mute'),
          onPress: () =>
            void api.chat.mute(id, !r.muted).then(() => qc.invalidateQueries({ queryKey: roomKey })),
        },
        {
          label: r.pinned ? tr('menu.unpin') : tr('menu.pin'),
          onPress: () =>
            void api.chat.pin(id, !r.pinned).then(() => {
              void qc.invalidateQueries({ queryKey: roomKey });
              void qc.invalidateQueries({ queryKey: ['chat', 'rooms'] });
            }),
        },
        {
          label: tr('menu.report'),
          onPress: () => router.push({ pathname: '/report', params: { type: 'USER', id: r.counterpart.id } }),
        },
        r.blocked
          ? {
              label: tr('menu.unblock'),
              onPress: () =>
                void api.safety
                  .unblock(r.counterpart.id)
                  .then(() => qc.invalidateQueries({ queryKey: roomKey })),
            }
          : {
              label: tr('menu.block'),
              destructive: true,
              onPress: () =>
                Alert.alert(tr('block.title', { name: r.counterpart.nickname }), tr('block.message'), [
                  { text: tr('common:action.cancel'), style: 'cancel' },
                  {
                    text: tr('block.confirm'),
                    style: 'destructive',
                    onPress: () =>
                      void api.safety
                        .block(r.counterpart.id)
                        .then(() => qc.invalidateQueries({ queryKey: roomKey })),
                  },
                ]),
            },
        {
          label: tr('menu.leave'),
          destructive: true,
          onPress: () =>
            Alert.alert(tr('leave.title'), tr('leave.message'), [
              { text: tr('common:action.cancel'), style: 'cancel' },
              {
                text: tr('leave.confirm'),
                style: 'destructive',
                onPress: () =>
                  void api.chat.leave(id).then(() => {
                    qc.removeQueries({ queryKey: outboxKey, exact: true });
                    qc.removeQueries({ queryKey: msgKey, exact: true });
                    void qc.invalidateQueries({ queryKey: ['chat', 'rooms'] });
                    goBack();
                  }),
              },
            ]),
        },
      ]);
    return {
      title: r.counterpart.nickname,
      headerTitle: () => (
        <View style={{ alignItems: 'center' }}>
          <Text variant="bodyStrong" numberOfLines={1}>
            {r.counterpart.nickname}
          </Text>
          {presence && (
            <Text variant="caption" color={r.counterpart.online ? 'primary' : 'faint'}>
              {presence}
            </Text>
          )}
        </View>
      ),
      headerRight: () => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr('room.menuLabel')}
          onPress={menu}
          hitSlop={10}
        >
          <Icon ios="ellipsis.circle" android="more_horiz" />
        </Pressable>
      ),
    };
  }, [r, id, qc, roomKey, outboxKey, msgKey, tr]);

  if (!meId)
    return (
      <Empty
        kind="lock"
        title={tr('room.loginRequired')}
        action={{ title: tr('login'), onPress: () => router.push('/login') }}
      />
    );
  if (room.isPending || msgs.isPending) return <Loading variant="plain-list" />;
  if (!r && room.error instanceof ApiError && room.error.status === 404) {
    return <Empty kind="notfound" title={tr('room.notFound')} />;
  }
  if (!r || !msgs.data)
    return (
      <Empty
        title={tr('common:state.loadFailed')}
        action={{
          title: tr('common:action.retry'),
          onPress: () => {
            if (!r) void room.refetch();
            if (!msgs.data) void msgs.refetch();
          },
        }}
      />
    );

  const replyPreview = (m: PendingMessage) => chatPreview({ ...m, imageCount: m.images.length });

  const send = (input: Omit<SendMessageInput, 'clientId'>, preview?: Partial<ChatMessageDto>) => {
    if (useAuthStore.getState().version !== session) return;
    const clientId = uuid();
    const replyTo = replying && {
      id: replying.id,
      senderId: replying.senderId,
      kind: replying.kind,
      preview: replyPreview(replying),
      deleted: false,
    };
    const draft: PendingMessage = {
      id: clientId,
      roomId: id,
      senderId: meId,
      kind: input.kind,
      body: input.body ?? null,
      image: null,
      images: [],
      product: null,
      appointment: input.appointment ?? null,
      system: null,
      replyTo,
      warning: false,
      clientId,
      deleted: false,
      createdAt: new Date().toISOString(),
      pending: 'sending',
      ...preview,
    };
    setPending((ps) => [...ps, draft]);
    list.current?.scrollToOffset({ offset: 0, animated: false });
    setReplying(null);
    void deliver(draft, { ...input, clientId, ...(replyTo ? { replyToId: replyTo.id } : {}) });
  };

  const attach = () =>
    actionSheet(tr('attach.title'), [
      { label: tr('attach.camera'), onPress: () => void sendPhoto('camera') },
      { label: tr('attach.library'), onPress: () => void sendPhoto('library') },
      ...(r.product
        ? [
            {
              label: tr('attach.product'),
              onPress: () => send({ kind: 'PRODUCT', productId: r.product!.id }),
            },
          ]
        : []),
      { label: tr('attach.phrases'), onPress: () => setPhrases(true) },
      { label: tr('attach.appointment'), onPress: () => setAppointment(true) },
    ]);

  const sendPhoto = async (source: 'camera' | 'library') => {
    // 앨범은 여러 장(최대 CHAT_IMAGES_MAX)을 한 메시지로, 카메라는 한 장
    const assets = await pickImages(source, CHAT_IMAGES_MAX);
    if (!assets.length) return;
    try {
      const imgs = await uploadAll(assets.slice(0, CHAT_IMAGES_MAX));
      send({ kind: 'IMAGE', imageKeys: imgs.map((i) => i.key) }, { image: imgs[0], images: imgs });
    } catch (e) {
      Alert.alert(tr('errors.uploadFailed'), errMsg(e));
    }
  };

  const canSend = !r.blocked && !r.blockedMe && !r.counterpart.left;

  const buyable = r.role === 'buyer' && r.product?.status === 'ACTIVE' && r.product.saleType !== 'AUCTION';
  const tradable =
    !!r.product &&
    r.product.saleType !== 'AUCTION' &&
    (CHAT_TRADE_STATUSES as readonly string[]).includes(r.product.status);
  /** 판매자: 거래 상태 변경 — 바꾸면 방에 안내가 남는다 */
  const changeTrade = () =>
    actionSheet(
      tr('room.tradeTitle'),
      CHAT_TRADE_STATUSES.filter((s) => s !== r.product?.status).map((s) => ({
        label: label('productStatus', s),
        onPress: () =>
          void api.chat
            .trade(r.id, s)
            .then(() => qc.invalidateQueries({ queryKey: roomKey }))
            .catch((e: unknown) => Alert.alert(tr('errors.tradeFailed'), errMsg(e))),
      })),
    );

  return (
    <View style={{ flex: 1, backgroundColor: t.colors.background }}>
      <Stack.Screen options={headerOptions} />
      {r.product && (
        <Link href={{ pathname: '/products/[id]', params: { id: r.product.id } }} asChild>
          <Pressable
            accessibilityRole="link"
            style={StyleSheet.flatten([
              styles.product,
              { borderColor: t.colors.border, paddingHorizontal: gutter },
            ])}
          >
            <View
              style={[styles.thumb, { backgroundColor: r.product.image?.dominantColor ?? t.colors.surface2 }]}
            >
              {r.product.image && (
                <MediaImage
                  mediaKey={r.product.image.key}
                  displayWidth={44}
                  style={StyleSheet.absoluteFill}
                  contentFit="contain"
                />
              )}
            </View>
            <View style={{ flex: 1 }}>
              <Text variant="small" numberOfLines={1}>
                {r.product.title}
              </Text>
              <Text variant="bodyStrong">
                {r.product.status === 'SOLD' || r.product.status === 'RESERVED'
                  ? label('productStatus', r.product.status)
                  : r.product.price != null
                    ? formatPrice(r.product.price)
                    : label('saleType', 'AUCTION')}
              </Text>
            </View>
            {buyable && (
              <Button
                title={tr('room.buy')}
                size="sm"
                onPress={() => router.push({ pathname: '/checkout', params: { productId: r.product!.id } })}
              />
            )}
            {r.role === 'seller' && tradable && (
              <Button
                title={label('productStatus', r.product.status)}
                size="sm"
                variant="outline"
                onPress={changeTrade}
              />
            )}
          </Pressable>
        </Link>
      )}
      {disconnected && (
        <Text
          variant="caption"
          color="muted"
          accessibilityLiveRegion="polite"
          style={{ textAlign: 'center', paddingVertical: 4 }}
        >
          {tr('reconnecting')}
        </Text>
      )}
      <View style={{ flex: 1 }}>
        <FlatList
          ref={list}
          testID="chat-messages"
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          onScrollBeginDrag={() => composer.current?.closeStickers()}
          onScroll={({ nativeEvent }) => setShowLatest(nativeEvent.contentOffset.y > 160)}
          scrollEventThrottle={80}
          maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 48 }}
          alwaysBounceVertical={false}
          inverted
          data={items}
          keyExtractor={messageKey}
          contentContainerStyle={[readable, { flexGrow: 1, padding: 16, gap: 8 }]}
          onEndReached={() =>
            active &&
            msgs.hasNextPage &&
            !msgs.isFetching &&
            void msgs.fetchNextPage({ cancelRefetch: false })
          }
          renderItem={renderItem}
          ListHeaderComponent={
            typing ? (
              <Text variant="small" color="muted">
                {tr('room.typing', { name: r.counterpart.nickname })}
              </Text>
            ) : null
          }
          ListFooterComponent={
            !msgs.hasNextPage ? (
              <Text variant="caption" color="muted" style={{ textAlign: 'center', marginVertical: 12 }}>
                {tr('room.safetyFooter')}
              </Text>
            ) : null
          }
        />
        {showLatest && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr('latest')}
            onPress={() => list.current?.scrollToOffset({ offset: 0, animated: !t.senior })}
            style={[
              styles.round,
              {
                position: 'absolute',
                bottom: 12,
                right: gutter,
                width: t.touch,
                height: t.touch,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: t.colors.borderStrong,
                backgroundColor: t.colors.surface,
              },
            ]}
          >
            <Icon ios="arrow.down" android="arrow_downward" color="primary" />
          </Pressable>
        )}
      </View>
      {canSend && replying && (
        <Animated.View
          entering={FadeInDown.duration(160)}
          style={[
            styles.replyBar,
            { borderColor: t.colors.border, paddingLeft: gutter + 4, paddingRight: gutter - 4 },
          ]}
        >
          <View style={{ flex: 1 }}>
            <Text variant="caption">{tr('message.replyTo', { name: authorOf(replying.senderId) })}</Text>
            <Text variant="caption" color="muted" numberOfLines={1}>
              {localizePreview({ kind: replying.kind, preview: replyPreview(replying) })}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr('composer.cancelReply')}
            onPress={() => setReplying(null)}
            hitSlop={8}
            style={[styles.round, { width: t.touch, height: t.touch }]}
          >
            <Text color="muted">✕</Text>
          </Pressable>
        </Animated.View>
      )}
      {canSend ? (
        <Composer
          ref={composer}
          roomId={id}
          onSend={(body) => send({ kind: 'TEXT', body })}
          onAttach={attach}
        />
      ) : (
        <View
          style={[
            styles.blocked,
            { paddingBottom: Math.max(insets.bottom, 12), borderColor: t.colors.border },
          ]}
        >
          <Text color="muted">
            {r.counterpart.left
              ? tr('room.unavailable.left')
              : r.blocked
                ? tr('room.unavailable.blocked')
                : tr('room.unavailable.other')}
          </Text>
        </View>
      )}
      {phrases && (
        <PhrasesSheet
          onClose={() => setPhrases(false)}
          onPick={(p) => {
            composer.current?.append(p);
            setPhrases(false);
            composer.current?.focus();
          }}
        />
      )}
      {appointment && (
        <AppointmentSheet
          onClose={() => setAppointment(false)}
          onSubmit={(a) => {
            setAppointment(false);
            send({ kind: 'APPOINTMENT', appointment: a });
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  product: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  thumb: { width: 44, height: 44, overflow: 'hidden' },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  round: { borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  blocked: { alignItems: 'center', padding: 16, borderTopWidth: StyleSheet.hairlineWidth },
});
