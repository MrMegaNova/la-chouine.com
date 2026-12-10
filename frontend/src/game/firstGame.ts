import type { MeResponse } from '@/api/client';
import { pendingGuestMatches } from './guestMatches';

// Toute première partie (#373) : lancée depuis le bouton de l'accueil, elle se
// joue au niveau Débutant. Le navigateur retient qu'une partie a déjà été
// lancée ; un compte qui a des parties enregistrées a, lui aussi, déjà joué.

const KEY = 'chouine-played';

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): Store | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // stockage bloqué (navigation privée stricte)
  }
}

/**
 * Le visiteur a-t-il déjà joué ? `loggedIn` sans `user` (profil en cours de
 * chargement) : on suppose que oui, pour ne pas imposer le niveau Débutant à
 * un habitué.
 */
export function hasPlayedBefore(
  { user, loggedIn }: { user: MeResponse | null; loggedIn: boolean },
  store: Store | null = storage(),
): boolean {
  if (loggedIn && !user) return true;
  if (user && (user.stats?.plays ?? 0) + (user.stats?.local?.plays ?? 0) > 0) return true;
  try {
    if (store?.getItem(KEY)) return true;
  } catch { /* stockage illisible : comme une première visite */ }
  return pendingGuestMatches(Date.now(), store as Storage | null).length > 0;
}

/** Une partie vient d'être lancée sur ce navigateur. */
export function markPlayed(store: Store | null = storage()) {
  try { store?.setItem(KEY, '1'); } catch { /* stockage bloqué */ }
}
