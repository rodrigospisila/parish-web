import React, { useEffect, useMemo, useState } from 'react';
import SearchSelect from '../../../components/SearchSelect';
import api from '../../../services/api';
import { isPagedResponse, useDebouncedValue } from '../../../utils/useDebouncedValue';
import { friendlyError } from './financeShared';

export interface ParishPickerOption {
  id: string;
  name: string;
  city?: string | null;
  state?: string | null;
  diocese?: { name?: string | null } | null;
}

const PAGE_SIZE = 20;

/**
 * Escolha da paróquia (administração diocesana e plataforma, que não têm paróquia própria).
 * Busca no servidor, 20 por vez — a plataforma enxerga as paróquias do país inteiro.
 * `selected` guarda a escolhida para o nome continuar aparecendo ao trocar de aba.
 */
const ParishPicker: React.FC<{
  value: string;
  selected: ParishPickerOption | null;
  onChange: (parish: ParishPickerOption | null) => void;
  id?: string;
  ariaLabel?: string;
}> = ({ value, selected, onChange, id, ariaLabel }) => {
  const [search, setSearch] = useState('');
  const query = useDebouncedValue(search.trim(), 350);
  const [options, setOptions] = useState<ParishPickerOption[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setError(null);
    api
      .get('/parishes', { params: { page: 1, pageSize: PAGE_SIZE, search: query || undefined } })
      .then(({ data }) => {
        if (!active) return;
        if (isPagedResponse<ParishPickerOption>(data)) {
          setOptions(data.items);
          setTotal(typeof data.total === 'number' ? data.total : null);
        } else {
          setOptions(Array.isArray(data) ? data.slice(0, PAGE_SIZE) : []);
          setTotal(Array.isArray(data) ? data.length : null);
        }
      })
      .catch((err) => {
        if (!active) return;
        setOptions([]);
        setTotal(null);
        setError(friendlyError(err, 'Não foi possível carregar as paróquias.'));
      });
    return () => {
      active = false;
    };
  }, [query, attempt]);

  const selectOptions = useMemo(() => {
    const list = [...options];
    if (selected && !list.some((parish) => parish.id === selected.id)) list.unshift(selected);
    return list.map((parish) => ({
      value: parish.id,
      label: parish.name,
      sublabel:
        [parish.city && parish.state ? `${parish.city}/${parish.state}` : parish.city, parish.diocese?.name]
          .filter(Boolean)
          .join(' · ') || undefined,
    }));
  }, [options, selected]);

  const footer =
    total !== null && total > options.length
      ? `${options.length} de ${total.toLocaleString('pt-BR')} — digite para refinar`
      : undefined;

  return (
    <>
      <SearchSelect
        id={id}
        ariaLabel={ariaLabel}
        options={selectOptions}
        value={value}
        onChange={(nextId) => onChange(options.find((p) => p.id === nextId) ?? (selected?.id === nextId ? selected : null))}
        placeholder="Escolha a paróquia"
        searchPlaceholder="Buscar paróquia ou cidade..."
        onSearchChange={setSearch}
        footer={footer}
      />
      {error && (
        <small className="ui-field-error" role="alert">
          {error}{' '}
          <button type="button" className="ui-link-button" onClick={() => setAttempt((n) => n + 1)}>
            Tentar de novo
          </button>
        </small>
      )}
    </>
  );
};

export default ParishPicker;
