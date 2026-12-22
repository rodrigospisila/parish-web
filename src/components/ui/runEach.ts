export interface RunEachResult<T> {
  /** Itens que deram certo, na ordem. */
  done: T[];
  /** Itens que falharam, com o erro de cada um. */
  failed: { item: T; error: unknown }[];
  /** Com stopOnError: o item que falhou e os seguintes (para tentar de novo só eles). */
  pending: T[];
}

/**
 * Executa uma ação por item, em série, sem perder a conta: a falha de um item
 * não esconde os que já foram gravados (exclusão em lote, série de eventos).
 *
 * - Sem `stopOnError` (exclusão em lote): tenta todos e devolve quem falhou.
 * - Com `stopOnError` (criação em série): para no primeiro erro e devolve em
 *   `pending` o que falta (a partir do que falhou), para tentar de novo só o resto.
 */
export async function runEach<T>(
  items: readonly T[],
  action: (item: T, index: number) => Promise<unknown>,
  options: { stopOnError?: boolean } = {},
): Promise<RunEachResult<T>> {
  const result: RunEachResult<T> = { done: [], failed: [], pending: [] };
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    try {
      await action(item, index);
      result.done.push(item);
    } catch (error) {
      result.failed.push({ item, error });
      if (options.stopOnError) {
        result.pending = items.slice(index);
        break;
      }
    }
  }
  return result;
}
