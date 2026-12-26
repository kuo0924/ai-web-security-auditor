import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, FlatList, Platform, Pressable, View, useWindowDimensions } from 'react-native';
import { Stack, router } from 'expo-router';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import * as ScreenCapture from 'expo-screen-capture';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatDuration } from '../core/format';
import { formatShotDate } from '../core/photoMeta';
import { unlock } from '../core/unlock';
import type { HiddenItem } from '../data/repo';
import { useVault } from '../state/AppProvider';
import type { VaultController } from '../state/vault';
import { useTheme } from '../theme';
import { Button, EmptyState, Icon, Sheet, Text } from '../ui';

const GAP = 6;

/** S15 上鎖相簿。進來一定要先解鎖；App 進背景就重新上鎖；這個畫面不能截圖 */
export default function VaultScreen() {
  const t = useTheme();
  const { vault, state } = useVault();
  const [open, setOpen] = useState(false);
  const [noLock, setNoLock] = useState(false);
  const asking = useRef(false);

  // 整個畫面（含解鎖前）都擋截圖，最近使用的 App 清單也看不到內容
  useEffect(() => {
    if (Platform.OS === 'web') return;
    void ScreenCapture.preventScreenCaptureAsync('vault').catch(() => {});
    return () => void ScreenCapture.allowScreenCaptureAsync('vault').catch(() => {});
  }, []);

  const ask = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      const r = await unlock();
      setNoLock(r === 'no_lock');
      if (r === 'ok') setOpen(true);
    } catch {
      // 解鎖視窗開不起來：留在上鎖畫面，可以再按一次
    } finally {
      asking.current = false;
    }
  }, []);
  useEffect(() => {
    void ask();
  }, [ask]);

  // 進背景就上鎖。系統的解鎖、刪除確認視窗也會讓 App 短暫進背景，那段時間不算
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background' && !asking.current && !vault?.getState().busy) setOpen(false);
    });
    return () => sub.remove();
  }, [vault]);

  return (
    <View style={{ flex: 1, backgroundColor: t.color.bg }}>
      <Stack.Screen options={{ title: '上鎖相簿', headerShown: true, headerShadowVisible: false }} />
      {!vault || !state ? null : open ? (
        <VaultContent vault={vault} noLock={noLock} />
      ) : (
        <View style={{ flex: 1, justifyContent: 'center' }}>
          <EmptyState
            icon="lock"
            title={noLock ? '這支手機沒有設定螢幕鎖' : '上鎖相簿'}
            body={noLock ? '沒有螢幕鎖，任何拿到手機的人都能打開這裡。建議先到手機設定加上螢幕鎖。' : '用指紋、臉部或手機的螢幕鎖打開。'}
            action={noLock ? { label: '還是要打開', onPress: () => setOpen(true) } : { label: '解鎖', onPress: () => void ask() }}
          />
        </View>
      )}
    </View>
  );
}

function VaultContent({ vault, noLock }: { vault: VaultController; noLock: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { state } = useVault();
  const [view, setView] = useState<HiddenItem | null>(null);
  const [message, setMessage] = useState<{ title: string; body: string } | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const method = vault.method();
  const cols = width >= 700 ? 5 : 3;
  const pad = t.space[4];
  const size = (width - pad * 2 - GAP * (cols - 1)) / cols;
  if (!state) return null;
  const { pending, locked, lost, busy, progress } = state;

  const lock = async () => {
    const r = await vault.lock();
    const left = r.requested - r.locked;
    if (r.outcome === 'cancelled') setMessage({ title: '沒有上鎖', body: '你在系統視窗按了不允許，照片都還在相簿裡，什麼都沒有改變。' });
    else if (r.outcome === 'no_space') setMessage({ title: '空間不夠', body: `上鎖了 ${r.locked} 張，還有 ${left} 張留在相簿裡。上鎖時需要先多存一份，請清出空間後再試一次。` });
    else if (left > 0) setMessage({ title: r.locked ? `上鎖了 ${r.locked} 張` : '沒有上鎖成功', body: `${left} 張沒有成功，還在相簿裡，可以再試一次。` });
    else if (r.locked) setMessage({ title: `上鎖了 ${r.locked} 張`, body: method === 'ios_hidden' ? '在「照片」App 的「已隱藏」相簿裡。' : '相簿和其他 App 都看不到了，只有在這裡能打開。' });
  };
  const restore = async (ids: string[]) => {
    setView(null);
    setConfirmAll(false);
    const r = await vault.restore(ids);
    setMessage(
      r.failed
        ? { title: `搬回了 ${r.restored} 張`, body: `${r.failed} 張沒有成功，仍然安全地鎖在這裡，可以再試一次。` }
        : { title: `搬回了 ${r.restored} 張`, body: '已經回到手機相簿原本的位置。' },
    );
  };

  if (method === 'unsupported')
    return (
      <View style={{ flex: 1, justifyContent: 'center' }}>
        <EmptyState
          icon="lock"
          title="這支手機不支援上鎖相簿"
          body="需要 Android 11 以上。往上滑過的照片都還在相簿裡。"
          action={pending.length ? { label: `${pending.length} 張放回待整理`, onPress: () => void vault.cancelPending() } : { label: '回去整理', onPress: () => router.back() }}
        />
      </View>
    );

  const header = (
    <View style={{ gap: t.space[3], marginBottom: t.space[3] }}>
      {pending.length ? (
        <View style={{ backgroundColor: t.color.surface, borderRadius: t.radius.lg, padding: t.space[5], gap: t.space[3] }}>
          <Text variant="title" accessibilityRole="header">{pending.length} 張還沒上鎖</Text>
          <Text color="text-muted" variant="footnote">
            {method === 'ios_hidden' ? '這些照片還在相簿裡看得到。' : '這些照片還在相簿裡看得到。上鎖時會先存一份進來、確認完整，再由系統問你要不要刪除相簿裡的原檔，請按「允許」。'}
          </Text>
          <View style={{ flexDirection: 'row', gap: GAP }}>
            {pending.slice(0, 5).map((p) => (
              <Image key={p.asset_id} source={{ uri: vault.uriFor(p) ?? undefined }} style={{ width: 48, height: 48, borderRadius: t.radius.sm, backgroundColor: t.color.border }} contentFit="cover" />
            ))}
          </View>
          <Button label={progress ? `正在存 ${progress.done + 1} / ${progress.total}` : `上鎖 ${pending.length} 張`} variant="hide" icon="lock" loading={busy} onPress={() => void lock()} />
          <Button label="不隱藏了，放回待整理" variant="ghost" disabled={busy} onPress={() => void vault.cancelPending()} />
        </View>
      ) : null}
      {noLock ? <Note icon="info" text="這支手機沒有設定螢幕鎖，任何拿到手機的人都能打開這裡。" /> : null}
      {lost ? <Note icon="info" text={`有 ${lost} 張的檔案找不到了，可能是 App 的資料被清除過。`} /> : null}
      {locked.length ? (
        <>
          <Text variant="footnote" color="text-muted">{locked.length} 張已上鎖</Text>
          {method === 'android_vault' ? <Note icon="info" text="移除 Onceover 或清除它的資料，這裡的照片會一起消失。換手機或移除前，請先全部搬回相簿。" /> : null}
        </>
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={locked}
        keyExtractor={(i) => i.asset_id}
        key={cols}
        numColumns={cols}
        ListHeaderComponent={header}
        ListEmptyComponent={
          pending.length ? undefined : <EmptyState icon="lock" title="上鎖相簿是空的" body="整理時往上滑，就能把不想被看到的照片藏到這裡。" action={{ label: '回去整理', onPress: () => router.back() }} />
        }
        contentContainerStyle={{ padding: pad, paddingBottom: 140 }}
        columnWrapperStyle={{ gap: GAP, marginBottom: GAP }}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`上鎖的${item.media_type === 'video' ? `影片 ${formatDuration(item.duration_ms)}` : '照片'}，${formatShotDate(item.created_at ?? null).date}`}
            onPress={() => setView(item)}
            style={{ width: size, height: size, borderRadius: t.radius.md, overflow: 'hidden', backgroundColor: t.color.surface, alignItems: 'center', justifyContent: 'center' }}
          >
            {vault.uriFor(item) ? <Image source={{ uri: vault.uriFor(item)! }} style={{ width: '100%', height: '100%' }} contentFit="cover" recyclingKey={item.asset_id} cachePolicy="memory" /> : <Icon name="hide" color="text-muted" />}
            {item.media_type === 'video' ? (
              <View style={{ position: 'absolute', left: 6, bottom: 6, paddingHorizontal: 6, paddingVertical: 2, borderRadius: t.radius.pill, backgroundColor: t.overlay.glass }}>
                <Text variant="caption" scheme="dark" color="on-photo" maxScale={1.2}>{formatDuration(item.duration_ms)}</Text>
              </View>
            ) : null}
          </Pressable>
        )}
      />
      {locked.length ? (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: pad, paddingBottom: insets.bottom + pad, backgroundColor: t.color.bg, borderTopWidth: 1, borderTopColor: t.color.border }}>
          <Button
            label={busy && !pending.length && progress ? `正在搬回 ${progress.done + 1} / ${progress.total}` : '全部搬回相簿'}
            variant="secondary"
            icon="restore"
            disabled={busy}
            onPress={() => setConfirmAll(true)}
          />
        </View>
      ) : null}

      {view ? <Viewer item={view} uri={vault.uriFor(view)} onClose={() => setView(null)} onRestore={() => void restore([view.asset_id])} /> : null}

      <Sheet visible={confirmAll} onClose={() => setConfirmAll(false)} title={`搬回 ${locked.length} 張？`}>
        <Text>照片會回到手機相簿原本的位置，其他 App 又看得到了。</Text>
        <Button label="搬回相簿" onPress={() => void restore(locked.map((l) => l.asset_id))} />
        <Button label="取消" variant="ghost" onPress={() => setConfirmAll(false)} />
      </Sheet>
      <Sheet visible={!!message} onClose={() => setMessage(null)} title={message?.title}>
        <Text>{message?.body}</Text>
        <Button label="好" onPress={() => setMessage(null)} />
      </Sheet>
    </View>
  );
}

function Note({ icon, text }: { icon: 'info'; text: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: t.space[2], alignItems: 'flex-start' }}>
      <Icon name={icon} size={16} color="text-muted" />
      <Text variant="footnote" color="text-muted" style={{ flex: 1 }}>{text}</Text>
    </View>
  );
}

/** 全螢幕看一張。用同一個視窗裡的覆蓋層，不用 Modal：Modal 是另一個視窗，防截圖不一定有效 */
function Viewer({ item, uri, onClose, onRestore }: { item: HiddenItem; uri: string | null; onClose: () => void; onRestore: () => void }) {
  const t = useTheme('dark');
  const insets = useSafeAreaInsets();
  const shot = formatShotDate(item.created_at ?? null);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose]);
  return (
    <View accessibilityViewIsModal style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: t.color['photo-backdrop'] }}>
      <View style={{ flex: 1 }}>
        {uri ? item.media_type === 'video' ? <LockedVideo uri={uri} /> : <Image source={{ uri }} style={{ flex: 1 }} contentFit="contain" cachePolicy="memory" accessibilityLabel="上鎖的照片，全螢幕" /> : null}
      </View>
      <View style={{ padding: t.space[4], paddingBottom: insets.bottom + t.space[4], gap: t.space[2] }}>
        <Text scheme="dark" color="text-muted" variant="footnote" style={{ textAlign: 'center' }}>{`${shot.date} ${shot.time}`}</Text>
        <View style={{ flexDirection: 'row', gap: t.space[2] }}>
          <View style={{ flex: 1 }}><Button scheme="dark" variant="secondary" label="關閉" onPress={onClose} /></View>
          <View style={{ flex: 1 }}><Button scheme="dark" label="搬回相簿" icon="restore" onPress={onRestore} /></View>
        </View>
      </View>
    </View>
  );
}

function LockedVideo({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => {
    p.play();
  });
  return <VideoView player={player} style={{ flex: 1 }} contentFit="contain" nativeControls fullscreenOptions={{ enable: false }} />;
}
