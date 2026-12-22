import type React from 'react';

interface SubmitButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Gravação em andamento (o `busy` de useSubmitLock). */
  busy: boolean;
  /** Rótulo enquanto grava. */
  busyLabel?: string;
}

/**
 * Botão de envio que se desabilita e mostra "Salvando…" durante a gravação.
 * Mantém a classe da tela (ex.: className="btn-submit").
 */
export function SubmitButton({
  busy,
  busyLabel = 'Salvando…',
  disabled,
  type = 'submit',
  children,
  ...rest
}: SubmitButtonProps) {
  return (
    <button {...rest} type={type} disabled={busy || disabled} aria-busy={busy || undefined}>
      {busy ? busyLabel : children}
    </button>
  );
}
