import React, { useState, useEffect, useCallback, useRef } from 'react';
import TitleIcon from '../components/TitleIcon';
import axios from 'axios';
import { useAuth } from '../contexts/AuthContext';
import api, { getErrorMessage } from '../services/api';
import { notify, confirm } from '../services/notification.service';
import { csvInstantDate, downloadCsv } from '../utils/csvExport';
import { isPagedResponse, useDebouncedValue } from '../utils/useDebouncedValue';
import PatronSaintsManager, { usePatronSaints, PatronSaintsBadge } from '../components/PatronSaintsManager';
import SearchSelect from '../components/SearchSelect';
import SaintAvatar, { avatarColor, initials } from '../components/SaintAvatar';
import { Link } from 'react-router-dom';
import { cnpjDigits, isValidCnpj, maskCnpj } from '../components/team/cnpj';
import { maskBrPhone, phoneForApi, phoneForApiOnEdit, phoneInputValue } from '../utils/phone';
import { useDialog, ModalCloseButton, useSubmitLock, SubmitButton } from '../components/ui';
import './ParishesPage.css';

const API_URL = import.meta.env.VITE_API_URL;

interface Diocese {
  id: string;
  name: string;
  city?: string;
  state?: string;
}

const dioceseOption = (diocese: Diocese) => ({
  value: diocese.id,
  label: diocese.name,
  sublabel: diocese.city ? `${diocese.city}${diocese.state ? ` - ${diocese.state}` : ''}` : undefined,
});

interface Parish {
  id: string;
  name: string;
  city: string;
  state: string;
  address: string;
  zipCode: string;
  phone?: string;
  email?: string;
  /** CNPJ (filial da Mitra) — Onda 1, cat-gestao-31 */
  cnpj?: string | null;
  dioceseId?: string;
  diocese: Diocese;
  createdAt: string;
  _count?: { communities: number };
}

const EMPTY_FORM = {
  name: '',
  city: '',
  state: '',
  address: '',
  zipCode: '',
  phone: '',
  email: '',
  dioceseId: '',
  cnpj: '',
};

const parishToForm = (parish: Parish) => ({
  name: parish.name,
  city: parish.city ?? '',
  state: parish.state ?? '',
  address: parish.address ?? '',
  zipCode: parish.zipCode ?? '',
  phone: phoneInputValue(parish.phone),
  email: parish.email || '',
  dioceseId: parish.diocese?.id ?? parish.dioceseId ?? '',
  cnpj: maskCnpj(parish.cnpj),
});

const communitiesText = (count: number) => (count === 1 ? '1 comunidade' : `${count} comunidades`);

const ParishesPage: React.FC = () => {
  const { user: currentUser } = useAuth();
  const [parishes, setParishes] = useState<Parish[]>([]);
  const [dioceses, setDioceses] = useState<Diocese[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingParish, setEditingParish] = useState<Parish | null>(null);
  
  // Excluir paróquia apaga em cascata: só o administrador do sistema
  const canDelete = currentUser?.role === 'SYSTEM_ADMIN';
  const [searchTerm, setSearchTerm] = useState('');
  const [currentUserRole, setCurrentUserRole] = useState<string>('');

  // Santos padroeiros (vínculo por paróquia): só os das paróquias carregadas
  // (sem os ids a API devolve o nível inteiro cortado em 2.000 vínculos)
  const { patronsByEntity, refresh: refreshPatrons } = usePatronSaints('parish', parishes.map((parish) => parish.id));
  const [patronTarget, setPatronTarget] = useState<Parish | null>(null);

  // Padroeiros das dioceses — avatar nas opções do seletor de diocese
  const { patronsByEntity: diocesePatrons } = usePatronSaints('diocese', dioceses.map((diocese) => diocese.id));
  const dioceseOptions = dioceses.map((diocese) => {
    const patron = diocesePatrons[diocese.id]?.[0];
    return {
      ...dioceseOption(diocese),
      icon: patron ? <SaintAvatar saint={patron.saint} small /> : undefined,
    };
  });

  // Estados para visualização híbrida (preferência persistida por página)
  const [viewMode, setViewModeState] = useState<'cards' | 'table'>(
    () => (localStorage.getItem('parish:viewMode:parishes') === 'table' ? 'table' : 'cards'),
  );
  const setViewMode = (mode: 'cards' | 'table') => {
    setViewModeState(mode);
    localStorage.setItem('parish:viewMode:parishes', mode);
  };
  const [sortField, setSortField] = useState<'name' | 'city' | 'diocese' | 'createdAt'>('name');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [filterDiocese, setFilterDiocese] = useState('');

  /**
   * Escopo amplo (plataforma ~12,8 mil paróquias; diocese): lista paginada no
   * servidor (`page`, `pageSize`, `search` sem acento por nome/cidade) com
   * debounce. O filtro por diocese vai junto (`dioceseId` + `page`): a lista
   * leve `?dioceseId=` sem `page` é a cascata (só ativas, sem endereço,
   * telefone, e-mail e data) e não serve para a gestão nem para o CSV.
   * Servidor antigo que ignora `page` devolve tudo — a tela volta ao modo local.
   */
  const serverMode = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN'].includes(currentUser?.role ?? '');
  const [pagedByServer, setPagedByServer] = useState(false);
  const [serverTotal, setServerTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const debouncedSearch = useDebouncedValue(searchTerm.trim(), 350);
  const serverPaged = serverMode && pagedByServer;
  const requestSeq = useRef(0);

  const [formData, setFormData] = useState(EMPTY_FORM);
  const salvar = useSubmitLock();

  useEffect(() => {
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Lista do escopo amplo: página do servidor (com a diocese escolhida como filtro). */
  const fetchServerList = useCallback(async () => {
    const seq = ++requestSeq.current;
    setListLoading(true);
    try {
      const { data } = await api.get('/parishes', {
        params: {
          page: currentPage,
          pageSize: itemsPerPage,
          search: debouncedSearch || undefined,
          dioceseId: filterDiocese || undefined,
        },
      });
      if (seq !== requestSeq.current) return;
      if (isPagedResponse<Parish>(data)) {
        setParishes(data.items);
        setServerTotal(data.total);
        setPagedByServer(true);
      } else {
        setParishes(Array.isArray(data) ? data : []);
        setPagedByServer(false);
      }
    } catch (error) {
      if (seq === requestSeq.current) notify.error(getErrorMessage(error, 'Erro ao carregar paróquias'));
    } finally {
      if (seq === requestSeq.current) {
        setListLoading(false);
        setLoading(false);
      }
    }
  }, [filterDiocese, currentPage, itemsPerPage, debouncedSearch]);

  useEffect(() => {
    if (serverMode) fetchServerList();
  }, [serverMode, fetchServerList]);

  // Nova busca/filtro volta para a primeira página
  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch, filterDiocese]);

  /** Recarrega a lista depois de criar/editar/excluir */
  const refreshList = () => (serverMode ? fetchServerList() : fetchData());

  const fetchData = async () => {
    try {
      const token = localStorage.getItem('token');
      const userStr = localStorage.getItem('user');
      if (userStr) {
        const user = JSON.parse(userStr);
        setCurrentUserRole(user.role);
      }
      if (serverMode) {
        // A lista vem por página (fetchServerList); aqui só as dioceses
        const diocesesRes = await axios.get(`${API_URL}/dioceses`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        setDioceses(diocesesRes.data);
        return;
      }
      const [parishesRes, diocesesRes] = await Promise.all([
        axios.get(`${API_URL}/parishes`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
        axios.get(`${API_URL}/dioceses`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      ]);
      setParishes(parishesRes.data);
      setDioceses(diocesesRes.data);
    } catch (error) {
      console.error('Erro ao carregar dados:', error);
      notify.error('Erro ao carregar dados');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.dioceseId) {
      notify.warning('Selecione a diocese da paróquia.');
      return;
    }

    // CNPJ só na edição (PATCH aceita) e só quando mudou; dígitos verificadores conferidos aqui
    const cnpjChanged = !!editingParish && cnpjDigits(formData.cnpj) !== cnpjDigits(editingParish.cnpj);
    if (cnpjChanged && cnpjDigits(formData.cnpj) && !isValidCnpj(formData.cnpj)) {
      notify.warning('CNPJ inválido. Confira os 14 números.');
      return;
    }

    await salvar.run(async () => {
      try {
        const token = localStorage.getItem('token');
        const { cnpj: _cnpj, ...baseData } = formData;
        const payload: Record<string, unknown> = {
          ...baseData,
          // +55DDNÚMERO; na edição, telefone intocado não é reescrito
          phone: editingParish ? phoneForApiOnEdit(formData.phone, editingParish.phone) : phoneForApi(formData.phone),
        };
        if (cnpjChanged) payload.cnpj = cnpjDigits(formData.cnpj) || null;

        if (editingParish) {
          await axios.patch(
            `${API_URL}/parishes/${editingParish.id}`,
            payload,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          notify.success('Paróquia atualizada com sucesso!');
        } else {
          await axios.post(`${API_URL}/parishes`, payload, {
            headers: { Authorization: `Bearer ${token}` },
          });
          notify.success('Paróquia criada com sucesso!');
        }

        setShowModal(false);
        resetForm();
        refreshList();
      } catch (error: any) {
        console.error('Erro ao salvar paróquia:', error);
        notify.error(error.response?.data?.message || 'Erro ao salvar paróquia');
      }
    });
  };

  const openEditForm = (parish: Parish) => {
    setEditingParish(parish);
    setFormData(parishToForm(parish));
    setShowModal(true);
  };

  const handleEdit = async (parish: Parish) => {
    if (!serverMode) {
      openEditForm(parish);
      return;
    }
    // Lista do escopo amplo pode ser a leve (sem endereço/CEP): ficha completa antes de editar
    try {
      const { data } = await api.get(`/parishes/${parish.id}`);
      openEditForm({ ...parish, ...data });
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível abrir a paróquia'));
    }
  };

  const handleDelete = async (parish: Parish) => {
    // Exclusão física e em cascata (comunidades e horários). O servidor recusa
    // (409) a paróquia que já tem membros, dízimo, lançamentos ou gestão.
    // Digitar o nome evita apagar a paróquia errada (cartões parecidos, lista longa).
    const count = parish._count?.communities;
    const cascade =
      count === undefined
        ? 'As comunidades da paróquia e os horários de Missa e Confissão também serão apagados.'
        : count === 0
          ? 'A paróquia não tem comunidades cadastradas.'
          : `${communitiesText(count)} e os horários de Missa e Confissão também serão apagados.`;
    const confirmed = await confirm.delete(`a paróquia “${parish.name}”`, {
      detail: `${cascade} Se ela tiver membros, dízimo, lançamentos financeiros ou gestão no Parish, a exclusão será recusada.`,
      typeToConfirm: parish.name,
    });
    if (!confirmed) return;

    try {
      await api.delete(`/parishes/${parish.id}`);
      notify.success('Paróquia excluída com sucesso!');
      refreshList();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao excluir paróquia'));
    }
  };

  const resetForm = () => {
    setFormData(EMPTY_FORM);
    setEditingParish(null);
  };

  const closeModal = () => {
    setShowModal(false);
    resetForm();
  };
  const formDirty =
    JSON.stringify(formData) !== JSON.stringify(editingParish ? parishToForm(editingParish) : EMPTY_FORM);
  const dialog = useDialog({ open: showModal, onClose: closeModal, isDirty: formDirty });

  // Filtros (modo local). Paginado no servidor, a busca já veio aplicada lá
  // (sem acento, por nome/cidade) e a ordem é a do servidor (nome).
  const normalizeText = (text: string | null | undefined) =>
    (text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const term = normalizeText(searchTerm.trim());
  const filteredParishes = serverPaged
    ? parishes
    : parishes.filter((parish) => {
        const matchesSearch =
          !term ||
          normalizeText(parish.name).includes(term) ||
          normalizeText(parish.city).includes(term) ||
          normalizeText(parish.diocese?.name).includes(term);
        const matchesDiocese = !filterDiocese || parish.diocese?.id === filterDiocese;
        return matchesSearch && matchesDiocese;
      });

  // Ordenação
  const sortedParishes = serverPaged
    ? filteredParishes
    : [...filteredParishes].sort((a, b) => {
        let comparison = 0;
        switch (sortField) {
          case 'name':
            comparison = a.name.localeCompare(b.name);
            break;
          case 'city':
            comparison = (a.city ?? '').localeCompare(b.city ?? '');
            break;
          case 'diocese':
            comparison = (a.diocese?.name ?? '').localeCompare(b.diocese?.name ?? '');
            break;
          case 'createdAt':
            comparison = new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime();
            break;
        }
        return sortDirection === 'asc' ? comparison : -comparison;
      });

  // Paginação (no servidor, `parishes` já é a página atual)
  const totalCount = serverPaged ? serverTotal : sortedParishes.length;
  const totalPages = Math.ceil(totalCount / itemsPerPage);
  const paginatedParishes = serverPaged
    ? sortedParishes
    : sortedParishes.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const handleSort = (field: typeof sortField) => {
    // Paginado no servidor a ordem é a do servidor (nome)
    if (serverPaged) return;
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  const exportToCSV = () => {
    // Excel pt-BR: ';', BOM UTF-8, datas dd/mm/aaaa. Paginado no servidor,
    // exporta a página exibida (a lista inteira seria o país).
    downloadCsv(
      'paroquias',
      ['Nome', 'Diocese', 'Cidade', 'Estado', 'Endereço', 'CEP', 'Telefone', 'Email', 'Criada em'],
      sortedParishes.map((parish) => [
        parish.name,
        parish.diocese?.name ?? '',
        parish.city,
        parish.state,
        parish.address,
        parish.zipCode,
        parish.phone || '',
        parish.email || '',
        csvInstantDate(parish.createdAt),
      ]),
    );
  };

  const formatDate = (dateString?: string) => {
    return dateString ? new Date(dateString).toLocaleDateString('pt-BR') : '-';
  };

  if (loading) return <div className="loading">Carregando...</div>;

  return (
    <div className="parishes-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="paroquia" /> Paróquias</h1>
        {currentUserRole !== 'PARISH_ADMIN' && (
          <button className="btn-primary" onClick={() => setShowModal(true)}>
            + Nova Paróquia
          </button>
        )}
        {currentUserRole === 'PARISH_ADMIN' && (
          <Link to="/admin/minha-paroquia" className="btn-primary" style={{ textDecoration: 'none' }}>
            Minha paróquia: CNPJ, exportação e encerramento
          </Link>
        )}
      </div>

      <div className="page-controls">
        <div className="filters">
          <input
            type="text"
            placeholder={serverPaged ? 'Buscar por nome ou cidade...' : 'Buscar por nome, cidade ou diocese...'}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="search-input"
            aria-label="Buscar paróquias"
          />
          <SearchSelect
            options={dioceseOptions}
            value={filterDiocese}
            onChange={setFilterDiocese}
            placeholder="Todas as dioceses"
            allOption
            searchPlaceholder="Buscar diocese..."
          />
          {listLoading && <span role="status" style={{ alignSelf: 'center', color: 'var(--parish-text-muted)', fontSize: 13 }}>Buscando…</span>}
        </div>

        <div className="view-toggle">
          <button
            className={`view-toggle-btn ${viewMode === 'cards' ? 'active' : ''}`}
            onClick={() => setViewMode('cards')}
          >
            📇 Cards
          </button>
          <button
            className={`view-toggle-btn ${viewMode === 'table' ? 'active' : ''}`}
            onClick={() => setViewMode('table')}
          >
            📋 Tabela
          </button>
        </div>
      </div>

      {viewMode === 'cards' ? (
        <div className="parishes-grid">
          {paginatedParishes.length === 0 ? (
            <p className="no-results">Nenhuma paróquia encontrada.</p>
          ) : (
            paginatedParishes.map((parish) => (
              <div key={parish.id} className="entity-card">
                <div className="entity-card-header">
                  <div className="entity-monogram" style={{ background: avatarColor(parish.name) }}>
                    {initials(parish.name)}
                  </div>
                  <div className="entity-heading">
                    <h3 className="entity-title">{parish.name}</h3>
                    <div className="entity-chips">
                      <span className="entity-chip soft-blue">{parish.diocese?.name}</span>
                    </div>
                  </div>
                </div>
                <div className="entity-card-body">
                  <div className="entity-field">
                    <span className="entity-field-label">Cidade</span>
                    <span className="entity-field-value">{parish.city} - {parish.state}</span>
                  </div>
                  <div className="entity-field">
                    <span className="entity-field-label">Endereço</span>
                    <span className="entity-field-value">{parish.address}</span>
                  </div>
                  <div className="entity-field">
                    <span className="entity-field-label">CEP</span>
                    <span className="entity-field-value">{parish.zipCode}</span>
                  </div>
                  {parish.phone && (
                    <div className="entity-field">
                      <span className="entity-field-label">Telefone</span>
                      <span className="entity-field-value">{parish.phone}</span>
                    </div>
                  )}
                  {parish.email && (
                    <div className="entity-field">
                      <span className="entity-field-label">E-mail</span>
                      <span className="entity-field-value">{parish.email}</span>
                    </div>
                  )}
                  <PatronSaintsBadge patrons={patronsByEntity[parish.id]} />
                </div>
                <div className="entity-card-footer">
                  <button className="entity-btn primary" onClick={() => handleEdit(parish)}>
                    Editar
                  </button>
                  <button className="entity-btn accent" onClick={() => setPatronTarget(parish)}>
                    🕊️ Padroeiro
                  </button>
                  {canDelete && (
                    <button className="entity-btn danger" onClick={() => handleDelete(parish)}>
                      Excluir
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="table-container entity-table">
          {/* Sem exclusão em lote: paróquia se exclui uma a uma, digitando o nome */}
          <div className="table-actions">
            <div className="table-controls">
              <button className="btn-export" onClick={exportToCSV}>
                📥 Exportar CSV
              </button>
              <select
                value={itemsPerPage}
                onChange={(e) => {
                  setItemsPerPage(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="items-per-page"
                aria-label="Paróquias por página"
              >
                <option value={10}>10 por página</option>
                <option value={25}>25 por página</option>
                <option value={50}>50 por página</option>
                <option value={100}>100 por página</option>
              </select>
            </div>
          </div>

          {/* Tabela */}
          <table className="data-table">
            <thead>
              <tr>
                <th className="sortable" onClick={() => handleSort('name')}>
                  Nome {sortField === 'name' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th className="sortable" onClick={() => handleSort('diocese')}>
                  Diocese {sortField === 'diocese' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th className="sortable" onClick={() => handleSort('city')}>
                  Cidade {sortField === 'city' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th>Endereço</th>
                <th>Telefone</th>
                <th>Email</th>
                <th>Padroeiro</th>
                <th className="sortable" onClick={() => handleSort('createdAt')}>
                  Criado em {sortField === 'createdAt' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {paginatedParishes.map((parish) => (
                <tr key={parish.id}>
                  <td className="name-cell">
                    <strong>{parish.name}</strong>
                  </td>
                  <td>
                    <span className="entity-chip soft-blue">{parish.diocese?.name}</span>
                  </td>
                  <td>{parish.city} - {parish.state}</td>
                  <td>{parish.address}</td>
                  <td>{parish.phone || '-'}</td>
                  <td>{parish.email || '-'}</td>
                  <td>
                    {patronsByEntity[parish.id]?.[0] ? (
                      <span className="patron-cell">
                        <SaintAvatar saint={patronsByEntity[parish.id][0].saint} small />
                        {patronsByEntity[parish.id][0].saint.name}
                      </span>
                    ) : (
                      '-'
                    )}
                  </td>
                  <td>{formatDate(parish.createdAt)}</td>
                  <td className="actions-cell">
                    <button className="entity-icon-btn" onClick={() => handleEdit(parish)} title="Editar">
                      ✏️
                    </button>
                    <button className="entity-icon-btn" onClick={() => setPatronTarget(parish)} title="Padroeiro">
                      🕊️
                    </button>
                    {canDelete && (
                      <button className="entity-icon-btn danger" onClick={() => handleDelete(parish)} title="Excluir">
                        🗑️
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {paginatedParishes.length === 0 && (
            <div className="empty-table">
              <p>Nenhuma paróquia encontrada</p>
            </div>
          )}
        </div>
      )}

      {/* Paginação */}
      {totalPages > 1 && (
        <div className="pagination">
          <button aria-label="Primeira página"
            className="pagination-btn"
            onClick={() => setCurrentPage(1)}
            disabled={currentPage === 1}
          >
            «
          </button>
          <button aria-label="Página anterior"
            className="pagination-btn"
            onClick={() => setCurrentPage(currentPage - 1)}
            disabled={currentPage === 1}
          >
            ‹
          </button>
          <span className="pagination-info">
            Página {currentPage} de {totalPages} ({totalCount.toLocaleString('pt-BR')} paróquias)
          </span>
          <button aria-label="Próxima página"
            className="pagination-btn"
            onClick={() => setCurrentPage(currentPage + 1)}
            disabled={currentPage === totalPages}
          >
            ›
          </button>
          <button aria-label="Última página"
            className="pagination-btn"
            onClick={() => setCurrentPage(totalPages)}
            disabled={currentPage === totalPages}
          >
            »
          </button>
        </div>
      )}

      {showModal && (
        <div className="modal-overlay" {...dialog.overlayProps}>
          <div className="modal-content" {...dialog.dialogProps}>
            <ModalCloseButton onClick={closeModal} />
            <h2 {...dialog.titleProps}>{editingParish ? 'Editar Paróquia' : 'Nova Paróquia'}</h2>
            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label htmlFor="paroquia-nome">Nome *</label>
                <input
                  id="paroquia-nome"
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                />
              </div>

              <div className="form-group">
                <label>Diocese *</label>
                <SearchSelect
                  options={dioceseOptions}
                  value={formData.dioceseId}
                  onChange={(dioceseId) => setFormData({ ...formData, dioceseId })}
                  placeholder="Selecione uma diocese"
                  searchPlaceholder="Buscar diocese..."
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="paroquia-cidade">Cidade *</label>
                  <input
                    id="paroquia-cidade"
                    type="text"
                    required
                    value={formData.city}
                    onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="paroquia-estado">Estado *</label>
                  <input
                    id="paroquia-estado"
                    type="text"
                    required
                    maxLength={2}
                    value={formData.state}
                    onChange={(e) => setFormData({ ...formData, state: e.target.value.toUpperCase() })}
                  />
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="paroquia-endereco">Endereço *</label>
                <input
                  id="paroquia-endereco"
                  type="text"
                  required
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="paroquia-cep">CEP *</label>
                <input
                  id="paroquia-cep"
                  type="text"
                  required
                  value={formData.zipCode}
                  onChange={(e) => setFormData({ ...formData, zipCode: e.target.value })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="parish-phone">Telefone</label>
                <input
                  id="parish-phone"
                  type="tel"
                  inputMode="tel"
                  placeholder="(00) 0000-0000"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: maskBrPhone(e.target.value) })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="paroquia-email">E-mail</label>
                <input
                  id="paroquia-email"
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                />
              </div>

              {editingParish && (
                <div className="form-group">
                  <label htmlFor="parish-cnpj">CNPJ</label>
                  <input
                    id="parish-cnpj"
                    inputMode="numeric"
                    placeholder="00.000.000/0000-00"
                    value={formData.cnpj}
                    onChange={(e) => setFormData({ ...formData, cnpj: maskCnpj(e.target.value) })}
                    aria-describedby="parish-cnpj-hint"
                  />
                  <small id="parish-cnpj-hint" style={{ color: 'var(--parish-text-muted)', fontSize: '0.8rem' }}>
                    Em geral, o da filial da Mitra Diocesana. Sai nos recibos e balancetes.
                  </small>
                </div>
              )}

              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeModal}>
                  Cancelar
                </button>
                <SubmitButton className="btn-submit" busy={salvar.busy}>
                  {editingParish ? 'Atualizar' : 'Criar'}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {patronTarget && (
        <PatronSaintsManager
          level="parish"
          entityId={patronTarget.id}
          entityName={patronTarget.name}
          onClose={(changed) => {
            setPatronTarget(null);
            if (changed) refreshPatrons();
          }}
        />
      )}
    </div>
  );
};

export default ParishesPage;
