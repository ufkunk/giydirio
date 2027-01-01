// P-04 ⋯ menüsü (g5-paylasim-5, -7; sözleşme 12.5, 12.6, 15.1, 15.2). Kendi paylaşımımda
// "Açıklamayı düzenle" (`canEditCaption` iken; → P-05) ve "Sil" (onaylı, tehlikeli). Başkasının
// paylaşımında "Şikayet et" (→ M-01 paylaşım şikayeti) ve kırmızı "Engelle" (→ M-02, yazar);
// kendi paylaşımımda bu iki satır yoktur (`CANNOT_TARGET_SELF`).
// Silme başarılıysa "Paylaşım silindi." kısa bildirimi, kart kalkar (P-02'de geri dönülür).
// Bağlantı yoksa kartta "Bağlantı yok." + "Tekrar dene" (yeniden onay sorulmaz).
import type { Share } from '@kombin/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useCallback, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ApiError, NetworkError } from '../api/errors.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { Button } from '../components/Button.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Icon, type IconName } from '../components/Icon.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { requestBlock } from '../moderation/BlockDialog.tsx';
import { isFriendInCache } from '../moderation/cache.ts';
import { BLOCK_TEXTS, REPORT_TEXTS } from '../moderation/texts.ts';
import { restartRefresh } from '../query/patchCache.ts';
import { useSinglePush } from '../settings/useSinglePush.ts';
import { useTheme } from '../theme/theme.ts';
import { sizes, spacing, typography } from '../theme/tokens.ts';
import { WEAR_KEYS } from '../wear/api.ts';
import { SHARE_KEYS, deleteShare } from './api.ts';
import { updateShareEverywhere } from './hooks.ts';
import { MENU_TEXTS as T } from './texts.ts';

// Ekranlar arası "Paylaşım silindi." (P-02'den silinince dönülen Akış / Profil gösterir).
let flash: string | null = null;

export function takeShareFlash(): string | null {
  const message = flash;
  flash = null;
  return message;
}

type DeleteProblem = { readonly kind: 'offline' } | { readonly kind: 'api'; readonly text: string };

function MenuRow({
  icon,
  label,
  danger = false,
  onPress,
  testID,
}: {
  icon: IconName;
  label: string;
  danger?: boolean;
  onPress: () => void;
  testID: string;
}) {
  const { colors } = useTheme();
  const color = danger ? colors.danger : colors.text;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface2 }]}
    >
      <Icon name={icon} color={color} />
      <Text style={[styles.rowText, { color }, danger && styles.dangerText]}>{label}</Text>
    </Pressable>
  );
}

export function useShareActions(options: {
  onDeleted?: (share: Share) => void;
  /** `null`: ekran kapanacak; bildirim dönülen ekranda gösterilir. */
  showToast: ((message: string) => void) | null;
}) {
  const { onDeleted, showToast } = options;
  const client = useQueryClient();
  const router = useRouter();
  // Çift dokunuşta iki M-01 açılmasın (Kugisaki M6b K-6).
  const singlePush = useSinglePush();
  const { colors } = useTheme();
  const [menu, setMenu] = useState<Share | null>(null);
  const [menuOwn, setMenuOwn] = useState(false);
  const [confirm, setConfirm] = useState<Share | null>(null);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<ReadonlyMap<string, DeleteProblem>>(() => new Map());

  const setProblem = useCallback((id: string, problem: DeleteProblem | null) => {
    setProblems((current) => {
      const next = new Map(current);
      if (problem) next.set(id, problem);
      else next.delete(id);
      return next;
    });
  }, []);

  const runDelete = useCallback(
    async (share: Share) => {
      setBusy(true);
      setProblem(share.id, null);
      try {
        await deleteShare(share.id);
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) {
          setBusy(false);
          setConfirm(null);
          setProblem(
            share.id,
            error instanceof NetworkError || !(error instanceof ApiError)
              ? { kind: 'offline' }
              : { kind: 'api', text: error.message },
          );
          return;
        }
        // 404: zaten silinmiş; silindi sayılır.
      }
      setBusy(false);
      setConfirm(null);
      updateShareEverywhere(client, share.id, () => null);
      client.removeQueries({ queryKey: SHARE_KEYS.share(share.id) });
      restartRefresh(client, SHARE_KEYS.feed);
      void client.invalidateQueries({ queryKey: SHARE_KEYS.myRoot });
      void client.invalidateQueries({ queryKey: WEAR_KEYS.wearLogs });
      if (showToast) showToast(T.deleted);
      else flash = T.deleted;
      onDeleted?.(share);
    },
    [client, onDeleted, setProblem, showToast],
  );

  /** Kartın ⋯ düğmesi (`own`: kendi paylaşımım; kart `share.own` veya yazar kimliğiyle verir). */
  const menuFor = useCallback(
    (share: Share, own: boolean): (() => void) | null =>
      // Kendi paylaşımım ama `own` alanı yok (beklenmeyen yanıt): menüde satır kalmaz, ⋯ yok.
      own && !share.own
        ? null
        : () => {
            setMenuOwn(own);
            setMenu(share);
          },
    [],
  );

  /** Silme sorunu kutusu (kartın altında). */
  const footerFor = (share: Share): ReactNode => {
    const problem = problems.get(share.id);
    if (!problem) return null;
    if (problem.kind === 'api') {
      return <MessageBox kind="err" icon="uyari" text={problem.text} testID="share-delete-error" />;
    }
    return (
      <MessageBox kind="err" icon="baglantiyok" text={T.offline} testID="share-delete-offline">
        <Button
          label={T.retry}
          variant="secondary"
          small
          icon="yenile"
          onPress={() => void runDelete(share)}
          testID="share-delete-retry"
        />
      </MessageBox>
    );
  };

  const elements = (
    <>
      <BottomSheet
        visible={menu !== null}
        onClose={() => setMenu(null)}
        testID="share-menu"
        footer={<Button label={T.cancel} variant="secondary" onPress={() => setMenu(null)} />}
      >
        <View style={[styles.rows, { borderColor: colors.border }]}>
          {menu && !menuOwn ? (
            <>
              <MenuRow
                icon="sikayet"
                label={REPORT_TEXTS.menu}
                testID="share-menu-report"
                onPress={() => {
                  const id = menu.id;
                  setMenu(null);
                  singlePush({ pathname: '/sikayet', params: { tur: 'paylasim', id } });
                }}
              />
              <MenuRow
                icon="engel"
                label={BLOCK_TEXTS.menu}
                danger
                testID="share-menu-block"
                onPress={() => {
                  const author = menu.author;
                  setMenu(null);
                  // Akışta yalnız arkadaşların paylaşımları görünür (13.1); profil biliniyorsa o.
                  requestBlock({ user: author, friend: isFriendInCache(client, author.id, true) });
                }}
              />
            </>
          ) : null}
          {menu && menuOwn && menu.own?.canEditCaption ? (
            <MenuRow
              icon="belge"
              label={T.editCaption}
              testID="share-menu-edit"
              onPress={() => {
                const id = menu.id;
                setMenu(null);
                router.push(`/aciklama/${id}`);
              }}
            />
          ) : null}
          {menu && menuOwn ? (
            <MenuRow
              icon="sil"
              label={T.delete}
              danger
              testID="share-menu-delete"
              onPress={() => {
                setConfirm(menu);
                setMenu(null);
              }}
            />
          ) : null}
        </View>
      </BottomSheet>
      <ConfirmDialog
        visible={confirm !== null}
        title={T.deleteTitle}
        body={T.deleteBody}
        confirmLabel={T.delete}
        cancelLabel={T.cancel}
        danger
        busy={busy}
        onConfirm={() => {
          if (confirm) void runDelete(confirm);
        }}
        onCancel={() => {
          if (!busy) setConfirm(null);
        }}
        testID="share-delete"
      />
    </>
  );

  return { menuFor, footerFor, elements };
}

const styles = StyleSheet.create({
  rows: { marginHorizontal: -spacing.lg },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: sizes.listRow,
    paddingHorizontal: spacing.lg,
  },
  rowText: { ...typography.body, flex: 1 },
  dangerText: { fontWeight: '600' },
});
