import { toast, ToastOptions } from 'react-toastify';
import Swal, { SweetAlertResult } from 'sweetalert2';
import { confirmAction } from '../components/ui/confirmAction';
import { currentPlanShowcase, planFriendlyCode } from './planErrors';

/** Opções da confirmação de exclusão. */
export interface DeleteConfirmOptions {
  /** Frase extra antes de "Esta ação não pode ser desfeita" (ex.: o que vai junto na exclusão). */
  detail?: string;
  /** Texto que a pessoa precisa digitar para confirmar (ex.: o nome da diocese). */
  typeToConfirm?: string;
}

/** Comparação do texto digitado: sem diferença de maiúsculas nem de espaços repetidos. */
const normalizeTyped = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');

/** Botões dos diálogos com campo no visual da paleta (os mesmos de confirmAction). */
const PALETTE_BUTTONS = {
  buttonsStyling: false,
  customClass: {
    container: 'ui-confirm',
    confirmButton: 'ui-btn ui-btn--primary',
    cancelButton: 'ui-btn ui-btn--secondary',
  },
} as const;

// Configurações padrão do Toast
const defaultToastOptions: ToastOptions = {
  position: 'top-right',
  autoClose: 3000,
  hideProgressBar: false,
  closeOnClick: true,
  pauseOnHover: true,
  draggable: true,
};

/** Tempo na tela pelo tamanho da frase (~60 ms por letra), entre o mínimo do tipo e 12 s. */
const readingTime = (message: string, minimum: number) => Math.min(12_000, Math.max(minimum, String(message ?? '').length * 60));
/** Sucesso e informação: ao menos 4 s */
const SHORT_MINIMUM = 4000;
/** Erro e aviso: ao menos 8 s (dá para ler a frase inteira antes de sumir) */
const LONG_MINIMUM = 8000;

// Serviço de Notificações
export const notify = {
  /**
   * Exibe uma notificação de sucesso
   */
  success: (message: string, options?: ToastOptions) => {
    toast.success(message, { ...defaultToastOptions, autoClose: readingTime(message, SHORT_MINIMUM), ...options });
  },

  /**
   * Exibe uma notificação de erro
   */
  error: (message: string, options?: ToastOptions) => {
    // Recusa por plano é regra do plano, não falha: com a vitrine do recurso no lugar da
    // tela ela já explica tudo; fora disso o aviso sai em âmbar, não em vermelho
    const planCode = planFriendlyCode(message);
    if (planCode === 'PLAN_REQUIRED' && currentPlanShowcase()) return;
    const show = planCode && planCode !== 'PLAN_SCOPE' ? toast.warning : toast.error;
    show(message, { ...defaultToastOptions, autoClose: readingTime(message, LONG_MINIMUM), ...options });
  },

  /**
   * Exibe uma notificação de aviso
   */
  warning: (message: string, options?: ToastOptions) => {
    toast.warning(message, { ...defaultToastOptions, autoClose: readingTime(message, LONG_MINIMUM), ...options });
  },

  /**
   * Exibe uma notificação informativa
   */
  info: (message: string, options?: ToastOptions) => {
    toast.info(message, { ...defaultToastOptions, autoClose: readingTime(message, SHORT_MINIMUM), ...options });
  },
};

// Serviço de Confirmações (SweetAlert2)
export const confirm = {
  /**
   * Exibe um diálogo de confirmação para exclusão
   */
  delete: async (itemName: string = 'este item', options: DeleteConfirmOptions = {}): Promise<boolean> => {
    const text = `Tem certeza de que deseja excluir ${itemName}? ${options.detail ? `${options.detail.trim()} ` : ''}Esta ação não pode ser desfeita.`;
    const expected = options.typeToConfirm?.trim();
    if (!expected) {
      return confirmAction({ title: 'Confirmar exclusão', text, confirmLabel: 'Sim, excluir', danger: true });
    }
    // Exclusão grande (diocese, paróquia): só confirma digitando o nome, para não apagar o item errado
    const result: SweetAlertResult = await Swal.fire({
      title: 'Confirmar exclusão',
      text,
      icon: 'warning',
      input: 'text',
      inputLabel: `Para confirmar, digite: ${expected}`,
      inputAttributes: { autocomplete: 'off', 'aria-label': `Digite ${expected} para confirmar` },
      showCancelButton: true,
      confirmButtonText: 'Sim, excluir',
      cancelButtonText: 'Cancelar',
      reverseButtons: true,
      buttonsStyling: false,
      customClass: {
        container: 'ui-confirm',
        confirmButton: 'ui-btn ui-btn--danger',
        cancelButton: 'ui-btn ui-btn--secondary',
      },
      inputValidator: (value) =>
        normalizeTyped(value ?? '') === normalizeTyped(expected) ? null : 'O texto digitado não confere. Confira e digite de novo.',
    });
    return result.isConfirmed;
  },

  /**
   * Exibe um diálogo de confirmação para desativação
   */
  deactivate: (itemName: string = 'este item'): Promise<boolean> =>
    confirmAction({
      title: 'Confirmar desativação',
      text: `Tem certeza de que deseja desativar ${itemName}?`,
      confirmLabel: 'Sim, desativar',
      danger: true,
    }),

  /**
   * Exibe um diálogo de confirmação para ativação
   */
  activate: (itemName: string = 'este item'): Promise<boolean> =>
    confirmAction({ title: 'Confirmar ativação', text: `Tem certeza de que deseja ativar ${itemName}?`, confirmLabel: 'Sim, ativar' }),

  /**
   * Exibe um diálogo de confirmação genérico. `danger`: ação que desfaz trabalho
   * (cancelar um processo, descartar) — botão vermelho e foco inicial em "Voltar"/"Cancelar".
   */
  action: (
    title: string,
    text: string,
    confirmText: string = 'Confirmar',
    cancelText: string = 'Cancelar',
    options: { danger?: boolean } = {}
  ): Promise<boolean> =>
    confirmAction({ title, text, confirmLabel: confirmText, cancelLabel: cancelText, danger: options.danger }),

  /**
   * Exibe um diálogo de confirmação com input
   */
  withInput: async (
    title: string,
    inputLabel: string,
    inputPlaceholder: string = ''
  ): Promise<string | null> => {
    const result = await Swal.fire({
      title,
      input: 'text',
      inputLabel,
      inputPlaceholder,
      showCancelButton: true,
      confirmButtonText: 'Confirmar',
      cancelButtonText: 'Cancelar',
      reverseButtons: true,
      ...PALETTE_BUTTONS,
      inputValidator: (value) => {
        if (!value) {
          return 'Este campo é obrigatório';
        }
        return null;
      },
    });
    return result.isConfirmed ? result.value : null;
  },

  /**
   * Exibe um diálogo de confirmação com input de texto longo (textarea).
   * `optional`: pode confirmar em branco (devolve ''); `initialValue`: texto já preenchido.
   * Cancelar devolve null. Substitui o window.prompt (ex.: "motivo da recusa, opcional").
   */
  withTextarea: async (
    title: string,
    inputLabel: string,
    inputPlaceholder: string = '',
    confirmButtonText: string = 'Enviar',
    options: { optional?: boolean; initialValue?: string } = {}
  ): Promise<string | null> => {
    const result = await Swal.fire({
      title,
      input: 'textarea',
      inputLabel,
      inputPlaceholder,
      inputValue: options.initialValue ?? '',
      inputAttributes: { maxlength: '500' },
      showCancelButton: true,
      confirmButtonText,
      cancelButtonText: 'Cancelar',
      reverseButtons: true,
      ...PALETTE_BUTTONS,
      inputValidator: (value) => {
        if (!options.optional && (!value || !value.trim())) {
          return 'Este campo é obrigatório';
        }
        return null;
      },
    });
    return result.isConfirmed ? (result.value ?? '') : null;
  },
};

// Exportar também o Swal para casos especiais
export { Swal };
