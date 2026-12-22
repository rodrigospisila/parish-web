import { lazy, type ComponentType } from 'react';

const RELOAD_MARK = 'parish:lazy-reload';

function readMark(): boolean {
  try {
    return sessionStorage.getItem(RELOAD_MARK) === '1';
  } catch {
    return false;
  }
}

function writeMark(on: boolean) {
  try {
    if (on) sessionStorage.setItem(RELOAD_MARK, '1');
    else sessionStorage.removeItem(RELOAD_MARK);
  } catch {
    // navegador sem sessionStorage (modo privado antigo): segue sem a marca
  }
}

/**
 * React.lazy para telas, à prova de deploy: depois de uma publicação nova os
 * pedaços antigos somem do servidor e a aba aberta falharia ao abrir outra
 * tela. Na falha, recarrega a página UMA vez (marca em sessionStorage); se a
 * recarga também falhar, o erro sobe para o ErrorBoundary.
 *
 * Tela com export nomeado: lazyPage(() => import('./X').then((m) => ({ default: m.X })))
 */
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      const mod = await load();
      writeMark(false);
      return mod;
    } catch (error) {
      if (!readMark()) {
        writeMark(true);
        window.location.reload();
        // A página vai recarregar: não resolve, para não piscar o erro antes
        return new Promise<{ default: T }>(() => undefined);
      }
      throw error;
    }
  });
}
