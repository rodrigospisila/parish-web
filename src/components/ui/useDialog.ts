import { useCallback, useEffect, useId, useRef } from 'react';
import type React from 'react';
import { confirmAction } from './confirmAction';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
// O gatilho do SearchSelect (botão com aria-haspopup="listbox") conta como campo
const FIELDS =
  'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button[aria-haspopup="listbox"]:not([disabled])';

const visible = (el: HTMLElement) => el.offsetParent !== null || el.getClientRects().length > 0;

export interface UseDialogOptions {
  /** O modal está aberto (o mesmo estado que controla a renderização). */
  open: boolean;
  /** Fecha de fato (a tela decide se limpa o formulário aqui). */
  onClose: () => void;
  /**
   * Formulário com alterações não salvas. Com `true`, clicar fora não fecha e
   * Esc pergunta antes de descartar.
   */
  isDirty?: boolean;
  /** Clicar no fundo escuro fecha o modal (padrão: sim, se não houver alterações). */
  closeOnOverlay?: boolean;
  /** Pergunta mostrada antes de descartar alterações. */
  discardTitle?: string;
}

/**
 * Comportamento acessível para a marcação atual `.modal-overlay > .modal-content`
 * (ou `.module-modal-overlay > .module-modal`): papel de diálogo, título
 * anunciado, foco movido para dentro e devolvido ao sair, Tab preso no modal,
 * Esc fecha e o fundo só fecha com clique que começou nele.
 */
export function useDialog({
  open,
  onClose,
  isDirty = false,
  closeOnOverlay = true,
  discardTitle = 'Descartar as alterações?',
}: UseDialogOptions) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dirtyRef = useRef(isDirty);
  dirtyRef.current = isDirty;
  const asking = useRef(false);

  const requestClose = useCallback(async () => {
    if (asking.current) return;
    if (dirtyRef.current) {
      asking.current = true;
      try {
        const ok = await confirmAction({
          title: discardTitle,
          text: 'O que foi preenchido neste formulário será perdido.',
          confirmLabel: 'Descartar',
          cancelLabel: 'Continuar editando',
          danger: true,
        });
        if (!ok) return;
      } finally {
        asking.current = false;
      }
    }
    onCloseRef.current();
  }, [discardTitle]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    if (node && !node.contains(document.activeElement)) {
      const target =
        node.querySelector<HTMLElement>('[data-autofocus]') ??
        Array.from(node.querySelectorAll<HTMLElement>(FIELDS)).find(visible) ??
        node;
      target.focus();
    }
    return () => {
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      // Modal dentro de modal: só o de cima fecha
      e.stopPropagation();
      void requestClose();
      return;
    }
    if (e.key !== 'Tab' || e.defaultPrevented || !ref.current) return;
    const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(visible);
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === ref.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const overlayProps = {
    // mousedown (e não click): arrastar a seleção de um campo e soltar fora não fecha
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget) return;
      if (!closeOnOverlay || dirtyRef.current) return;
      onCloseRef.current();
    },
  };

  const dialogProps = {
    ref,
    role: 'dialog' as const,
    'aria-modal': true,
    'aria-labelledby': titleId,
    tabIndex: -1,
    onKeyDown,
    'data-ui-dialog': '',
  };

  const titleProps = { id: titleId };

  return { overlayProps, dialogProps, titleProps, requestClose };
}
