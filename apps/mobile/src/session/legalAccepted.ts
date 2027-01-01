// Bekleyen sözleşme kabul edildi (S-05): `403 LEGAL_ACCEPTANCE_REQUIRED`'a takılan kuyruklar sürer.
import { matchQuery } from '@tanstack/react-query';
import { pendingDocumentsOf } from '../api/me.ts';
import { appQueryClient } from '../query/queryClient.ts';
import { ME_QUERY_KEY } from './userData.ts';

export function subscribeLegalAccepted(listener: () => void): () => void {
  const isPending = (me: unknown) => pendingDocumentsOf(me).length > 0;
  let pending = isPending(appQueryClient.getQueryData(ME_QUERY_KEY));
  return appQueryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return;
    if (!matchQuery({ queryKey: ME_QUERY_KEY, exact: true }, event.query)) return;
    const me: unknown = event.query.state.data;
    if (me === undefined) return;
    const accepted = pending && !isPending(me);
    pending = isPending(me);
    if (accepted) listener();
  });
}
