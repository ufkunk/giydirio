// Test yardımcıları: `fetch` sahtesi ve istek başlıklarını okuma.

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
  /** Çok parçalı gövde (`FormData`), varsa. */
  form: FormData | undefined;
  signal: AbortSignal | undefined;
}

export function jsonResponse(status: number, body?: unknown, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

type Handler = (request: RecordedRequest) => Response | Promise<Response>;

/** `global.fetch`'i sahteyle değiştirir; yapılan istekleri kaydeder. */
export function mockFetch(handler: Handler): { requests: RecordedRequest[]; mock: jest.Mock } {
  const requests: RecordedRequest[] = [];
  const mock = jest.fn((input: string, init: RequestInit = {}) => {
    const request: RecordedRequest = {
      url: input,
      method: init.method ?? 'GET',
      headers: { ...(init.headers as Record<string, string> | undefined) },
      body: typeof init.body === 'string' ? init.body : undefined,
      form:
        typeof FormData !== 'undefined' && init.body instanceof FormData ? init.body : undefined,
      signal: init.signal ?? undefined,
    };
    requests.push(request);
    return Promise.resolve(handler(request));
  });
  global.fetch = mock as unknown as typeof fetch;
  return { requests, mock };
}

/** Başlık adını büyük/küçük harfe duyarsız arar. */
export function headerNames(request: RecordedRequest): string[] {
  return Object.keys(request.headers).map((name) => name.toLowerCase());
}

/** `expo-file-system` sahtesinin dosya kümesi (test/setup.ts). */
export function fileSet(): Set<string> {
  return (jest.requireMock('expo-file-system') as { __files: Set<string> }).__files;
}

export function secureStoreMap(): Map<string, string> {
  return (jest.requireMock('expo-secure-store') as { __store: Map<string, string> }).__store;
}
