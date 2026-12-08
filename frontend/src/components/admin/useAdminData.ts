import { useEffect, useState } from 'react';

// Chargement d'un onglet du tableau de bord (#363). L'onglet est remonté à chaque
// changement de période ou « Actualiser » : un seul chargement, au montage.
type Response<T> = { ok: boolean; status: number; data: T & { error?: string } };

export function useAdminData<T>(load: () => Promise<Response<T>>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    load().then(({ ok, status, data: body }) => {
      if (!active) return;
      if (ok) { setData(body); setError(null); }
      else setError(status === 403 ? 'Cette page est réservée aux administrateurs.' : body.error ?? 'Chargement impossible.');
    }).catch(() => { if (active) setError('Chargement impossible.'); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `load` change à chaque rendu ; `deps` dit quand recharger
  }, deps);
  return { data, error };
}
