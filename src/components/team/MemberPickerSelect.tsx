import React, { useEffect, useMemo, useState } from 'react';
import SearchSelect, { type SearchSelectOption } from '../SearchSelect';
import api from '../../services/api';
import { isPagedResponse, useDebouncedValue } from '../../utils/useDebouncedValue';
import { formatBirthDate } from '../../utils/dateFormat';

interface Props {
  /** Lista paginada no servidor: as opções vêm da busca (GET /members?page&search) */
  serverSearch: boolean;
  /** Opções locais (lista inteira, servidor antigo) */
  localOptions: SearchSelectOption[];
  value: string;
  onChange: (value: string) => void;
  /** Rótulo da seleção atual (ex.: nome do cônjuge já vinculado) */
  selectedLabel?: string;
  excludeId?: string;
  communityId?: string;
  placeholder: string;
  /** id do botão, para o `<label htmlFor>` vizinho */
  id?: string;
  /** Nome acessível do botão quando não há `<label htmlFor>` vizinho */
  ariaLabel?: string;
  /** Mostra nascimento e responsável abaixo do nome (distinguir homônimos) */
  showBirthAndGuardian?: boolean;
}

/**
 * Seletor de membro (cônjuge, responsável). Com a lista de membros paginada no
 * servidor, a página atual não tem todo mundo: a busca vai ao servidor.
 */
const MemberPickerSelect: React.FC<Props> = ({
  serverSearch,
  localOptions,
  value,
  onChange,
  selectedLabel,
  excludeId,
  communityId,
  placeholder,
  id,
  ariaLabel,
  showBirthAndGuardian = false,
}) => {
  const [text, setText] = useState('');
  const debounced = useDebouncedValue(text.trim(), 350);
  const [remote, setRemote] = useState<SearchSelectOption[]>([]);
  const [total, setTotal] = useState(0);
  // Última escolha: a busca volta aos 20 primeiros depois de escolher e a
  // pessoa escolhida pode não estar entre eles
  const [picked, setPicked] = useState<SearchSelectOption | null>(null);

  useEffect(() => {
    if (!serverSearch) return;
    const describe = (m: any): string | undefined => {
      if (!showBirthAndGuardian) return m.community?.name;
      const parts = [
        m.birthDate ? `Nasc. ${formatBirthDate(m.birthDate)}` : '',
        m.responsible?.fullName ? `Resp.: ${m.responsible.fullName}` : '',
        m.community?.name ?? '',
      ].filter(Boolean);
      return parts.length ? parts.join(' · ') : undefined;
    };
    let cancelled = false;
    // fields=basic: só id, nome, comunidade e situação (sem CPF, endereço e contatos)
    api
      .get('/members', {
        params: { page: 1, pageSize: 20, search: debounced || undefined, communityId: communityId || undefined, fields: 'basic' },
      })
      .then(({ data }) => {
        if (cancelled) return;
        const rows: any[] = isPagedResponse<any>(data) ? data.items : Array.isArray(data) ? data : [];
        setTotal(isPagedResponse<any>(data) ? data.total : rows.length);
        setRemote(
          rows
            .filter((m) => m.id !== excludeId)
            .map((m) => ({ value: m.id, label: m.fullName, sublabel: describe(m) })),
        );
      })
      .catch(() => {
        if (!cancelled) setRemote([]);
      });
    return () => {
      cancelled = true;
    };
  }, [serverSearch, debounced, communityId, excludeId, showBirthAndGuardian]);

  const options = useMemo(() => {
    const base = serverSearch ? remote : localOptions;
    if (value && !base.some((option) => option.value === value)) {
      if (picked?.value === value) return [picked, ...base];
      if (selectedLabel) return [{ value, label: selectedLabel }, ...base];
    }
    return base;
  }, [serverSearch, remote, localOptions, value, selectedLabel, picked]);

  const handleChange = (nextValue: string) => {
    setPicked(options.find((option) => option.value === nextValue) ?? null);
    onChange(nextValue);
  };

  return (
    <SearchSelect
      options={options}
      id={id}
      ariaLabel={ariaLabel}
      value={value}
      onChange={handleChange}
      placeholder={placeholder}
      allOption
      searchPlaceholder="Buscar membro pelo nome..."
      onSearchChange={serverSearch ? setText : undefined}
      footer={serverSearch && total > remote.length ? `${remote.length} de ${total} — refine a busca` : undefined}
    />
  );
};

export default MemberPickerSelect;
