interface ModalCloseButtonProps {
  onClick: () => void;
  /** Nome lido pelo leitor de tela. */
  label?: string;
  className?: string;
}

/** Botão × do modal (44 px, fixo no canto enquanto o conteúdo rola). */
export function ModalCloseButton({ onClick, label = 'Fechar', className }: ModalCloseButtonProps) {
  return (
    <button
      type="button"
      className={className ? `ui-modal-close ${className}` : 'ui-modal-close'}
      aria-label={label}
      onClick={onClick}
    >
      <span aria-hidden="true">×</span>
    </button>
  );
}
