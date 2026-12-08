// Encart de l'accueil (#364) : ligne sous les boutons de partage.
export function playerFoot(invitedCount: number): string {
  if (invitedCount === 0) return 'Badge Ambassadeur dès votre premier ami inscrit.';
  return invitedCount === 1 ? '1 ami invité inscrit' : `${invitedCount} amis invités inscrits`;
}
export const VISITOR_FOOT = 'Avec un compte, vous auriez votre propre lien et le badge Ambassadeur.';
