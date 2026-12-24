// G-06 hızlı etiketleme sırası (g3-gardirop-9/10; KOMBIN-GARDIROP-02). Saf durum geçişleri.
// - Sıra etiket bekleyen parçalardan, yükleme sırasıyla kurulur; yükleme sürerken yeni gelen
//   parçalar sıranın sonuna eklenir ("Kalanlar yüklendikçe burada görünecek").
// - "Kaydet ve sonraki" sayacı artırır, "Atla" parçayı "Etiket bekliyor"da bırakır.
// - "Atlananları etiketle" yalnız atlananlarla yeni tur başlatır.

export interface TaggingSession {
  readonly order: readonly string[];
  readonly index: number;
  readonly tagged: number;
  readonly skipped: readonly string[];
  /** Bu oturumda işi biten (kaydedilen, atlanan, artık bulunmayan) parçalar. */
  readonly handled: readonly string[];
}

export const EMPTY_SESSION: TaggingSession = {
  order: [],
  index: 0,
  tagged: 0,
  skipped: [],
  handled: [],
};

export function mergeIncoming(session: TaggingSession, ids: readonly string[]): TaggingSession {
  const known = new Set([...session.order, ...session.handled]);
  const added = ids.filter((id) => !known.has(id));
  if (added.length === 0) return session;
  return { ...session, order: [...session.order, ...added] };
}

export function currentId(session: TaggingSession): string | null {
  return session.order[session.index] ?? null;
}

function advance(
  session: TaggingSession,
  change: { tagged?: number; skip?: boolean },
): TaggingSession {
  const id = currentId(session);
  if (id === null) return session;
  return {
    ...session,
    index: session.index + 1,
    tagged: session.tagged + (change.tagged ?? 0),
    skipped: change.skip ? [...session.skipped, id] : session.skipped,
    handled: [...session.handled, id],
  };
}

export const afterSave = (session: TaggingSession) => advance(session, { tagged: 1 });
export const afterSkip = (session: TaggingSession) => advance(session, { skip: true });
/** Parça artık yok (başka cihazdan silindi; `404`): sayılmadan geçilir. */
export const afterGone = (session: TaggingSession) => advance(session, {});

export function restartSkipped(session: TaggingSession): TaggingSession {
  const again = new Set(session.skipped);
  return {
    order: [...session.skipped],
    index: 0,
    tagged: session.tagged,
    skipped: [],
    handled: session.handled.filter((id) => !again.has(id)),
  };
}

export function isFinished(session: TaggingSession): boolean {
  return session.index >= session.order.length;
}
