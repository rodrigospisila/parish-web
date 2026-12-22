import Swal from 'sweetalert2';

export interface ConfirmActionOptions {
  title: string;
  text?: string;
  /** Rótulo do botão que confirma (ex.: 'Excluir', 'Descartar'). */
  confirmLabel?: string;
  cancelLabel?: string;
  /** Ação destrutiva: botão vermelho e foco inicial no "Cancelar". */
  danger?: boolean;
}

/**
 * Pergunta de confirmação única do painel, no visual da paleta Parish.
 * Resolve `true` só quando a pessoa confirma (Esc, clique fora e Cancelar = false).
 */
export async function confirmAction({
  title,
  text,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  danger = false,
}: ConfirmActionOptions): Promise<boolean> {
  const result = await Swal.fire({
    title,
    text,
    icon: danger ? 'warning' : 'question',
    showCancelButton: true,
    confirmButtonText: confirmLabel,
    cancelButtonText: cancelLabel,
    reverseButtons: true,
    focusCancel: danger,
    buttonsStyling: false,
    customClass: {
      container: 'ui-confirm',
      confirmButton: `ui-btn ${danger ? 'ui-btn--danger' : 'ui-btn--primary'}`,
      cancelButton: 'ui-btn ui-btn--secondary',
    },
  });
  return result.isConfirmed;
}
