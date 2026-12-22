import { useCallback, useRef, useState } from 'react';

/**
 * Trava de envio: enquanto uma gravação está em andamento, novas chamadas de
 * `run` são ignoradas (clique duplo, Enter + clique). `busy` serve para
 * desabilitar o botão e trocar o rótulo por "Salvando…".
 *
 * A trava usa ref (vale já no segundo clique, antes de o React redesenhar).
 * Erros lançados por `fn` continuam subindo para quem chamou.
 */
export function useSubmitLock() {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (locked.current) return undefined;
    locked.current = true;
    setBusy(true);
    try {
      return await fn();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }, []);

  return { busy, run };
}
