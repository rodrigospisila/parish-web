import type React from 'react';

interface StateAction {
  label: string;
  onClick: () => void;
}

interface LoadingStateProps {
  label?: string;
  compact?: boolean;
}

/** Carregando: anunciado ao leitor de tela, com indicador giratório. */
export function LoadingState({ label = 'Carregando…', compact }: LoadingStateProps) {
  return (
    <div className={`ui-state ui-state--loading${compact ? ' ui-state--compact' : ''}`} role="status" aria-live="polite">
      <span className="ui-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

interface EmptyStateProps {
  /** O que não existe ainda (ex.: 'Nenhum membro cadastrado'). */
  title: string;
  /** O que fazer a seguir, em uma frase. */
  description?: React.ReactNode;
  /** Próxima ação (ex.: { label: '+ Novo membro', onClick: abrirCadastro }). */
  action?: StateAction;
  /** Segunda ação, em contorno, ao lado da principal (ex.: { label: 'Importar planilha', onClick }). */
  secondaryAction?: StateAction;
  compact?: boolean;
  /** Conteúdo extra no lugar do botão (ex.: um <Link>). */
  children?: React.ReactNode;
}

/** Lista vazia com orientação e, quando a pessoa pode agir, o botão da próxima ação. */
export function EmptyState({ title, description, action, secondaryAction, compact, children }: EmptyStateProps) {
  return (
    <div className={`ui-state ui-state--empty${compact ? ' ui-state--compact' : ''}`}>
      <p className="ui-state__title">{title}</p>
      {description && <p className="ui-state__text">{description}</p>}
      {(action || secondaryAction) && (
        <div className="ui-state__actions">
          {action && (
            <button type="button" className="ui-btn ui-btn--primary ui-state__action" onClick={action.onClick}>
              {action.label}
            </button>
          )}
          {secondaryAction && (
            <button type="button" className="ui-btn ui-btn--outline ui-state__action" onClick={secondaryAction.onClick}>
              {secondaryAction.label}
            </button>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

interface ErrorStateProps {
  title?: string;
  /** Mensagem já em português simples (nunca o texto cru do servidor em inglês). */
  message?: React.ReactNode;
  /** Recarregar os dados; sem isso o botão não aparece. */
  onRetry?: () => void;
  retryLabel?: string;
  compact?: boolean;
}

/** Falha ao carregar: diferente de "lista vazia", sempre com "Tentar de novo". */
export function ErrorState({
  title = 'Não foi possível carregar',
  message = 'Confira a sua conexão com a internet e tente de novo.',
  onRetry,
  retryLabel = 'Tentar de novo',
  compact,
}: ErrorStateProps) {
  return (
    <div className={`ui-state ui-state--error${compact ? ' ui-state--compact' : ''}`} role="alert">
      <p className="ui-state__title">{title}</p>
      {message && <p className="ui-state__text">{message}</p>}
      {onRetry && (
        <button type="button" className="ui-btn ui-btn--secondary ui-state__action" onClick={onRetry}>
          {retryLabel}
        </button>
      )}
    </div>
  );
}
