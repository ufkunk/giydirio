// H-01 silinme uyarısı kutusu (h1-uyari, S-304): sarı kutu; metinde "24 saat" geçiyorsa uyarı
// üçgeni, yalnız gün varsa saat simgesi. Kapatılamaz, girişi engellemez.
// Ekran okuyucu: kutu tek metindir. Kibar duyuru bir kez, kutu çıkınca ve son gün metnine geçince;
// gün sayısı değişince yinelenmez (bu yüzden canlı bölge kapalıdır).
import { useEffect, useEffectEvent } from 'react';
import { AccessibilityInfo } from 'react-native';
import { T } from '../auth/texts.ts';
import { MessageBox } from '../components/MessageBox.tsx';
import type { UnsentNotice } from './unsentNotice.ts';

function textOf(notice: UnsentNotice): string {
  switch (notice.kind) {
    case 'photos':
      return T.unsentPhotos(notice.days);
    case 'both':
      return T.unsentBoth(notice.days);
    case 'photosLastDay':
      return T.unsentPhotosLastDay;
    case 'share':
      return T.unsentShare;
  }
}

export interface UnsentNoticeBoxProps {
  notice: UnsentNotice;
  /** Oturum bu açılışta düştü: S-04 cümlesi kalın ilk satır olur. */
  sessionExpired: boolean;
}

export function UnsentNoticeBox({ notice, sessionExpired }: UnsentNoticeBoxProps) {
  const text = textOf(notice);
  const lead = sessionExpired ? `${T.sessionExpired}\n` : undefined;
  const announce = useEffectEvent(() => {
    AccessibilityInfo.announceForAccessibilityWithOptions(`${lead ?? ''}${text}`, { queue: true });
  });
  const lastDay = notice.kind === 'photosLastDay';
  useEffect(() => {
    announce();
  }, [lastDay]);
  return (
    <MessageBox
      kind="warn"
      icon={notice.kind === 'photos' ? 'saat' : 'uyari'}
      boldLead={lead}
      text={text}
      live={false}
      testID="notice-unsent"
    />
  );
}
