// Bileşenler: "Bağlantı yok" şeridi (S-03), "Güncelle" ekranı (S-02), alt sekme çubuğu,
// açılış (S-01), açık/koyu tema.
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as ReactNative from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Button } from '../src/components/Button';
import { LaunchScreen, LAUNCH_SPINNER_DELAY_MS } from '../src/components/LaunchScreen';
import { RemovedSharesDialog } from '../src/components/RemovedSharesDialog';
import { OfflineBanner } from '../src/components/OfflineBanner';
import { TabItem } from '../src/components/TabBar';
import { TabPlaceholder } from '../src/components/TabPlaceholder';
import { darkColors, lightColors } from '../src/theme/tokens';
import { UpdateRequiredScreen } from '../src/update/UpdateRequiredScreen';

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function withSafeArea(node: React.ReactElement) {
  return <SafeAreaProvider initialMetrics={metrics}>{node}</SafeAreaProvider>;
}

type AnyStyle = ReactNative.ViewStyle & ReactNative.TextStyle;

function flatStyle(element: { props: { style?: unknown } }): AnyStyle {
  return (
    ReactNative.StyleSheet.flatten(element.props.style as ReactNative.StyleProp<AnyStyle>) ?? {}
  );
}

function mockScheme(scheme: 'light' | 'dark') {
  jest.spyOn(ReactNative, 'useColorScheme').mockReturnValue(scheme);
}

afterEach(() => jest.restoreAllMocks());

describe('OfflineBanner', () => {
  it('ana sekmelerde iki cümle, hesap ekranlarında yalnız "Bağlantı yok."', async () => {
    const { rerender } = await render(<OfflineBanner variant="cached" />);
    expect(screen.getByText('Bağlantı yok. Son kaydedilen hâli görüyorsun.')).toBeTruthy();
    await rerender(<OfflineBanner variant="plain" />);
    expect(screen.getByText('Bağlantı yok.')).toBeTruthy();
  });

  it('ters renk: text zemin, bg yazı; 40 yükseklik', async () => {
    mockScheme('light');
    await render(<OfflineBanner variant="plain" />);
    const strip = flatStyle(screen.getByTestId('offline-banner'));
    expect(strip.backgroundColor).toBe(lightColors.text);
    expect(strip.minHeight).toBe(40);
    expect(flatStyle(screen.getByText('Bağlantı yok.')).color).toBe(lightColors.bg);
  });

  it('koyu temada koyu belirteçler', async () => {
    mockScheme('dark');
    await render(<OfflineBanner variant="plain" />);
    expect(flatStyle(screen.getByTestId('offline-banner')).backgroundColor).toBe(darkColors.text);
  });
});

describe('UpdateRequiredScreen', () => {
  const handlers = () => ({
    onUpdate: jest.fn(),
    onSignOut: jest.fn(),
    onDeleteAccount: jest.fn(),
  });

  it('metinler ve düğmeler (oturum varken)', async () => {
    const h = handlers();
    await render(
      withSafeArea(
        <UpdateRequiredScreen currentVersion="1.0.3" minAppVersion="1.1.0" signedIn {...h} />,
      ),
    );
    expect(screen.getByRole('header', { name: 'Uygulamanın yeni sürümünü yükle.' })).toBeTruthy();
    expect(screen.getByText('Sürüm 1.0.3 · Gereken en düşük sürüm 1.1.0')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Güncelle' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Çıkış yap' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Hesabımı sil' }));
    expect(h.onUpdate).toHaveBeenCalledTimes(1);
    expect(h.onSignOut).toHaveBeenCalledTimes(1);
    expect(h.onDeleteAccount).toHaveBeenCalledTimes(1);
  });

  it('oturum yokken "Çıkış yap" görünmez; yalnız 426 varken sürüm satırı kısadır', async () => {
    await render(
      withSafeArea(
        <UpdateRequiredScreen
          currentVersion="1.0.3"
          minAppVersion={null}
          signedIn={false}
          {...handlers()}
        />,
      ),
    );
    expect(screen.queryByRole('button', { name: 'Çıkış yap' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Hesabımı sil' })).toBeTruthy();
    expect(screen.getByText('Sürüm 1.0.3')).toBeTruthy();
  });

  it('mağaza adresi yokken "Güncelle" pasif', async () => {
    await render(
      withSafeArea(
        <UpdateRequiredScreen
          currentVersion="1.0.3"
          minAppVersion="1.1.0"
          signedIn={false}
          onUpdate={null}
          onSignOut={jest.fn()}
          onDeleteAccount={jest.fn()}
        />,
      ),
    );
    expect(screen.getByRole('button', { name: 'Güncelle' })).toBeDisabled();
  });

  it('Android geri tuşu uygulamayı kapatır', async () => {
    let backHandler: (() => boolean | null | undefined) | undefined;
    jest
      .spyOn(ReactNative.BackHandler, 'addEventListener')
      .mockImplementation((_event, handler) => {
        backHandler = () => (handler as () => boolean | null | undefined)();
        return { remove: jest.fn() };
      });
    const exitApp = jest
      .spyOn(ReactNative.BackHandler, 'exitApp')
      .mockImplementation(() => undefined);
    await render(
      withSafeArea(
        <UpdateRequiredScreen
          currentVersion="1.0.3"
          minAppVersion="1.1.0"
          signedIn={false}
          {...handlers()}
        />,
      ),
    );
    expect(backHandler?.()).toBe(true);
    expect(exitApp).toHaveBeenCalledTimes(1);
  });
});

describe('TabItem', () => {
  it('seçili sekme: hap zemin + kalın etiket + primary-strong (yalnız renk değil)', async () => {
    mockScheme('light');
    const onPress = jest.fn();
    await render(
      <TabItem
        title="Gardırop"
        icon="gardirop"
        focused
        onPress={onPress}
        onLongPress={jest.fn()}
      />,
    );
    const tab = screen.getByRole('tab', { name: 'Gardırop' });
    expect(tab).toBeSelected();
    const label = flatStyle(screen.getByText('Gardırop'));
    expect(label.fontWeight).toBe('700');
    expect(label.color).toBe(lightColors.primaryStrong);
    await fireEvent.press(tab);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('seçili olmayan sekme', async () => {
    mockScheme('light');
    await render(
      <TabItem
        title="Profil"
        icon="profil"
        focused={false}
        onPress={jest.fn()}
        onLongPress={jest.fn()}
      />,
    );
    expect(screen.getByRole('tab', { name: 'Profil' })).not.toBeSelected();
    const label = flatStyle(screen.getByText('Profil'));
    expect(label.fontWeight).toBe('500');
    expect(label.color).toBe(lightColors.textMuted);
  });
});

describe('LaunchScreen', () => {
  it('1 sn geçerse "Yükleniyor" göstergesi', async () => {
    jest.useFakeTimers();
    try {
      await render(<LaunchScreen />);
      expect(screen.getByLabelText('Giydirio')).toBeTruthy();
      expect(screen.queryByTestId('launch-spinner')).toBeNull();
      await act(async () => {
        jest.advanceTimersByTime(LAUNCH_SPINNER_DELAY_MS);
      });
      expect(screen.getByLabelText('Yükleniyor')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('Button (M2b)', () => {
  it('tehlikeli ikincil (S-06 "Hesabımı sil"): surface zemin, danger yazı ve 1,5 çerçeve', async () => {
    mockScheme('dark');
    await render(<Button label="Hesabımı sil" variant="secondaryDanger" onPress={jest.fn()} />);
    const button = flatStyle(screen.getByRole('button', { name: 'Hesabımı sil' }));
    expect(button.backgroundColor).toBe(darkColors.surface);
    expect(button.borderColor).toBe(darkColors.danger);
    expect(button.borderWidth).toBe(1.5);
    expect(flatStyle(screen.getByText('Hesabımı sil')).color).toBe(darkColors.danger);
  });

  it('küçük birincil (S-07 "Tamam"): 44 yükseklik, 15 yazı', async () => {
    await render(<Button label="Tamam" small onPress={jest.fn()} />);
    expect(flatStyle(screen.getByRole('button', { name: 'Tamam' })).minHeight).toBe(44);
    expect(flatStyle(screen.getByText('Tamam')).fontSize).toBe(15);
  });
});

describe('RemovedSharesDialog (S-07)', () => {
  it('koyu temada pencere surface, köşe 24; N = 0 iken görünmez', async () => {
    mockScheme('dark');
    const { rerender } = await render(
      <RemovedSharesDialog count={2} onDismiss={jest.fn()} onOpenGuidelines={jest.fn()} />,
    );
    const dialog = flatStyle(screen.getByTestId('removed-shares-dialog'));
    expect(dialog.backgroundColor).toBe(darkColors.surface);
    expect(dialog.borderRadius).toBe(24);
    expect(screen.getByRole('header', { name: 'Paylaşımların kaldırıldı' })).toBeTruthy();
    expect(
      screen.getByText('2 paylaşımın topluluk kurallarına aykırı bulunduğu için kaldırıldı.'),
    ).toBeTruthy();
    await rerender(
      <RemovedSharesDialog count={0} onDismiss={jest.fn()} onOpenGuidelines={jest.fn()} />,
    );
    expect(screen.queryByTestId('removed-shares-dialog')).toBeNull();
  });
});

describe('TabPlaceholder', () => {
  it('büyük başlık', async () => {
    await render(<TabPlaceholder title="Kombin" />);
    expect(screen.getByRole('header', { name: 'Kombin' })).toBeTruthy();
  });
});
