import { useEffect, useState } from 'react';

export const secondsUntil = (deadline: number | null) =>
  (deadline ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : null);

// Secondes restantes avant l'échéance, rafraîchies deux fois par seconde.
export function useSecondsLeft(deadline: number | null): number | null {
  const [left, setLeft] = useState(() => secondsUntil(deadline));
  useEffect(() => {
    setLeft(secondsUntil(deadline));
    if (!deadline) return;
    const id = setInterval(() => setLeft(secondsUntil(deadline)), 500);
    return () => clearInterval(id);
  }, [deadline]);
  return left;
}
