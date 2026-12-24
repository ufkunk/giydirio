// "Kombinin parçaları silindiği için paylaşım yapılamadı." (g5-paylasim-3 notu; sözleşme 12.3
// "Hepsi silindiyse"): kuyruktaki gönderim `404` alınca bir kez, Akış ya da Giydiklerim hangisi önce
// açık (odakta) ise orada gösterilir; telefonda "gösterildi" diye işaretlenir, "Tamam" ile kalkar.
import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { Button } from '../components/Button.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import { spacing } from '../theme/tokens.ts';
import { shareQueue, useShareQueue } from './queue.ts';
import { FEED_TEXTS as T } from './texts.ts';

export function RemovedNotice({ testID }: { testID: string }) {
  const data = useShareQueue();
  const focused = useIsFocused();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (focused && data.removedNotice && shareQueue.takeRemovedNotice()) setVisible(true);
  }, [focused, data.removedNotice]);
  if (!visible) return null;
  return (
    <View style={styles.wrap} accessibilityLiveRegion="polite">
      <MessageBox kind="info" icon="bilgi" text={T.removedNotice} testID={testID}>
        <Button
          label={T.ok}
          variant="secondary"
          small
          onPress={() => setVisible(false)}
          testID={`${testID}-ok`}
        />
      </MessageBox>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: spacing.md },
});
