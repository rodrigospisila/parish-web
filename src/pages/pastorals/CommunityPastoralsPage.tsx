import React, { useState, useEffect } from 'react';
import TitleIcon from '../../components/TitleIcon';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { useCoordinatedPastoralIds } from '../../hooks/useCoordinatedPastoralIds';
import { useAuth } from '../../contexts/AuthContext';
import { notify } from '../../services/notification.service';
import { getErrorMessage } from '../../services/api';
import { initials } from '../../components/SaintAvatar';
import { DateInput } from '../../components/DateInput';
import { formatCivilDate } from '../../utils/dateFormat';
import {
  useDialog,
  ModalCloseButton,
  useSubmitLock,
  SubmitButton,
  confirmAction,
  ErrorState,
  CommunitySearchSelect,
} from '../../components/ui';
import './PastoralsPage.css';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';

interface GlobalPastoral {
  id: string;
  name: string;
  colorHex?: string;
  status?: string;
}

interface Parish {
  id: string;
  name: string;
}

interface Community {
  id: string;
  name: string;
  parish?: Parish;
}

interface CommunityPastoral {
  id: string;
  description?: string;
  mission?: string;
  photoUrl?: string;
  notes?: string;
  foundedAt?: string;
  status: string;
  scheduleCouplesTogether?: boolean;
  scheduleByGroup?: boolean;
  globalPastoral: GlobalPastoral;
  community: Community;
  members: any[];
  subGroups: any[];
  /** Pedidos "quero participar" aguardando decisão */
  _count?: { joinRequests?: number };
}

const CommunityPastoralsPage: React.FC = () => {
  const navigate = useNavigate();
  const { user: currentUser } = useAuth();
  const coordinatedIds = useCoordinatedPastoralIds();
  const [pastorals, setPastorals] = useState<CommunityPastoral[]>([]);
  const [globalPastorals, setGlobalPastorals] = useState<GlobalPastoral[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingPastoral, setEditingPastoral] = useState<CommunityPastoral | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterCommunity, setFilterCommunity] = useState('');

  const [formData, setFormData] = useState({
    globalPastoralId: '',
    communityId: '',
    description: '',
    mission: '',
    photoUrl: '',
    notes: '',
    foundedAt: '',
    status: 'ACTIVE',
    scheduleCouplesTogether: false,
    scheduleByGroup: false,
  });
  // Formulário como foi aberto: com alteração, clicar fora não fecha e o Esc pergunta
  const [formSnapshot, setFormSnapshot] = useState('');
  const salvar = useSubmitLock();

  const closeModal = () => {
    setShowModal(false);
    resetForm();
  };
  const dialog = useDialog({
    open: showModal,
    onClose: closeModal,
    isDirty: showModal && JSON.stringify(formData) !== formSnapshot,
  });

  // Verificar se o usuário pode gerenciar pastorais
  const canManagePastorals = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR', 'PASTORAL_COORDINATOR'].includes(currentUser?.role || '');

  // Coordenador de pastoral só gere membros, grupos e agenda das pastorais que coordena;
  // criar, editar e excluir a pastoral fica com a coordenação da comunidade
  const canEditPastorals = canManagePastorals && currentUser?.role !== 'PASTORAL_COORDINATOR';
  // Quem cuida de uma comunidade só não precisa escolher comunidade no filtro
  const showCommunityFilter =
    currentUser?.role !== 'PASTORAL_COORDINATOR' && currentUser?.role !== 'COMMUNITY_COORDINATOR';

  // Filtrar pastorais disponíveis baseado no role
  const scopedPastorals = pastorals.filter((pastoral) => {
    if (currentUser?.role === 'PASTORAL_COORDINATOR') {
      // Só as que coordena: participar não dá gestão no backend
      return !!coordinatedIds?.has(pastoral.id);
    }
    if (currentUser?.role === 'COMMUNITY_COORDINATOR') {
      return pastoral.community.id === currentUser.communityId;
    }
    return true;
  });

  useEffect(() => {
    fetchData();
  }, [filterCommunity]);

  // Pastorais que a comunidade escolhida no cadastro já tem: aparecem desabilitadas
  // no select (antes o erro "já existe" só vinha depois de salvar)
  const [takenGlobalIds, setTakenGlobalIds] = useState<Set<string>>(new Set());
  const newPastoralCommunityId = showModal && !editingPastoral ? formData.communityId : '';
  useEffect(() => {
    if (!newPastoralCommunityId) {
      setTakenGlobalIds(new Set());
      return;
    }
    let active = true;
    axios
      .get(`${API_URL}/pastorals/community`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
        params: { communityId: newPastoralCommunityId },
      })
      .then((res) => {
        if (active) setTakenGlobalIds(new Set((res.data as CommunityPastoral[]).map((p) => p.globalPastoral.id)));
      })
      // Sem a lista, o servidor continua barrando a repetida ao salvar
      .catch(() => {
        if (active) setTakenGlobalIds(new Set());
      });
    return () => {
      active = false;
    };
  }, [newPastoralCommunityId]);

  const fetchData = async () => {
    try {
      const token = localStorage.getItem('token');
      const headers = { Authorization: `Bearer ${token}` };

      const [pastoralsRes, globalRes] = await Promise.all([
        axios.get(
          `${API_URL}/pastorals/community${filterCommunity ? `?communityId=${filterCommunity}` : ''}`,
          { headers }
        ),
        axios.get(`${API_URL}/pastorals/global`, { headers }),
      ]);

      setPastorals(pastoralsRes.data);
      setGlobalPastorals(globalRes.data);
      setLoadError('');
    } catch (error) {
      // Sem a lista, a tela mostra o erro com "Tentar de novo" em vez de "nenhuma pastoral"
      setLoadError(getErrorMessage(error, 'Não foi possível carregar as pastorais.'));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!canEditPastorals) {
      notify.error('Você não tem permissão para gerenciar pastorais');
      return;
    }
    if (!formData.communityId) {
      notify.warning('Escolha a comunidade da pastoral.');
      return;
    }

    await salvar.run(async () => {
      try {
        const token = localStorage.getItem('token');
        const url = editingPastoral
          ? `${API_URL}/pastorals/community/${editingPastoral.id}`
          : `${API_URL}/pastorals/community`;

        const method = editingPastoral ? 'patch' : 'post';

        // Campos opcionais vazios viram null (o backend rejeita '' em foundedAt;
        // null passa no @IsOptional e limpa o campo na edição)
        const payload = {
          globalPastoralId: formData.globalPastoralId,
          communityId: formData.communityId,
          status: formData.status,
          description: formData.description.trim() || null,
          mission: formData.mission.trim() || null,
          photoUrl: formData.photoUrl.trim() || null,
          notes: formData.notes.trim() || null,
          foundedAt: formData.foundedAt || null,
          scheduleCouplesTogether: formData.scheduleCouplesTogether,
          scheduleByGroup: formData.scheduleByGroup,
        };

        await axios[method](url, payload, {
          headers: { Authorization: `Bearer ${token}` },
        });

        notify.success(editingPastoral ? 'Pastoral atualizada.' : 'Pastoral criada.');
        setShowModal(false);
        resetForm();
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar a pastoral.'));
      }
    });
  };

  const handleEdit = (pastoral: CommunityPastoral) => {
    setEditingPastoral(pastoral);
    const loaded = {
      globalPastoralId: pastoral.globalPastoral.id,
      communityId: pastoral.community.id,
      description: pastoral.description || '',
      mission: pastoral.mission || '',
      photoUrl: pastoral.photoUrl || '',
      notes: pastoral.notes || '',
      foundedAt: pastoral.foundedAt ? pastoral.foundedAt.split('T')[0] : '',
      status: pastoral.status,
      scheduleCouplesTogether: pastoral.scheduleCouplesTogether ?? false,
      scheduleByGroup: pastoral.scheduleByGroup ?? false,
    };
    setFormData(loaded);
    setFormSnapshot(JSON.stringify(loaded));
    setShowModal(true);
  };

  const handleDelete = async (pastoral: CommunityPastoral) => {
    const confirmed = await confirmAction({
      title: `Excluir a ${pastoral.globalPastoral.name} da comunidade ${pastoral.community.name}?`,
      text:
        'A pastoral sai das listas, das escalas e do aplicativo desta comunidade. ' +
        'Se for cadastrada de novo, a equipe volta junto. Para só pausar, edite e marque como Inativa.',
      confirmLabel: 'Excluir pastoral',
      danger: true,
    });
    if (!confirmed) return;

    try {
      const token = localStorage.getItem('token');
      await axios.delete(`${API_URL}/pastorals/community/${pastoral.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      notify.success('Pastoral excluída.');
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir a pastoral.'));
    }
  };

  const resetForm = () => {
    const empty = {
      globalPastoralId: '',
      communityId: '',
      description: '',
      mission: '',
      photoUrl: '',
      notes: '',
      foundedAt: '',
      status: 'ACTIVE',
      scheduleCouplesTogether: false,
      scheduleByGroup: false,
    };
    setFormData(empty);
    setFormSnapshot(JSON.stringify(empty));
    setEditingPastoral(null);
  };

  const filteredPastorals = scopedPastorals.filter((p) =>
    p.globalPastoral.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
    p.community.name.toLowerCase().includes(searchTerm.toLowerCase())
  );

  if (loading) return <div className="loading">Carregando…</div>;

  if (!canManagePastorals) {
    return (
      <div className="pastorals-page">
        <div style={{ padding: '2rem', textAlign: 'center' }}>
          <h2 style={{ color: 'var(--parish-danger)' }}>Acesso negado</h2>
          <p>Você não tem permissão para acessar esta página.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="pastorals-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="pastoral" /> Pastorais comunitárias</h1>
        <p>Gestão de pastorais nas comunidades</p>
      </div>

      <div className="actions-bar">
        <input
          type="text"
          placeholder="Buscar pastoral ou comunidade…"
          aria-label="Buscar pastoral ou comunidade"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="search-input"
        />
        {showCommunityFilter && (
          <div className="pastorals-community-filter">
            <CommunitySearchSelect
              value={filterCommunity}
              onChange={(id) => setFilterCommunity(id)}
              placeholder="Todas as comunidades"
              allOption
              searchPlaceholder="Buscar comunidade…"
              ariaLabel="Filtrar por comunidade"
            />
          </div>
        )}
        {canEditPastorals && (
          <button
            onClick={() => {
              resetForm();
              setShowModal(true);
            }}
            className="btn-primary"
          >
            + Nova pastoral
          </button>
        )}
      </div>

      {!canEditPastorals && (
        <p className="pastorals-scope-note">
          Aqui aparecem as pastorais que você coordena. Para criar, editar ou excluir uma pastoral,
          fale com a coordenação da comunidade.
        </p>
      )}

      {loadError && (
        <ErrorState
          title="Não foi possível carregar as pastorais"
          message={loadError}
          onRetry={() => {
            setLoading(true);
            void fetchData();
          }}
        />
      )}

      <div className="pastorals-grid">
        {filteredPastorals.map((pastoral) => (
          <div
            key={pastoral.id}
            className="entity-card"
            style={{ borderLeft: `4px solid ${pastoral.globalPastoral.colorHex || '#075AA9'}` }}
          >
            <div className="entity-card-header">
              <div className="entity-monogram" style={{ background: pastoral.globalPastoral.colorHex || '#075AA9' }}>
                {initials(pastoral.globalPastoral.name)}
              </div>
              <div className="entity-heading">
                <h3 className="entity-title">{pastoral.globalPastoral.name}</h3>
                <div className="entity-chips">
                  <span className="entity-chip soft-blue">{pastoral.community.name}</span>
                  <span className={`status-badge ${pastoral.status === 'ACTIVE' ? 'green' : 'gray'}`}>
                    {pastoral.status === 'ACTIVE' ? 'Ativa' : 'Inativa'}
                  </span>
                  {(pastoral._count?.joinRequests ?? 0) > 0 && (
                    <span
                      title="Pedidos “quero participar” aguardando — aprove ou recuse nos detalhes"
                      style={{
                        fontSize: '0.72rem', fontWeight: 700, borderRadius: '999px',
                        padding: '0.18rem 0.55rem', background: '#fffbeb',
                        border: '1px solid #fde68a', color: '#92400e', whiteSpace: 'nowrap',
                      }}
                    >
                      🙋 {pastoral._count!.joinRequests} pedido{(pastoral._count!.joinRequests ?? 0) > 1 ? 's' : ''}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="entity-card-body">
              <div className="entity-field">
                <span className="entity-field-label">Membros</span>
                <span className="entity-field-value">{pastoral.members.length}</span>
              </div>
              {pastoral.subGroups.length > 0 && (
                <div className="entity-field">
                  <span className="entity-field-label">Grupos</span>
                  <span className="entity-field-value">{pastoral.subGroups.length}</span>
                </div>
              )}
              {pastoral.foundedAt && (
                <div className="entity-field">
                  <span className="entity-field-label">Fundada em</span>
                  <span className="entity-field-value">{formatCivilDate(pastoral.foundedAt)}</span>
                </div>
              )}
              {pastoral.description && (
                <p style={{ margin: '0.5rem 0 0 0', color: '#5a6a7a', fontSize: '0.9rem' }}>{pastoral.description}</p>
              )}
            </div>

            <div className="entity-card-footer">
              <button onClick={() => navigate(`/admin/pastorals/community/${pastoral.id}`)} className="entity-btn accent">
                Ver detalhes
              </button>
              {canEditPastorals && (
                <>
                  <button onClick={() => handleEdit(pastoral)} className="entity-btn primary">
                    Editar
                  </button>
                  <button onClick={() => handleDelete(pastoral)} className="entity-btn danger">
                    Excluir
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>

      {!loadError && filteredPastorals.length === 0 && (
        <div className="empty-state">
          <p>Nenhuma pastoral encontrada.</p>
        </div>
      )}

      {showModal && (
        <div className="modal-overlay" {...dialog.overlayProps}>
          <div className="modal-content" {...dialog.dialogProps}>
            <ModalCloseButton onClick={closeModal} />
            <h2 {...dialog.titleProps}>{editingPastoral ? 'Editar pastoral' : 'Nova pastoral'}</h2>

            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label htmlFor="pastoral-global">Pastoral *</label>
                <select
                  id="pastoral-global"
                  value={formData.globalPastoralId}
                  onChange={(e) => setFormData({ ...formData, globalPastoralId: e.target.value })}
                  required
                  disabled={!!editingPastoral}
                  aria-describedby={editingPastoral ? undefined : 'pastoral-global-ajuda'}
                >
                  <option value="">Selecione…</option>
                  {/* Só o catálogo ativo entra em pastoral nova; na edição a atual continua aparecendo */}
                  {globalPastorals
                    .filter((gp) => gp.status === 'ACTIVE' || gp.id === formData.globalPastoralId)
                    .map((gp) => {
                      const taken = !editingPastoral && takenGlobalIds.has(gp.id);
                      return (
                        <option key={gp.id} value={gp.id} disabled={taken}>
                          {taken ? `${gp.name} (já cadastrada)` : gp.name}
                        </option>
                      );
                    })}
                </select>
                {!editingPastoral && (
                  <small id="pastoral-global-ajuda" style={{ display: 'block', color: 'var(--parish-text-muted)', marginTop: 4 }}>
                    {/* Nova aba: navegar aqui desmontaria o modal e perderia o que já foi digitado */}
                    Não encontrou a pastoral? Fale com o{' '}
                    <a href="/suporte" target="_blank" rel="noopener noreferrer">
                      suporte do Parish<span className="sr-only"> (abre em nova aba)</span>
                    </a>{' '}
                    para incluí-la no catálogo.
                  </small>
                )}
              </div>

              <div className="form-group">
                <label htmlFor="pastoral-comunidade">Comunidade *</label>
                {editingPastoral ? (
                  <input
                    id="pastoral-comunidade"
                    type="text"
                    value={editingPastoral.community.name}
                    readOnly
                    disabled
                  />
                ) : (
                  <CommunitySearchSelect
                    id="pastoral-comunidade"
                    value={formData.communityId}
                    onChange={(id) => setFormData({ ...formData, communityId: id })}
                    placeholder="Selecione a comunidade"
                    searchPlaceholder="Buscar comunidade…"
                  />
                )}
              </div>

              <div className="form-group">
                <label htmlFor="pastoral-descricao">Descrição</label>
                <textarea
                  id="pastoral-descricao"
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  rows={3}
                />
              </div>

              <div className="form-group">
                <label htmlFor="pastoral-missao">Missão</label>
                <textarea
                  id="pastoral-missao"
                  value={formData.mission}
                  onChange={(e) => setFormData({ ...formData, mission: e.target.value })}
                  rows={3}
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="pastoral-fundacao">Data de fundação</label>
                  <DateInput
                    id="pastoral-fundacao"
                    value={formData.foundedAt}
                    onChange={(value) => setFormData({ ...formData, foundedAt: value })}
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="pastoral-status">Situação</label>
                  <select
                    id="pastoral-status"
                    value={formData.status}
                    onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                  >
                    <option value="ACTIVE">Ativa</option>
                    <option value="INACTIVE">Inativa</option>
                  </select>
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="pastoral-observacoes">Observações</label>
                <textarea
                  id="pastoral-observacoes"
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  rows={2}
                />
              </div>

              <div className="form-group" style={{ background: '#eaf4ff', border: '1px solid #b6d4fe', borderRadius: 10, padding: '10px 12px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, margin: 0, cursor: 'pointer', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={formData.scheduleCouplesTogether}
                    onChange={(e) => setFormData({ ...formData, scheduleCouplesTogether: e.target.checked })}
                    style={{ width: 18, height: 18 }}
                  />
                  💍 Casais servem juntos
                </label>
                <small style={{ display: 'block', color: '#52606d', marginTop: 4, marginLeft: 28 }}>
                  O rodízio/preenchimento automático tenta escalar o cônjuge na mesma escala (quando houver vaga).
                  Os cônjuges são vinculados no cadastro de membros.
                </small>
              </div>

              <div className="form-group" style={{ background: '#fdf6e9', border: '1px solid #f2dcae', borderRadius: 10, padding: '10px 12px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, margin: 0, cursor: 'pointer', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={formData.scheduleByGroup}
                    onChange={(e) => setFormData({ ...formData, scheduleByGroup: e.target.checked })}
                    style={{ width: 18, height: 18 }}
                  />
                  🎵 Escala por grupos/equipes
                </label>
                <small style={{ display: 'block', color: '#52606d', marginTop: 4, marginLeft: 28 }}>
                  As escalas desta pastoral escalam GRUPOS inteiros (ex.: bandas, corais) em vez de pessoas — as
                  vagas passam a contar grupos. Os grupos são cadastrados no detalhe da pastoral.
                </small>
              </div>

              <div className="form-actions ui-modal-footer">
                <button type="button" onClick={closeModal} className="btn-secondary">
                  Cancelar
                </button>
                <SubmitButton className="btn-primary" busy={salvar.busy}>
                  {editingPastoral ? 'Salvar' : 'Cadastrar'}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default CommunityPastoralsPage;
