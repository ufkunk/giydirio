// Formdaki tek hata/bilgi kutusu; bağlantı yoksa içinde "Tekrar dene" (ikincil küçük düğme,
// yenile simgesi; g2-hesap-9 S-03).
import { Button } from '../components/Button.tsx';
import { MessageBox } from '../components/MessageBox.tsx';
import type { FormBox } from './submitErrors.ts';
import { T } from './texts.ts';

export function FormBoxView({
  box,
  onRetry,
  testID = 'form-box',
}: {
  box: FormBox | null;
  onRetry?: () => void;
  testID?: string;
}) {
  if (!box) return null;
  return (
    <MessageBox kind={box.kind} icon={box.icon} text={box.text} testID={testID}>
      {box.retry && onRetry ? (
        <Button label={T.retry} variant="secondary" small icon="yenile" onPress={onRetry} />
      ) : null}
    </MessageBox>
  );
}
