import { useCallback, useEffect, useRef } from 'react';

/**
 * Guarda contra resposta fora de ordem: só a ÚLTIMA requisição iniciada pode
 * gravar na tela (trocar rápido de turma, mês ou filtro não mostra dados do
 * contexto anterior). Também descarta respostas que chegam depois de a tela
 * fechar.
 *
 *   const latestTurma = useLatestRequest();
 *   const isLatest = latestTurma();          // no início da carga
 *   const res = await api.get(...);
 *   if (!isLatest()) return;                // chegou atrasada: ignora
 *   setReport(res.data);
 *
 * Um por "fluxo" de carga (turma, ocorrências do mês, filtros do financeiro).
 */
export function useLatestRequest() {
  const seq = useRef(0);

  useEffect(
    () => () => {
      seq.current += 1;
    },
    [],
  );

  return useCallback(() => {
    seq.current += 1;
    const mine = seq.current;
    return () => mine === seq.current;
  }, []);
}
