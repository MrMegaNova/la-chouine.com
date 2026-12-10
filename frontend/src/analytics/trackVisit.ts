import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { visitsApi } from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import { nextPage, PageTimer, sendDuration, trackingRefused } from './journey';

export { trackingRefused };

const SOURCE_PARAMS = ['src', 'utm_source'];

/**
 * Campagne d'arrivée (#290) : `?src=affiche` (ou `utm_source`). Seules les
 * valeurs simples sont gardées ; le serveur les vérifie aussi.
 */
export function campaignSource(search: string): string | undefined {
  const params = new URLSearchParams(search);
  for (const name of SOURCE_PARAMS) {
    const value = params.get(name)?.trim().toLowerCase();
    if (value && /^[a-z0-9_-]{1,40}$/.test(value)) return value;
  }
  return undefined;
}

/**
 * Adresse sans les paramètres de campagne, pour qu'un lien recopié ou partagé
 * ne compte pas une seconde fois pour la même campagne. `null` si rien à retirer.
 */
export function withoutCampaign(href: string): string | null {
  const url = new URL(href);
  if (!SOURCE_PARAMS.some(name => url.searchParams.has(name))) return null;
  for (const name of SOURCE_PARAMS) url.searchParams.delete(name);
  return url.pathname + url.search + url.hash;
}

/**
 * Envoie une page vue à chaque changement de page (#311), avec l'identifiant
 * de la visite et le rang de la page, puis le temps passé dessus en la
 * quittant (#368).
 */
export function useVisitTracking() {
  const { pathname, search } = useLocation();
  const first = useRef(true);
  const timer = useRef<PageTimer | null>(null);

  useEffect(() => {
    if (trackingRefused()) return;
    const isFirst = first.current;
    first.current = false;
    // Site d'origine et campagne : seulement pour la première page de la visite.
    const referrer = isFirst ? document.referrer || undefined : undefined;
    const source = isFirst ? campaignSource(search) : undefined;
    const visit = nextPage();
    visitsApi.track({ path: pathname, referrer, source, visitId: visit.id, seq: visit.seq }, useAuthStore.getState().token);
    const page = new PageTimer(visit, document.visibilityState === 'visible', sendDuration);
    timer.current = page;
    return () => { page.stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- une page vue par chemin, pas par requête
  }, [pathname]);

  // Onglet masqué ou quitté : le temps passé est envoyé tout de suite, car la
  // page peut ne jamais revenir (fermeture, appli mobile tuée).
  useEffect(() => {
    if (trackingRefused()) return;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') timer.current?.hide();
      else timer.current?.show();
    };
    const onPageHide = () => timer.current?.hide();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, []);

  // Retire `?src=` de l'adresse, même si la mesure est refusée.
  useEffect(() => {
    const clean = withoutCampaign(window.location.href);
    if (clean) window.history.replaceState(window.history.state, '', clean);
  }, []);
}
