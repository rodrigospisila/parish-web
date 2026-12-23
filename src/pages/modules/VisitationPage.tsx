import React, { useState, useEffect, useCallback, useRef } from 'react';
import TitleIcon from '../../components/TitleIcon';
import { DateInput } from '../../components/DateInput';
import { civilDateToIso, formatCivilDate } from '../../utils/dateFormat';
import axios from 'axios';
import api, { getErrorMessage } from '../../services/api';
import { notify } from '../../services/notification.service';
import { isPagedResponse, useDebouncedValue } from '../../utils/useDebouncedValue';
import MemberPickerSelect from '../../components/team/MemberPickerSelect';
import {
  useDialog,
  ModalCloseButton,
  useSubmitLock,
  SubmitButton,
  confirmAction,
  ErrorState,
  EmptyState,
  CommunitySearchSelect,
} from '../../components/ui';
import './ModulePages.css';

interface VisitRequestRow {
  id: string;
  personName?: string | null;
  memberId?: string | null;
  reason: string;
  status: string;
  communityId: string;
  communityPastoralId?: string | null;
  createdAt: string;
  /** Membro visitado (null em pessoa avulsa ou membro excluído) */
  member?: { id: string; fullName: string } | null;
}

interface Visit {
  id: string;
  date: string;
  notes?: string | null;
  visitorMemberIds?: string | null;
  visitors?: { id: string; fullName: string }[];
}

interface VisitRequestDetail extends VisitRequestRow {
  address?: string | null;
  contactPhone?: string | null;
  visits: Visit[];
}

interface CommunityPastoral {
  id: string;
  globalPastoral?: { name: string } | null;
}

interface Member {
  id: string;
  fullName: string;
}

const REASONS: Record<string, string> = {
  SICK: 'Enfermo',
  ELDERLY: 'Idoso',
  BEREAVEMENT: 'Luto',
  OTHER: 'Outro',
};

const REQUEST_STATUS: Record<string, { label: string; color: string }> = {
  OPEN: { label: 'Aberto', color: 'yellow' },
  SCHEDULED: { label: 'Agendado', color: 'blue' },
  DONE: { label: 'Realizado', color: 'green' },
  CANCELLED: { label: 'Cancelado', color: 'gray' },
};

const NO_PASTORAL_HINT =
  'Esta comunidade ainda não tem pastoral cadastrada. Cadastre a pastoral responsável (ex.: Pastoral da Saúde) em Pastorais antes de registrar o pedido.';

/** Quantos visitadores a busca traz de uma vez (a busca refina) */
const VISITOR_PAGE_SIZE = 20;

const EMPTY_VISIT_FORM = { date: '', notes: '', visitors: [] as Member[] };

const EMPTY_CREATE_FORM = {
  communityId: '',
  communityPastoralId: '',
  memberId: '',
  personName: '',
  address: '',
  contactPhone: '',
  reason: 'SICK',
  consentGiven: false,
};

const VisitationPage: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [requests, setRequests] = useState<VisitRequestRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [loadError, setLoadError] = useState('');
  const [pastorals, setPastorals] = useState<CommunityPastoral[]>([]);
  // Comunidade a que a lista de pastorais carregada pertence (evita o aviso de "sem pastoral" enquanto carrega)
  const [pastoralsCommunityId, setPastoralsCommunityId] = useState('');

  const [detail, setDetail] = useState<VisitRequestDetail | null>(null);
  const [detailForbidden, setDetailForbidden] = useState(false);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createForm, setCreateForm] = useState(EMPTY_CREATE_FORM);

  const [showVisitModal, setShowVisitModal] = useState(false);
  const [visitForm, setVisitForm] = useState(EMPTY_VISIT_FORM);
  const [visitorSearch, setVisitorSearch] = useState('');
  const visitorTerm = useDebouncedValue(visitorSearch.trim(), 350);
  const [visitorResults, setVisitorResults] = useState<Member[]>([]);
  const [visitorTotal, setVisitorTotal] = useState(0);
  const [visitorError, setVisitorError] = useState(false);

  // Definir/trocar a pastoral responsável de um pedido já registrado
  const [editRequest, setEditRequest] = useState<VisitRequestRow | null>(null);
  const [editPastorals, setEditPastorals] = useState<CommunityPastoral[] | null>(null);
  const [editPastoralId, setEditPastoralId] = useState('');

  const createLock = useSubmitLock();
  const visitLock = useSubmitLock();
  const editLock = useSubmitLock();
  const createDialog = useDialog({
    open: showCreateModal,
    onClose: () => setShowCreateModal(false),
    isDirty: JSON.stringify(createForm) !== JSON.stringify(EMPTY_CREATE_FORM),
  });
  const visitDialog = useDialog({
    open: showVisitModal,
    onClose: () => setShowVisitModal(false),
    isDirty: !!(visitForm.date || visitForm.notes.trim() || visitForm.visitors.length),
  });
  const editDialog = useDialog({
    open: !!editRequest,
    onClose: () => setEditRequest(null),
    isDirty: !!editRequest && editPastoralId !== (editRequest.communityPastoralId ?? ''),
  });

  const fetchData = useCallback(async () => {
    try {
      const requestsRes = await api.get('/visitation/requests', { params: { status: statusFilter || undefined } });
      setRequests(requestsRes.data);
      setLoadError('');
    } catch (error) {
      // Sem a lista, a tela mostra o erro com "Tentar de novo" em vez de "nenhum pedido"
      setLoadError(getErrorMessage(error, 'Não foi possível carregar os pedidos de visita.'));
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Visitadores: busca no servidor (lista enxuta, sem CPF/endereço), só com o modal aberto
  useEffect(() => {
    if (!showVisitModal) return;
    let cancelled = false;
    api
      .get('/members', {
        params: { page: 1, pageSize: VISITOR_PAGE_SIZE, search: visitorTerm || undefined, fields: 'basic' },
      })
      .then(({ data }) => {
        if (cancelled) return;
        const rows: Member[] = isPagedResponse<Member>(data) ? data.items : Array.isArray(data) ? data : [];
        setVisitorResults(rows.map((m) => ({ id: m.id, fullName: m.fullName })));
        setVisitorTotal(isPagedResponse<Member>(data) ? data.total : rows.length);
        setVisitorError(false);
      })
      .catch(() => {
        if (cancelled) return;
        setVisitorResults([]);
        setVisitorTotal(0);
        setVisitorError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [showVisitModal, visitorTerm]);

  // O painel abre depois da tabela: rola até ele e leva o foco ao título
  const detailPanelRef = useRef<HTMLDivElement>(null);
  const detailTitleRef = useRef<HTMLHeadingElement>(null);
  const forbiddenNoteRef = useRef<HTMLDivElement>(null);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const detailId = detail?.id;
  useEffect(() => {
    if (!detailId && !detailForbidden) return;
    detailPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    (detailTitleRef.current ?? forbiddenNoteRef.current)?.focus({ preventScroll: true });
  }, [detailId, detailForbidden]);

  useEffect(() => {
    if (!createForm.communityId) {
      setPastorals([]);
      return;
    }
    let alive = true;
    const communityId = createForm.communityId;
    setPastorals([]);
    api
      .get('/pastorals/community', { params: { communityId } })
      .then((res) => {
        if (!alive) return;
        setPastorals(res.data);
        setPastoralsCommunityId(communityId);
      })
      .catch(() => {
        if (alive) setPastorals([]);
      });
    return () => {
      alive = false;
    };
  }, [createForm.communityId]);

  const openDetail = async (id: string) => {
    setDetailForbidden(false);
    setSelectedRowId(id);
    try {
      const res = await api.get(`/visitation/requests/${id}`);
      setDetail(res.data);
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 403) {
        setDetail(null);
        setDetailForbidden(true);
      } else {
        notify.error(getErrorMessage(error, 'Não foi possível abrir o pedido.'));
      }
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createForm.consentGiven) {
      notify.warning('O consentimento da pessoa (ou responsável) é obrigatório.');
      return;
    }
    if (!createForm.communityId) {
      notify.warning('Escolha a comunidade.');
      return;
    }
    if (!createForm.communityPastoralId) {
      notify.warning('Escolha a pastoral responsável pela visita.');
      return;
    }
    await createLock.run(async () => {
      try {
        await api.post('/visitation/requests', {
          communityId: createForm.communityId,
          communityPastoralId: createForm.communityPastoralId,
          memberId: createForm.memberId || undefined,
          personName: createForm.personName || undefined,
          address: createForm.address || undefined,
          contactPhone: createForm.contactPhone || undefined,
          reason: createForm.reason,
          consentGiven: createForm.consentGiven,
        });
        notify.success('Pedido de visita registrado.');
        setShowCreateModal(false);
        setCreateForm(EMPTY_CREATE_FORM);
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível registrar o pedido.'));
      }
    });
  };

  const handleRegisterVisit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    await visitLock.run(async () => {
      try {
        await api.post(`/visitation/requests/${detail.id}/visits`, {
          date: civilDateToIso(visitForm.date),
          notes: visitForm.notes || undefined,
          visitorMemberIds: visitForm.visitors.length ? visitForm.visitors.map((m) => m.id) : undefined,
        });
        notify.success('Visita registrada.');
        setShowVisitModal(false);
        setVisitForm(EMPTY_VISIT_FORM);
        setVisitorSearch('');
        openDetail(detail.id);
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível registrar a visita.'));
      }
    });
  };

  const openEdit = async (row: VisitRequestRow) => {
    setEditRequest(row);
    setEditPastoralId(row.communityPastoralId ?? '');
    setEditPastorals(null);
    try {
      const res = await api.get('/pastorals/community', { params: { communityId: row.communityId } });
      setEditPastorals(res.data);
    } catch (error) {
      setEditPastorals([]);
      notify.error(getErrorMessage(error, 'Não foi possível carregar as pastorais da comunidade.'));
    }
  };

  const handleSavePastoral = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editRequest) return;
    if (!editPastoralId) {
      notify.warning('Escolha a pastoral responsável pela visita.');
      return;
    }
    await editLock.run(async () => {
      try {
        await api.patch(`/visitation/requests/${editRequest.id}`, { communityPastoralId: editPastoralId });
        notify.success('Pastoral responsável atualizada.');
        setEditRequest(null);
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível atualizar o pedido.'));
      }
    });
  };

  const handleStatusChange = async (row: VisitRequestRow, status: 'SCHEDULED' | 'CANCELLED') => {
    if (status === 'CANCELLED') {
      const ok = await confirmAction({
        title: `Cancelar o pedido de visita de ${personLabel(row)}?`,
        text: 'O pedido fica como Cancelado e a visita não será feita.',
        confirmLabel: 'Cancelar pedido',
        cancelLabel: 'Voltar',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await api.patch(`/visitation/requests/${row.id}`, { status });
      notify.success(status === 'CANCELLED' ? 'Pedido cancelado.' : 'Pedido marcado como agendado.');
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível atualizar o pedido.'));
    }
  };

  const handleDeleteRequest = async (row: VisitRequestRow) => {
    const ok = await confirmAction({
      title: `Excluir o pedido de visita de ${personLabel(row)}?`,
      text: 'O pedido sai de todas as listas. Use para pedido lançado por engano.',
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/visitation/requests/${row.id}`);
      notify.success('Pedido excluído.');
      if (detail?.id === row.id) setDetail(null);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir o pedido.'));
    }
  };

  // O acompanhamento não traz o membro: usa o nome que veio na lista
  const personLabel = (row: VisitRequestRow) =>
    row.personName || row.member?.fullName || requests.find((r) => r.id === row.id)?.member?.fullName || 'Pessoa';

  const visitorNames = (visit: Visit) => {
    if (visit.visitors?.length) return visit.visitors.map((m) => m.fullName).join(', ');
    return visit.visitorMemberIds ? 'Visitador não encontrado no cadastro' : '—';
  };

  const formatDate = (value: string) => new Date(value).toLocaleDateString('pt-BR');

  // Visitadores: os escolhidos sempre aparecem primeiro; os demais seguem a busca
  const visitorOptions = [
    ...visitForm.visitors,
    ...visitorResults.filter((m) => !visitForm.visitors.some((v) => v.id === m.id)),
  ];
  const toggleVisitor = (member: Member, checked: boolean) =>
    setVisitForm({
      ...visitForm,
      visitors: checked
        ? [...visitForm.visitors, member]
        : visitForm.visitors.filter((visitor) => visitor.id !== member.id),
    });

  const communityWithoutPastoral =
    !!createForm.communityId && pastoralsCommunityId === createForm.communityId && pastorals.length === 0;

  if (loading) return <div className="module-page"><div className="loading">Carregando…</div></div>;

  return (
    <div className="module-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="visitacao" /> Visitação e Enfermos</h1>
        <div className="header-actions">
          <button className="btn-primary" onClick={() => setShowCreateModal(true)}>+ Pedido de Visita</button>
        </div>
      </div>

      <div className="privacy-note">
        🔒 As anotações das visitas são restritas ao coordenador da pastoral responsável e aos visitadores designados.
        O registro do pedido exige o consentimento da pessoa visitada (ou responsável) — LGPD.
      </div>

      <div className="filters">
        <select className="filter-select" aria-label="Situação" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">Todas as situações</option>
          {Object.entries(REQUEST_STATUS).map(([value, s]) => <option key={value} value={value}>{s.label}</option>)}
        </select>
      </div>

      {loadError && (
        <ErrorState
          title="Não foi possível carregar os pedidos de visita"
          message={loadError}
          onRetry={() => {
            setLoading(true);
            void fetchData();
          }}
        />
      )}

      {!loadError && (
      <div className="table-container">
        <table className="data-table visitation-table">
          <thead>
            <tr>
              <th>Pessoa</th>
              <th>Ações</th>
              <th>Motivo</th>
              <th>Situação</th>
              <th>Solicitado em</th>
            </tr>
          </thead>
          <tbody>
            {requests.map((row) => {
              const st = REQUEST_STATUS[row.status] ?? { label: row.status, color: 'gray' };
              const isOpen = row.status === 'OPEN' || row.status === 'SCHEDULED';
              return (
                <tr key={row.id} className={selectedRowId === row.id && (detail || detailForbidden) ? 'is-selected' : undefined}>
                  <td>
                    <strong>{personLabel(row)}</strong>
                    {!row.communityPastoralId && (
                      <span className="status-badge red" style={{ marginLeft: 6 }}>Sem pastoral responsável</span>
                    )}
                  </td>
                  <td className="actions-cell">
                    {/* Sempre visível: o visitador designado também abre (a lista não diz quem é);
                        sem direito às anotações, o servidor recusa e o painel de acesso restrito aparece */}
                    <button className="btn-small" onClick={() => openDetail(row.id)}>Acompanhamento</button>
                    {isOpen && (
                      <button className="btn-small" onClick={() => openEdit(row)}>
                        {row.communityPastoralId ? 'Trocar pastoral' : 'Definir pastoral'}
                      </button>
                    )}
                    {row.status === 'OPEN' && (
                      <button className="btn-small" onClick={() => handleStatusChange(row, 'SCHEDULED')}>Marcar agendado</button>
                    )}
                    {isOpen && (
                      <button className="btn-small warning" onClick={() => handleStatusChange(row, 'CANCELLED')}>Cancelar pedido</button>
                    )}
                    <button className="btn-small danger" onClick={() => handleDeleteRequest(row)}>Excluir</button>
                  </td>
                  <td data-label="Motivo">{REASONS[row.reason] ?? row.reason}</td>
                  <td data-label="Situação"><span className={`status-badge ${st.color}`}>{st.label}</span></td>
                  <td data-label="Solicitado em">{formatDate(row.createdAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {requests.length === 0 && (
          statusFilter ? (
            <EmptyState
              title="Nenhum pedido nesta situação"
              action={{ label: 'Ver todos os pedidos', onClick: () => setStatusFilter('') }}
              compact
            />
          ) : (
            <EmptyState
              title="Nenhum pedido de visita"
              description="Quando alguém pedir a visita da pastoral (um doente, um idoso, uma pessoa sozinha), registre o pedido aqui."
              action={{ label: '+ Pedido de visita', onClick: () => setShowCreateModal(true) }}
              compact
            />
          )
        )}
      </div>
      )}

      {detailForbidden && (
        <div ref={detailPanelRef} className="detail-panel">
          <div className="privacy-note" style={{ marginBottom: 0 }} tabIndex={-1} ref={forbiddenNoteRef}>
            🔒 <strong>Acesso restrito.</strong> As anotações deste acompanhamento são visíveis apenas ao coordenador
            da pastoral responsável e aos visitadores designados. Este acesso é auditado.
          </div>
        </div>
      )}

      {detail && (
        <div ref={detailPanelRef} className="detail-panel">
          <h2 ref={detailTitleRef} tabIndex={-1}>Acompanhamento — {personLabel(detail)}</h2>
          <div className="detail-section">
            <div className="inline-form">
              <button className="btn-small success" onClick={() => setShowVisitModal(true)}>+ Registrar visita</button>
              <button className="btn-small" onClick={() => setDetail(null)}>Fechar</button>
            </div>
          </div>
          {(detail.address || detail.contactPhone) && (
            <div className="detail-section">
              {detail.address && <p><strong>Endereço:</strong> {detail.address}</p>}
              {detail.contactPhone && <p><strong>Contato:</strong> {detail.contactPhone}</p>}
            </div>
          )}
          <div className="detail-section">
            <h4>Visitas realizadas</h4>
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr><th>Data</th><th>Visitadores</th><th>Anotações (restritas)</th></tr>
                </thead>
                <tbody>
                  {detail.visits.map((visit) => (
                    <tr key={visit.id}>
                      <td>{formatCivilDate(visit.date)}</td>
                      <td>{visitorNames(visit)}</td>
                      <td>{visit.notes || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {detail.visits.length === 0 && <div className="empty-state">Nenhuma visita registrada ainda.</div>}
            </div>
          </div>
        </div>
      )}

      {showCreateModal && (
        <div className="module-modal-overlay" {...createDialog.overlayProps}>
          <div className="module-modal" {...createDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowCreateModal(false)} />
            <h2 {...createDialog.titleProps}>Novo Pedido de Visita</h2>
            <form onSubmit={handleCreate}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="visita-comunidade">Comunidade *</label>
                  <CommunitySearchSelect
                    id="visita-comunidade"
                    value={createForm.communityId}
                    onChange={(communityId) => setCreateForm({ ...createForm, communityId, communityPastoralId: '' })}
                    placeholder="Selecione a comunidade"
                    searchPlaceholder="Buscar comunidade…"
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="visita-pastoral">Pastoral responsável *</label>
                  <select
                    id="visita-pastoral"
                    required
                    disabled={!createForm.communityId || communityWithoutPastoral}
                    aria-describedby={communityWithoutPastoral ? 'visita-pastoral-erro' : undefined}
                    value={createForm.communityPastoralId}
                    onChange={(e) => setCreateForm({ ...createForm, communityPastoralId: e.target.value })}
                  >
                    <option value="">{createForm.communityId ? 'Selecione' : 'Escolha a comunidade primeiro'}</option>
                    {pastorals.map((p) => <option key={p.id} value={p.id}>{p.globalPastoral?.name ?? 'Pastoral'}</option>)}
                  </select>
                  {communityWithoutPastoral && (
                    <span id="visita-pastoral-erro" className="ui-field-error" role="alert">{NO_PASTORAL_HINT}</span>
                  )}
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="visita-membro">Membro cadastrado (se houver)</label>
                <MemberPickerSelect
                  id="visita-membro"
                  serverSearch
                  localOptions={[]}
                  value={createForm.memberId}
                  onChange={(memberId) => setCreateForm({ ...createForm, memberId })}
                  placeholder="Não é membro cadastrado"
                />
              </div>
              {!createForm.memberId && (
                <div className="form-group">
                  <label htmlFor="visita-nome">Nome da pessoa *</label>
                  <input
                    id="visita-nome"
                    type="text"
                    required={!createForm.memberId}
                    value={createForm.personName}
                    onChange={(e) => setCreateForm({ ...createForm, personName: e.target.value })}
                  />
                </div>
              )}
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="visita-motivo">Motivo *</label>
                  <select id="visita-motivo" value={createForm.reason} onChange={(e) => setCreateForm({ ...createForm, reason: e.target.value })}>
                    {Object.entries(REASONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="visita-telefone">Telefone de contato</label>
                  <input id="visita-telefone" type="text" value={createForm.contactPhone} onChange={(e) => setCreateForm({ ...createForm, contactPhone: e.target.value })} />
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="visita-endereco">Endereço</label>
                <input id="visita-endereco" type="text" value={createForm.address} onChange={(e) => setCreateForm({ ...createForm, address: e.target.value })} />
              </div>
              <label className="form-check">
                <input
                  type="checkbox"
                  checked={createForm.consentGiven}
                  onChange={(e) => setCreateForm({ ...createForm, consentGiven: e.target.checked })}
                />
                Declaro que a pessoa visitada (ou seu responsável) consentiu com o registro destes dados
                e com o acompanhamento pastoral. *
              </label>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowCreateModal(false)}>Cancelar</button>
                <SubmitButton
                  className="btn-submit"
                  busy={createLock.busy}
                  disabled={!createForm.consentGiven || communityWithoutPastoral}
                >
                  Registrar pedido
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {editRequest && (
        <div className="module-modal-overlay" {...editDialog.overlayProps}>
          <div className="module-modal" {...editDialog.dialogProps}>
            <ModalCloseButton onClick={() => setEditRequest(null)} />
            <h2 {...editDialog.titleProps}>Pastoral responsável — {personLabel(editRequest)}</h2>
            <form onSubmit={handleSavePastoral}>
              <div className="form-group">
                <label htmlFor="visita-editar-pastoral">Pastoral responsável *</label>
                <select
                  id="visita-editar-pastoral"
                  required
                  disabled={!editPastorals || editPastorals.length === 0}
                  aria-describedby={editPastorals?.length === 0 ? 'visita-editar-pastoral-erro' : undefined}
                  value={editPastoralId}
                  onChange={(e) => setEditPastoralId(e.target.value)}
                >
                  <option value="">{editPastorals ? 'Selecione' : 'Carregando…'}</option>
                  {(editPastorals ?? []).map((p) => <option key={p.id} value={p.id}>{p.globalPastoral?.name ?? 'Pastoral'}</option>)}
                </select>
                {editPastorals?.length === 0 && (
                  <span id="visita-editar-pastoral-erro" className="ui-field-error" role="alert">{NO_PASTORAL_HINT}</span>
                )}
              </div>
              <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.85rem' }}>
                A coordenação dessa pastoral passa a ver o pedido, abrir o acompanhamento e registrar a visita.
              </p>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setEditRequest(null)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={editLock.busy} disabled={!editPastorals || editPastorals.length === 0}>
                  Salvar
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showVisitModal && detail && (
        <div className="module-modal-overlay" {...visitDialog.overlayProps}>
          <div className="module-modal" {...visitDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowVisitModal(false)} />
            <h2 {...visitDialog.titleProps}>Registrar visita — {personLabel(detail)}</h2>
            <form onSubmit={handleRegisterVisit}>
              <div className="form-group">
                <label htmlFor="registro-data">Data da visita *</label>
                <DateInput id="registro-data" required value={visitForm.date} onChange={(value) => setVisitForm({ ...visitForm, date: value })} />
              </div>
              <fieldset className="form-group visitor-picker">
                <legend>
                  Visitadores
                  {visitForm.visitors.length > 0 && ` (${visitForm.visitors.length} escolhido${visitForm.visitors.length > 1 ? 's' : ''})`}
                </legend>
                <input
                  type="search"
                  placeholder="Buscar visitador pelo nome…"
                  aria-label="Buscar visitador pelo nome"
                  value={visitorSearch}
                  onChange={(e) => setVisitorSearch(e.target.value)}
                />
                <div className="checklist visitor-picker-list">
                  {visitorOptions.map((m) => (
                    <label key={m.id}>
                      <input
                        type="checkbox"
                        checked={visitForm.visitors.some((v) => v.id === m.id)}
                        onChange={(e) => toggleVisitor(m, e.target.checked)}
                      />
                      {m.fullName}
                    </label>
                  ))}
                  {visitorError && (
                    <p className="ui-field-error" role="alert" style={{ margin: 0 }}>
                      Não foi possível buscar os membros. Confira a conexão e digite de novo.
                    </p>
                  )}
                  {!visitorError && visitorOptions.length === 0 && (
                    <p style={{ color: 'var(--parish-text-muted)', margin: 0 }}>Nenhum membro encontrado com esse nome.</p>
                  )}
                </div>
                {visitorTotal > visitorResults.length && (
                  <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.85rem', margin: '0.35rem 0 0' }}>
                    Mostrando {visitorResults.length} de {visitorTotal} — digite o nome para refinar.
                  </p>
                )}
              </fieldset>
              <div className="form-group">
                <label htmlFor="registro-anotacoes">Anotações (visíveis só à pastoral)</label>
                <textarea id="registro-anotacoes" rows={4} value={visitForm.notes} onChange={(e) => setVisitForm({ ...visitForm, notes: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowVisitModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={visitLock.busy}>Registrar</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default VisitationPage;
