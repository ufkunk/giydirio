// Kuyruk kaydındaki yerel kopyanın bugünkü yeri (plan A24). iOS uygulama güncellemesinde kapsayıcı
// klasörün yolu değişebilir: kayıttaki tam yola güvenilmez, yalnız dosya adı kullanılır.

/** Klasör dışına çıkamayan sade ad (`<id>.jpg`): ayraç, `%` kaçışı ve baştaki nokta yok. */
const SAFE_NAME = /^[\w-][\w.-]*$/;

/** Yolun son parçası (`<id>.jpg`); sorgu ve parça ekleri atılır. */
export function localFileName(uri: string): string {
  const path = uri.split(/[?#]/)[0] ?? uri;
  return path.replace(/\/+$/, '').split('/').pop() ?? path;
}

/**
 * Kayıttaki satırın yolunu dosya adından yeniden kurar (`locate`: ad → bugünkü tam yol). `null`
 * `null` kalır; adı güvenli olmayan kayıt da `null` olur ("telefonda yok").
 */
export function relocateFile<T extends { readonly fileUri: string | null }>(
  record: T,
  locate: (fileName: string) => string,
): T {
  const name = typeof record.fileUri === 'string' ? localFileName(record.fileUri) : '';
  return { ...record, fileUri: SAFE_NAME.test(name) ? locate(name) : null };
}
