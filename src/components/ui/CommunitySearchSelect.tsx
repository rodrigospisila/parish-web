import React, { useEffect, useMemo, useState } from 'react';
import SearchSelect, { type SearchSelectOption } from '../SearchSelect';
import api from '../../services/api';
import { isPagedResponse, useDebouncedValue } from '../../utils/useDebouncedValue';

/** Comunidade como vem de GET /communities (lista paginada). */
export interface CommunityOption {
  id: string;
  name: string;
  city?: string | null;
  parish?: { id: string; name: string } | null;
}

type SearchSelectProps = React.ComponentProps<typeof SearchSelect>;

export type CommunitySearchSelectProps = Omit<SearchSelectProps, 'options' | 'onChange' | 'onSearchChange' | 'footer'> & {
  /** Recebe o id ('' = nenhuma/todas) e a comunidade escolhida, com nome e paróquia. */
  onChange: (id: string, community: CommunityOption | null) => void;
  /** Só as comunidades desta paróquia (dentro do escopo de quem está logado). */
  parishId?: string;
  /** Nome da comunidade já escolhida (edição), enquanto ela não aparece na busca. */
  selectedLabel?: string;
  /** Quantas opções por busca (padrão 30; o servidor aceita até 100). */
  pageSize?: number;
};

function semAcento(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function toOption(community: CommunityOption): SearchSelectOption {
  const sublabel = [community.parish?.name, community.city].filter(Boolean).join(' · ');
  return { value: community.id, label: community.name, sublabel: sublabel || undefined };
}

/**
 * Seletor de comunidade com busca no servidor (WROB-06): pede 30 por vez
 * (`GET /communities?page=1&pageSize=30&search=`) em vez de baixar a lista
 * inteira — para a plataforma são 53 mil comunidades. O escopo é o do
 * servidor (quem só gere uma paróquia só vê as dela). Mesmas props do
 * SearchSelect, menos `options`/`onSearchChange`/`footer`.
 */
export function CommunitySearchSelect({
  value,
  onChange,
  parishId,
  selectedLabel,
  pageSize = 30,
  ...rest
}: CommunitySearchSelectProps) {
  const [text, setText] = useState('');
  const search = useDebouncedValue(text.trim(), 350);
  const [items, setItems] = useState<CommunityOption[]>([]);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // Guarda a escolhida: ela pode sair da lista quando a busca muda
  const [picked, setPicked] = useState<CommunityOption | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .get('/communities', { params: { page: 1, pageSize, search: search || undefined, parishId: parishId || undefined } })
      .then(({ data }) => {
        if (!alive) return;
        setFailed(false);
        if (isPagedResponse<CommunityOption>(data)) {
          setItems(data.items);
          setTotal(data.total);
          return;
        }
        // Servidor antigo (ignora `page`): lista inteira, filtrada aqui
        const all: CommunityOption[] = Array.isArray(data) ? data : [];
        const term = semAcento(search);
        const hits = term ? all.filter((c) => semAcento(`${c.name} ${c.city ?? ''}`).includes(term)) : all;
        setItems(hits.slice(0, pageSize));
        setTotal(hits.length);
      })
      .catch(() => {
        if (!alive) return;
        setItems([]);
        setTotal(0);
        setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [search, parishId, pageSize, reloadKey]);

  const options = useMemo(() => {
    const list = items.map(toOption);
    if (value && !list.some((option) => option.value === value)) {
      if (picked?.id === value) return [toOption(picked), ...list];
      if (selectedLabel) return [{ value, label: selectedLabel }, ...list];
    }
    return list;
  }, [items, value, picked, selectedLabel]);

  const handleChange = (id: string) => {
    const community = id ? items.find((c) => c.id === id) ?? (picked?.id === id ? picked : null) : null;
    setPicked(community);
    onChange(id, community);
  };

  return (
    <>
      <SearchSelect
        {...rest}
        options={options}
        value={value}
        onChange={handleChange}
        onSearchChange={setText}
        footer={total > items.length ? `${items.length} de ${total.toLocaleString('pt-BR')} — digite para refinar` : undefined}
      />
      {failed && (
        <span className="ui-field-error" role="alert">
          Não foi possível carregar as comunidades.{' '}
          <button type="button" className="ui-link-button" onClick={() => setReloadKey((key) => key + 1)}>
            Tentar de novo
          </button>
        </span>
      )}
    </>
  );
}
