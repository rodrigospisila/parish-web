import React, { useState, useEffect, useCallback } from 'react';
import TitleIcon from '../../components/TitleIcon';
import api, { getErrorMessage } from '../../services/api';
import { notify, confirm } from '../../services/notification.service';
import { useAuth } from '../../contexts/AuthContext';
import SaintAvatar from '../../components/SaintAvatar';
import SearchSelect from '../../components/SearchSelect';
import {
  CommunitySearchSelect,
  EmptyState,
  ErrorState,
  ModalCloseButton,
  SubmitButton,
  useDialog,
  useSubmitLock,
} from '../../components/ui';
import { isPagedResponse, useDebouncedValue } from '../../utils/useDebouncedValue';
import './ModulePages.css';

interface Saint {
  id: string;
  name: string;
  feastMonth?: number | null;
  feastDay?: number | null;
  patronOf?: string | null;
  biography?: string | null;
  imageUrl?: string | null;
  _count?: { patronages: number };
}

interface Patronage {
  id: string;
  isPrimary: boolean;
  notes?: string | null;
  diocese?: { id: string; name: string } | null;
  parish?: { id: string; name: string } | null;
  community?: { id: string; name: string } | null;
}

interface SaintDetail extends Saint {
  patronages: Patronage[];
}

interface Option {
  id: string;
  name: string;
}

const EMPTY_FORM = { name: '', feastMonth: '', feastDay: '', patronOf: '', biography: '', imageUrl: '' };

const MONTHS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const SaintsPage: React.FC = () => {
  const { user } = useAuth();
  // O catálogo de santos é mantido pela equipe do Parish; a diocese só vincula padroeiros
  const canManageCatalog = user?.role === 'SYSTEM_ADMIN';
  const canLink = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR'].includes(user?.role ?? '');

  const [loading, setLoading] = useState(true);
  const [saints, setSaints] = useState<Saint[]>([]);
  const [todaySaints, setTodaySaints] = useState<Saint[]>([]);
  const [search, setSearch] = useState('');
  const [monthFilter, setMonthFilter] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);

  const [dioceses, setDioceses] = useState<Option[]>([]);
  const [parishes, setParishes] = useState<Option[]>([]);
  const [parishTotal, setParishTotal] = useState(0);
  const [parishText, setParishText] = useState('');
  const parishSearch = useDebouncedValue(parishText.trim(), 350);
  // Guarda a paróquia escolhida: ela pode sair da lista quando a busca muda
  const [pickedParish, setPickedParish] = useState<Option | null>(null);

  const [detail, setDetail] = useState<SaintDetail | null>(null);

  const [showModal, setShowModal] = useState(false);
  const [editingSaint, setEditingSaint] = useState<Saint | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formBaseline, setFormBaseline] = useState(JSON.stringify(EMPTY_FORM));

  const [showLinkModal, setShowLinkModal] = useState(false);
  const [linkForm, setLinkForm] = useState({ level: 'community', targetId: '', isPrimary: true, notes: '' });

  const salvarSanto = useSubmitLock();
  const salvarVinculo = useSubmitLock();
  const detailDialog = useDialog({ open: !!detail, onClose: () => setDetail(null) });
  const formDialog = useDialog({
    open: showModal,
    onClose: () => setShowModal(false),
    isDirty: JSON.stringify(form) !== formBaseline,
  });
  const linkDialog = useDialog({
    open: showLinkModal && !!detail,
    onClose: () => setShowLinkModal(false),
    isDirty: !!(linkForm.targetId || linkForm.notes),
  });

  const fetchData = useCallback(async () => {
    try {
      const [saintsRes, todayRes] = await Promise.all([
        api.get('/saints', { params: { search: search || undefined, month: monthFilter || undefined } }),
        api.get('/saints/today'),
      ]);
      setSaints(saintsRes.data);
      setTodaySaints(todayRes.data);
      setLoadError(null);
    } catch (error) {
      // Falha não vira "catálogo vazio": a tela mostra o erro com "Tentar de novo".
      // A lista anterior sai, senão pareceria o resultado da busca nova
      setSaints([]);
      setLoadError(getErrorMessage(error, 'Não foi possível carregar os santos'));
    } finally {
      setLoading(false);
    }
  }, [search, monthFilter]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    api.get('/dioceses').then((res) => setDioceses(res.data)).catch(() => setDioceses([]));
  }, []);

  // Paróquias só quando o vínculo é por paróquia, 30 por busca: a lista
  // inteira, para a plataforma, seria a do país todo
  const needParishes = showLinkModal && linkForm.level === 'parish';
  useEffect(() => {
    if (!needParishes) return;
    let alive = true;
    api
      .get('/parishes', { params: { page: 1, pageSize: 30, search: parishSearch || undefined } })
      .then(({ data }) => {
        if (!alive) return;
        const items: Option[] = isPagedResponse<Option>(data) ? data.items : Array.isArray(data) ? data : [];
        setParishes(items);
        setParishTotal(isPagedResponse<Option>(data) ? data.total : items.length);
      })
      .catch(() => {
        if (!alive) return;
        setParishes([]);
        setParishTotal(0);
      });
    return () => {
      alive = false;
    };
  }, [needParishes, parishSearch]);

  const openDetail = async (id: string) => {
    try {
      const res = await api.get(`/saints/${id}`);
      setDetail(res.data);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao carregar o santo'));
    }
  };

  const openCreate = () => {
    setEditingSaint(null);
    setForm(EMPTY_FORM);
    setFormBaseline(JSON.stringify(EMPTY_FORM));
    setShowModal(true);
  };

  const openEdit = (saint: Saint) => {
    const initialForm = {
      name: saint.name,
      feastMonth: saint.feastMonth ? String(saint.feastMonth) : '',
      feastDay: saint.feastDay ? String(saint.feastDay) : '',
      patronOf: saint.patronOf ?? '',
      biography: saint.biography ?? '',
      imageUrl: saint.imageUrl ?? '',
    };
    setEditingSaint(saint);
    setForm(initialForm);
    setFormBaseline(JSON.stringify(initialForm));
    setShowModal(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Na edição, campo esvaziado vai como null (apaga); undefined manteria o valor antigo
    const cleared = editingSaint ? null : undefined;
    const payload = {
      name: form.name,
      feastMonth: form.feastMonth ? Number(form.feastMonth) : cleared,
      feastDay: form.feastDay ? Number(form.feastDay) : cleared,
      patronOf: form.patronOf || cleared,
      biography: form.biography || cleared,
      imageUrl: form.imageUrl || cleared,
    };
    await salvarSanto.run(async () => {
      try {
        if (editingSaint) {
          await api.patch(`/saints/${editingSaint.id}`, payload);
          notify.success('Santo atualizado!');
        } else {
          await api.post('/saints', payload);
          notify.success('Santo cadastrado!');
        }
        setShowModal(false);
        setEditingSaint(null);
        setForm(EMPTY_FORM);
        fetchData();
        if (detail && editingSaint?.id === detail.id) openDetail(detail.id);
      } catch (error) {
        notify.error(getErrorMessage(error, 'Erro ao salvar santo'));
      }
    });
  };

  const handleDelete = async (saint: Saint) => {
    const confirmed = await confirm.delete(`"${saint.name}" do catálogo`);
    if (!confirmed) return;
    try {
      await api.delete(`/saints/${saint.id}`);
      notify.success('Santo removido do catálogo.');
      if (detail?.id === saint.id) setDetail(null);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao remover santo'));
    }
  };

  const handleLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    if (!linkForm.targetId) {
      notify.warning('Escolha a comunidade, a paróquia ou a diocese.');
      return;
    }
    const payload: Record<string, unknown> = { isPrimary: linkForm.isPrimary, notes: linkForm.notes || undefined };
    if (linkForm.level === 'diocese') payload.dioceseId = linkForm.targetId;
    if (linkForm.level === 'parish') payload.parishId = linkForm.targetId;
    if (linkForm.level === 'community') payload.communityId = linkForm.targetId;
    await salvarVinculo.run(async () => {
      try {
        await api.post(`/saints/${detail.id}/patronages`, payload);
        notify.success('Padroeiro vinculado!');
        setShowLinkModal(false);
        setLinkForm({ level: 'community', targetId: '', isPrimary: true, notes: '' });
        openDetail(detail.id);
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Erro ao vincular padroeiro'));
      }
    });
  };

  const handleUnlink = async (patronage: Patronage) => {
    if (!detail) return;
    const target = patronage.diocese?.name ?? patronage.parish?.name ?? patronage.community?.name ?? 'este vínculo';
    const confirmed = await confirm.delete(`o vínculo com ${target}`);
    if (!confirmed) return;
    try {
      await api.delete(`/saints/patronages/${patronage.id}`);
      notify.success('Vínculo removido.');
      openDetail(detail.id);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao remover vínculo'));
    }
  };

  const feastLabel = (saint: Saint) =>
    saint.feastMonth && saint.feastDay ? `${String(saint.feastDay).padStart(2, '0')} de ${MONTHS[saint.feastMonth - 1]}` : '—';

  const patronageLabel = (p: Patronage) => {
    if (p.diocese) return { level: 'Diocese', name: p.diocese.name };
    if (p.parish) return { level: 'Paróquia', name: p.parish.name };
    if (p.community) return { level: 'Comunidade', name: p.community.name };
    return { level: '—', name: '—' };
  };

  const parishOptions = parishes.map((p) => ({ value: p.id, label: p.name }));
  if (pickedParish && pickedParish.id === linkForm.targetId && !parishes.some((p) => p.id === pickedParish.id)) {
    parishOptions.unshift({ value: pickedParish.id, label: pickedParish.name });
  }

  if (loading) return <div className="module-page"><div className="loading">Carregando...</div></div>;

  return (
    <div className="module-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="santo" /> Santos</h1>
        <div className="header-actions">
          {canManageCatalog && (
            <button className="btn-primary" onClick={openCreate}>
              + Novo santo
            </button>
          )}
        </div>
      </div>

      {todaySaints.length > 0 && (
        <div className="privacy-note" style={{ background: '#eef6ff', borderColor: '#b6d4fe', color: '#084298' }}>
          ✨ <strong>Santo do dia:</strong>{' '}
          {todaySaints.map((s) => s.name).join(', ')}
          {todaySaints[0].patronOf ? ` — padroeiro(a) de ${todaySaints[0].patronOf}` : ''}
        </div>
      )}

      <div className="filters">
        <input
          type="text"
          className="search-input"
          placeholder="Buscar por nome..."
          aria-label="Buscar santo por nome"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className="filter-select" aria-label="Filtrar por mês da festa" value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)}>
          <option value="">Todos os meses</option>
          {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
        </select>
      </div>

      <div className="module-grid">
        {saints.map((saint) => (
          <div key={saint.id} className="module-card">
            <div className="card-with-avatar">
              <SaintAvatar saint={saint} />
              <div className="card-avatar-info">
                <h3>{saint.name}</h3>
                <p><strong>Festa:</strong> {feastLabel(saint)}</p>
              </div>
            </div>
            {saint.patronOf && <p><strong>Padroeiro(a) de:</strong> {saint.patronOf}</p>}
            {/* Quantos lugares (diocese, paróquia, comunidade) têm o santo como padroeiro; sem nenhum, sem selo */}
            {(saint._count?.patronages ?? 0) > 0 && (
              <p>
                <span className="status-badge blue">
                  Padroeiro de {saint._count!.patronages} {saint._count!.patronages === 1 ? 'lugar' : 'lugares'}
                </span>
              </p>
            )}
            <div className="card-footer">
              <button type="button" className="btn-small" onClick={() => openDetail(saint.id)} aria-label={`Detalhes de ${saint.name}`}>
                Detalhes
              </button>
              {canManageCatalog && (
                <button type="button" className="btn-small" onClick={() => openEdit(saint)} aria-label={`Editar ${saint.name}`}>
                  Editar
                </button>
              )}
              {user?.role === 'SYSTEM_ADMIN' && (
                <button type="button" className="btn-small danger" onClick={() => handleDelete(saint)} aria-label={`Excluir ${saint.name}`}>
                  Excluir
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {saints.length === 0 &&
        (loadError ? (
          <ErrorState compact message={loadError} onRetry={() => void fetchData()} />
        ) : search || monthFilter ? (
          <EmptyState
            compact
            title="Nenhum santo para essa busca"
            action={{ label: 'Limpar busca', onClick: () => { setSearch(''); setMonthFilter(''); } }}
          />
        ) : (
          <EmptyState
            compact
            title="Nenhum santo no catálogo ainda"
            description={canManageCatalog ? 'Cadastre o primeiro santo para vinculá-lo como padroeiro.' : undefined}
            action={canManageCatalog ? { label: '+ Novo santo', onClick: openCreate } : undefined}
          />
        ))}

      {detail && (
        <div className="module-modal-overlay" {...detailDialog.overlayProps}>
          <div className="module-modal wide" {...detailDialog.dialogProps}>
            <ModalCloseButton onClick={() => setDetail(null)} />
            <div className="card-with-avatar" style={{ marginBottom: '1rem' }}>
              <SaintAvatar saint={detail} large />
              <div className="card-avatar-info">
                <h2 {...detailDialog.titleProps} style={{ margin: 0 }}>{detail.name}</h2>
                <p style={{ margin: '0.25rem 0 0 0', color: '#666' }}>
                  <strong>Festa:</strong> {feastLabel(detail)}
                  {detail.patronOf ? <> · <strong>Padroeiro(a) de:</strong> {detail.patronOf}</> : null}
                </p>
              </div>
            </div>
            {detail.biography && <p style={{ color: '#555', marginBottom: '1rem', lineHeight: 1.55 }}>{detail.biography}</p>}

            <h4 style={{ margin: '0 0 0.6rem 0', color: '#555', textTransform: 'uppercase', fontSize: '0.9rem' }}>
              Padroeiro de (vínculos)
            </h4>
            <div className="table-container" style={{ marginBottom: '1rem' }}>
              <table className="data-table">
                <thead>
                  <tr><th>Nível</th><th>Entidade</th><th>Tipo</th><th>Observações</th><th></th></tr>
                </thead>
                <tbody>
                  {detail.patronages.map((p) => {
                    const label = patronageLabel(p);
                    return (
                      <tr key={p.id}>
                        <td><span className="status-badge gray">{label.level}</span></td>
                        <td><strong>{label.name}</strong></td>
                        <td>{p.isPrimary ? <span className="status-badge green">Padroeiro principal</span> : <span className="status-badge blue">Copadroeiro</span>}</td>
                        <td>{p.notes || '—'}</td>
                        <td>
                          {/* O flex fica num div: no próprio <td> tirava a célula do alinhamento da linha */}
                          <div className="actions-cell">
                            {canLink && (
                              <button type="button" className="btn-small danger" onClick={() => handleUnlink(p)} aria-label={`Remover o vínculo de padroeiro com ${label.name}`}>
                                Remover
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {detail.patronages.length === 0 && <div className="empty-state">Este santo ainda não é padroeiro de nenhuma comunidade, paróquia ou diocese.</div>}
            </div>

            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => setDetail(null)}>Fechar</button>
              {canManageCatalog && (
                <button type="button" className="btn-small" style={{ padding: '0.65rem 1.25rem' }} onClick={() => openEdit(detail)}>
                  Editar (foto, biografia...)
                </button>
              )}
              {canLink && (
                <button type="button" className="btn-submit" onClick={() => setShowLinkModal(true)}>
                  + Vincular como padroeiro
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {showModal && (
        <div className="module-modal-overlay" {...formDialog.overlayProps}>
          <div className="module-modal" {...formDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowModal(false)} />
            <h2 {...formDialog.titleProps}>{editingSaint ? `Editar ${editingSaint.name}` : 'Novo santo'}</h2>
            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label htmlFor="santo-nome">Nome *</label>
                <input id="santo-nome" type="text" required placeholder="Ex.: São Francisco de Assis" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="santo-mes">Mês da festa</label>
                  <select id="santo-mes" value={form.feastMonth} onChange={(e) => setForm({ ...form, feastMonth: e.target.value })}>
                    <option value="">—</option>
                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="santo-dia">Dia da festa</label>
                  <input id="santo-dia" type="number" min={1} max={31} value={form.feastDay} onChange={(e) => setForm({ ...form, feastDay: e.target.value })} />
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="santo-padroeiro-de">Padroeiro(a) de</label>
                <input id="santo-padroeiro-de" type="text" placeholder="Ex.: dos animais e da ecologia" value={form.patronOf} onChange={(e) => setForm({ ...form, patronOf: e.target.value })} />
              </div>
              <div className="form-group">
                <label htmlFor="santo-biografia">Biografia / história</label>
                <textarea id="santo-biografia" rows={4} value={form.biography} onChange={(e) => setForm({ ...form, biography: e.target.value })} />
              </div>
              <div className="form-group">
                <label htmlFor="santo-imagem">Imagem (URL)</label>
                <input id="santo-imagem" type="url" placeholder="https://..." value={form.imageUrl} onChange={(e) => setForm({ ...form, imageUrl: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={salvarSanto.busy}>{editingSaint ? 'Salvar' : 'Cadastrar'}</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showLinkModal && detail && (
        <div className="module-modal-overlay" {...linkDialog.overlayProps}>
          <div className="module-modal" {...linkDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowLinkModal(false)} />
            <h2 {...linkDialog.titleProps}>Vincular {detail.name} como padroeiro</h2>
            <form onSubmit={handleLink}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="vinculo-nivel">Nível *</label>
                  <select id="vinculo-nivel" value={linkForm.level} onChange={(e) => setLinkForm({ ...linkForm, level: e.target.value, targetId: '' })}>
                    <option value="community">Comunidade</option>
                    <option value="parish">Paróquia</option>
                    <option value="diocese">Diocese</option>
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="vinculo-entidade">Entidade *</label>
                  {linkForm.level === 'community' ? (
                    // Busca no servidor: a lista inteira, para a plataforma, seria o país todo
                    <CommunitySearchSelect
                      id="vinculo-entidade"
                      value={linkForm.targetId}
                      onChange={(targetId) => setLinkForm({ ...linkForm, targetId })}
                      placeholder="Selecione a comunidade"
                      searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                    />
                  ) : linkForm.level === 'parish' ? (
                    <SearchSelect
                      id="vinculo-entidade"
                      options={parishOptions}
                      value={linkForm.targetId}
                      onChange={(targetId) => {
                        setPickedParish(parishes.find((p) => p.id === targetId) ?? (pickedParish?.id === targetId ? pickedParish : null));
                        setLinkForm({ ...linkForm, targetId });
                      }}
                      placeholder="Selecione a paróquia"
                      searchPlaceholder="Buscar paróquia pelo nome ou cidade"
                      onSearchChange={setParishText}
                      footer={parishTotal > parishes.length ? `${parishes.length} de ${parishTotal.toLocaleString('pt-BR')} — digite para refinar` : undefined}
                    />
                  ) : (
                    <select id="vinculo-entidade" required value={linkForm.targetId} onChange={(e) => setLinkForm({ ...linkForm, targetId: e.target.value })}>
                      <option value="">Selecione</option>
                      {dioceses.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                    </select>
                  )}
                </div>
              </div>
              <label className="form-check">
                <input type="checkbox" checked={linkForm.isPrimary} onChange={(e) => setLinkForm({ ...linkForm, isPrimary: e.target.checked })} />
                Padroeiro principal (desmarque para copadroeiro)
              </label>
              <div className="form-group">
                <label htmlFor="vinculo-observacoes">Observações</label>
                <input id="vinculo-observacoes" type="text" value={linkForm.notes} onChange={(e) => setLinkForm({ ...linkForm, notes: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowLinkModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={salvarVinculo.busy}>Vincular</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default SaintsPage;
