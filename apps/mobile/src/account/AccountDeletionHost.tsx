// Y-08 tam ekran pencere olarak: S-02 Güncelle, S-05 Yasal kabul ve S-06 Askı tek ekranlık dallar
// olduğu için (yığına ekran eklenmez; S-02 ayrıca her şeyin üstünde çizilir) "Hesabımı sil" formu
// kök yerleşimdeki bu pencerede açılır (akis.md Y-08 "S-02 ve S-06'dan da açılır").
// Kip açılışta seçilir (deletion.ts): oturum varsa 6.7 (şifre), yoksa 5.8 (e-posta/kullanıcı adı +
// şifre; askıda uyarıyla). Pencere açıkken oturum düşerse kip değişmez; pencere kapanır.
// Android geri tuşu ve üstteki Geri pencereyi kapatır; siliniyorken yok sayılır.
import { useCallback, useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMe } from '../api/me.ts';
import { useSuspension } from '../session/suspension.ts';
import { useTheme } from '../theme/theme.ts';
import { AccountDeletionView } from './AccountDeletionView.tsx';
import { closeAccountDeletion, useAccountDeletionMode, type DeletionMode } from './deletion.ts';

export function AccountDeletionHost() {
  const mode = useAccountDeletionMode();
  if (mode === null) return null;
  return <DeletionModal mode={mode} />;
}

function DeletionModal({ mode }: { mode: DeletionMode }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const suspension = useSuspension();
  const session = mode === 'session';
  const me = useMe(false);
  const [busy, setBusy] = useState(false);

  const close = useCallback(() => {
    if (!busy) closeAccountDeletion();
  }, [busy]);

  return (
    <Modal visible animationType="slide" onRequestClose={close}>
      <View
        style={[styles.fill, { backgroundColor: colors.bg, paddingTop: insets.top }]}
        testID="delete-account-modal"
      >
        <AccountDeletionView
          mode={mode}
          username={session ? (me.data?.username ?? null) : null}
          initialIdentifier={suspension?.identifier ?? ''}
          suspended={!session && suspension !== null}
          onBack={close}
          onBusyChange={setBusy}
        />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
