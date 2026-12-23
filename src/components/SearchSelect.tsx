import React, { useEffect, useId, useRef, useState } from 'react';
import '../pages/modules/ModulePages.css';

/**
 * Combobox com busca para escolher entidades (diocese, paróquia, comunidade...).
 * Cada opção mostra o nome em destaque e uma linha de contexto (sublabel) —
 * ex.: paróquia com a diocese e a cidade. Busca ignora acentos.
 */

export interface SearchSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  /** Ícone/avatar exibido à esquerda (ex.: foto do santo padroeiro) */
  icon?: React.ReactNode;
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

interface SearchSelectProps {
  options: SearchSelectOption[];
  value: string;
  onChange: (value: string) => void;
  /** Texto exibido sem seleção; com `allOption`, vira também a opção "todos" */
  placeholder: string;
  /** Inclui a opção de limpar a seleção (para filtros) */
  allOption?: boolean;
  searchPlaceholder?: string;
  /**
   * Busca no servidor: recebe o texto digitado e as `options` já vêm
   * filtradas (sem filtro local). Ex.: comunidades paginadas do Início.
   */
  onSearchChange?: (text: string) => void;
  /** Linha de rodapé da lista (ex.: "20 de 1.234 — refine a busca") */
  footer?: string;
  /** id do botão, para o `<label htmlFor>` vizinho */
  id?: string;
  /** Nome para leitor de tela quando não há `<label>` (ex.: "Filtrar por comunidade") */
  ariaLabel?: string;
}

const SearchSelect: React.FC<SearchSelectProps> = ({
  options,
  value,
  onChange,
  placeholder,
  allOption,
  searchPlaceholder,
  onSearchChange,
  footer,
  id,
  ariaLabel,
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const valueId = useId();

  useEffect(() => {
    const onDocClick = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const selected = options.find((option) => option.value === value);
  const filtered = options.filter(
    (option) =>
      !!onSearchChange ||
      !search.trim() ||
      normalize(`${option.label} ${option.sublabel ?? ''}`).includes(normalize(search)),
  );
  const currentLabel = selected ? selected.label : placeholder;

  const pick = (nextValue: string) => {
    onChange(nextValue);
    setOpen(false);
    setSearch('');
    onSearchChange?.('');
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !open) return;
    // Esc fecha só a lista (não o modal em volta) e devolve o foco ao botão
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    buttonRef.current?.focus();
  };

  const handleBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    // Saiu com Tab para fora do componente: fecha. Sem destino (clique fora) o
    // mousedown do documento já cuida, e no Safari o clique numa opção não dá foco.
    const next = event.relatedTarget as Node | null;
    if (next && !event.currentTarget.contains(next)) setOpen(false);
  };

  return (
    <div className="search-select" ref={rootRef} onKeyDown={handleKeyDown} onBlur={handleBlur}>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        className="search-select-toggle"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel ? `${ariaLabel}: ${currentLabel}` : undefined}
        // Com <label htmlFor> o nome vira o rótulo; a opção escolhida segue como descrição
        aria-describedby={id && !ariaLabel ? valueId : undefined}
        onClick={() => setOpen(!open)}
      >
        <span id={valueId} className={`search-select-value ${selected ? '' : 'search-select-placeholder'}`}>
          {selected?.icon}
          {currentLabel}
        </span>
        <span className="search-select-caret" aria-hidden="true">▾</span>
      </button>

      {open && (
        <div className="search-select-menu">
          <input
            autoFocus
            type="text"
            className="saint-picker-search"
            placeholder={searchPlaceholder ?? 'Buscar...'}
            aria-label={searchPlaceholder ? searchPlaceholder.replace(/(\.\.\.|…)$/, '') : 'Buscar opção'}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              onSearchChange?.(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              // Enter não envia o formulário em volta; com busca local, escolhe a
              // primeira opção da lista (na busca no servidor a lista pode estar atrasada)
              event.preventDefault();
              if (!onSearchChange && search.trim() && filtered.length > 0) {
                pick(filtered[0].value);
                buttonRef.current?.focus();
              }
            }}
          />
          <div className="saint-picker-list">
            {allOption && (
              <button
                type="button"
                className={`saint-picker-item ${!value ? 'selected' : ''}`}
                aria-pressed={!value}
                onClick={() => pick('')}
              >
                <span className="picker-info">
                  <span className="picker-name">{placeholder}</span>
                </span>
                {!value && <span className="picker-check" aria-hidden="true">✓</span>}
              </button>
            )}
            {filtered.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`saint-picker-item ${value === option.value ? 'selected' : ''}`}
                aria-pressed={value === option.value}
                onClick={() => pick(option.value)}
              >
                {option.icon}
                <span className="picker-info">
                  <span className="picker-name">{option.label}</span>
                  {option.sublabel && (
                    <span className="picker-meta" style={{ display: 'block' }}>{option.sublabel}</span>
                  )}
                </span>
                {value === option.value && <span className="picker-check" aria-hidden="true">✓</span>}
              </button>
            ))}
            {filtered.length === 0 && (
              <div className="saint-picker-empty">Nada encontrado para "{search}".</div>
            )}
            {footer && filtered.length > 0 && <div className="saint-picker-empty">{footer}</div>}
          </div>
        </div>
      )}
    </div>
  );
};

export default SearchSelect;
