import React, { useState, useEffect, useCallback, useRef } from 'react';
import TitleIcon from '../../components/TitleIcon';
import { DateInput } from '../../components/DateInput';
import MemberPickerSelect from '../../components/team/MemberPickerSelect';
import { CommunitySearchSelect, ErrorState, ModalCloseButton, SubmitButton, useDialog, useSubmitLock } from '../../components/ui';
import { isPagedResponse } from '../../utils/useDebouncedValue';
import api, { getErrorMessage } from '../../services/api';
import { notify, confirm } from '../../services/notification.service';
import './ModulePages.css';

interface PlanSummary {
  id: string;
  title: string;
  year: number;
  status: string;
  communityId?: string | null;
  /** Servidor atual manda o nome junto; o antigo, só o id */
  community?: { id: string; name: string } | null;
}

interface Goal {
  id: string;
  description: string;
  indicator?: string | null;
  targetValue?: string | null;
  currentValue?: string | null;
}

interface Action {
  id: string;
  title: string;
  status: string;
  dueDate?: string | null;
  resultNotes?: string | null;
  responsibleMember?: { id: string; fullName: string } | null;
}

interface Objective {
  id: string;
  description: string;
  goals: Goal[];
  actions: Action[];
  _count?: { events: number };
}

interface PlanDetail extends PlanSummary {
  objectives: Objective[];
}

interface Community {
  id: string;
  name: string;
}

const PLAN_STATUS: Record<string, { label: string; color: string }> = {
  DRAFT: { label: 'Rascunho', color: 'gray' },
  ACTIVE: { label: 'Ativo', color: 'green' },
  COMPLETED: { label: 'Concluído', color: 'blue' },
  ARCHIVED: { label: 'Arquivado', color: 'yellow' },
};

const ACTION_STATUS: Record<string, { label: string; color: string }> = {
  PLANNED: { label: 'Planejada', color: 'gray' },
  IN_PROGRESS: { label: 'Em andamento', color: 'blue' },
  DONE: { label: 'Concluída', color: 'green' },
  CANCELLED: { label: 'Cancelada', color: 'red' },
};

const PlanningPage: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Nome das comunidades para a "Abrangência" quando o plano não traz o nome
  // (servidor antigo): a primeira página do escopo mais a escolhida no formulário
  const [communityNames, setCommunityNames] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<PlanDetail | null>(null);
  // O painel do plano abre abaixo da grade: rola até ele ao abrir outro plano
  const panelRef = useRef<HTMLDivElement>(null);
  const openPlanId = plan?.id;
  useEffect(() => {
    if (openPlanId) panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [openPlanId]);

  const [showPlanModal, setShowPlanModal] = useState(false);
  const [planForm, setPlanForm] = useState({ title: '', year: new Date().getFullYear(), communityId: '' });

  const [objectiveText, setObjectiveText] = useState('');

  const [goalModalObjective, setGoalModalObjective] = useState<Objective | null>(null);
  const [goalForm, setGoalForm] = useState({ description: '', indicator: '', targetValue: '' });

  const [actionModalObjective, setActionModalObjective] = useState<Objective | null>(null);
  const [actionForm, setActionForm] = useState({ title: '', dueDate: '', responsibleMemberId: '' });

  const salvarPlano = useSubmitLock();
  const salvarObjetivo = useSubmitLock();
  const salvarMeta = useSubmitLock();
  const salvarAcao = useSubmitLock();

  const planDialog = useDialog({
    open: showPlanModal,
    onClose: () => setShowPlanModal(false),
    isDirty: !!planForm.title.trim() || !!planForm.communityId,
  });
  const goalDialog = useDialog({
    open: !!goalModalObjective,
    onClose: () => setGoalModalObjective(null),
    isDirty: !!(goalForm.description || goalForm.indicator || goalForm.targetValue),
  });
  const actionDialog = useDialog({
    open: !!actionModalObjective,
    onClose: () => setActionModalObjective(null),
    isDirty: !!(actionForm.title || actionForm.dueDate || actionForm.responsibleMemberId),
  });

  const fetchData = useCallback(async () => {
    try {
      // Membros não vêm mais aqui: o responsável é escolhido pela busca (MemberPickerSelect)
      const res = await api.get('/planning/plans');
      setPlans(res.data);
      setLoadError(null);
    } catch (error) {
      setLoadError(getErrorMessage(error, 'Não foi possível carregar os planos pastorais'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    api
      .get('/communities', { params: { page: 1, pageSize: 100 } })
      .then(({ data }) => {
        const list: Community[] = isPagedResponse<Community>(data) ? data.items : Array.isArray(data) ? data : [];
        setCommunityNames((names) => ({ ...Object.fromEntries(list.map((c) => [c.id, c.name])), ...names }));
      })
      .catch(() => undefined);
  }, []);

  const openPlan = async (id: string) => {
    try {
      const res = await api.get(`/planning/plans/${id}`);
      setPlan(res.data);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao carregar o plano'));
    }
  };

  const refreshPlan = async () => {
    if (plan) await openPlan(plan.id);
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    await salvarPlano.run(async () => {
      try {
        const res = await api.post('/planning/plans', {
          title: planForm.title,
          year: Number(planForm.year),
          communityId: planForm.communityId || undefined,
        });
        notify.success('Plano criado!');
        setShowPlanModal(false);
        setPlanForm({ title: '', year: new Date().getFullYear(), communityId: '' });
        await fetchData();
        openPlan(res.data.id);
      } catch (error) {
        notify.error(getErrorMessage(error, 'Erro ao criar plano'));
      }
    });
  };

  const handlePlanStatus = async (status: string) => {
    if (!plan) return;
    try {
      await api.patch(`/planning/plans/${plan.id}/status`, { status });
      notify.success('Status do plano atualizado!');
      refreshPlan();
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao atualizar status'));
    }
  };

  const handleAddObjective = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!plan || !objectiveText.trim()) return;
    await salvarObjetivo.run(async () => {
      try {
        await api.post(`/planning/plans/${plan.id}/objectives`, { description: objectiveText.trim() });
        notify.success('Objetivo adicionado!');
        setObjectiveText('');
        await refreshPlan();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Erro ao adicionar objetivo'));
      }
    });
  };

  const handleAddGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalModalObjective) return;
    await salvarMeta.run(async () => {
      try {
        await api.post(`/planning/objectives/${goalModalObjective.id}/goals`, {
          description: goalForm.description,
          indicator: goalForm.indicator || undefined,
          targetValue: goalForm.targetValue || undefined,
        });
        notify.success('Meta adicionada!');
        setGoalModalObjective(null);
        setGoalForm({ description: '', indicator: '', targetValue: '' });
        refreshPlan();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Erro ao adicionar meta'));
      }
    });
  };

  const handleGoalProgress = async (goal: Goal) => {
    const value = await confirm.withInput('Atualizar progresso', `Meta: ${goal.description}`, goal.currentValue ?? '');
    if (value === null) return;
    try {
      await api.patch(`/planning/goals/${goal.id}/progress`, { currentValue: value });
      notify.success('Progresso atualizado!');
      refreshPlan();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao atualizar progresso'));
    }
  };

  const handleAddAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionModalObjective) return;
    await salvarAcao.run(async () => {
      try {
        await api.post(`/planning/objectives/${actionModalObjective.id}/actions`, {
          title: actionForm.title,
          // Dia civil 'AAAA-MM-DD': o servidor grava às 12:00Z (sem virar a véspera no Brasil)
          dueDate: actionForm.dueDate || undefined,
          responsibleMemberId: actionForm.responsibleMemberId || undefined,
        });
        notify.success('Ação adicionada!');
        setActionModalObjective(null);
        setActionForm({ title: '', dueDate: '', responsibleMemberId: '' });
        refreshPlan();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Erro ao adicionar ação'));
      }
    });
  };

  const handleActionStatus = async (actionId: string, status: string) => {
    try {
      await api.patch(`/planning/actions/${actionId}`, { status });
      notify.success('Ação atualizada!');
      refreshPlan();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao atualizar ação'));
    }
  };

  // Prazo é dia civil (gravado às 00:00Z nas ações antigas, 12:00Z nas novas): lido em UTC
  const formatDate = (value?: string | null) =>
    value ? new Date(value).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '—';

  if (loading) return <div className="module-page"><div className="loading">Carregando...</div></div>;

  return (
    <div className="module-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="planejamento" /> Planejamento Pastoral</h1>
        <div className="header-actions">
          <button className="btn-primary" onClick={() => setShowPlanModal(true)}>+ Novo Plano</button>
        </div>
      </div>

      <div className="module-grid">
        {plans.map((p) => {
          const st = PLAN_STATUS[p.status] ?? { label: p.status, color: 'gray' };
          return (
            <div key={p.id} className="module-card">
              <h3>{p.title}</h3>
              <p><strong>Ano:</strong> {p.year} · <span className={`status-badge ${st.color}`}>{st.label}</span></p>
              <p><strong>Abrangência:</strong> {p.communityId ? p.community?.name ?? communityNames[p.communityId] ?? 'Comunidade' : 'Paróquia inteira'}</p>
              <div className="card-footer">
                <button className="btn-small" onClick={() => openPlan(p.id)}>Abrir plano</button>
              </div>
            </div>
          );
        })}
      </div>
      {loadError && plans.length === 0 ? (
        <ErrorState message={loadError} onRetry={() => void fetchData()} />
      ) : (
        plans.length === 0 && <div className="empty-state">Nenhum plano pastoral. Crie o plano do ano para organizar objetivos, metas e ações.</div>
      )}

      {plan && (
        <div ref={panelRef} className="detail-panel">
          <h2>{plan.title} · {plan.year}</h2>
          <div className="detail-section">
            <div className="inline-form">
              <select className="filter-select" aria-label="Situação do plano" value={plan.status} onChange={(e) => handlePlanStatus(e.target.value)}>
                {Object.entries(PLAN_STATUS).map(([value, s]) => <option key={value} value={value}>{s.label}</option>)}
              </select>
              <button className="btn-small" onClick={() => setPlan(null)}>Fechar</button>
            </div>
          </div>

          <div className="detail-section">
            <h4>Adicionar objetivo</h4>
            <form className="inline-form" onSubmit={handleAddObjective}>
              <input
                type="text"
                style={{ flex: 1, minWidth: 260 }}
                placeholder="Ex.: Fortalecer a pastoral familiar"
                aria-label="Novo objetivo"
                value={objectiveText}
                onChange={(e) => setObjectiveText(e.target.value)}
              />
              <SubmitButton className="btn-small success" busy={salvarObjetivo.busy} busyLabel="Adicionando…">
                Adicionar
              </SubmitButton>
            </form>
          </div>

          {plan.objectives.map((objective, index) => (
            <div key={objective.id} className="detail-section" style={{ border: '1px solid #eee', borderRadius: 10, padding: '1rem' }}>
              <h4>Objetivo {index + 1}: {objective.description}</h4>
              <div className="inline-form" style={{ marginBottom: '0.75rem' }}>
                <button className="btn-small" onClick={() => setGoalModalObjective(objective)}>+ Meta</button>
                <button className="btn-small" onClick={() => setActionModalObjective(objective)}>+ Ação</button>
                {objective._count && objective._count.events > 0 && (
                  <span className="status-badge blue">{objective._count.events} evento(s) vinculado(s)</span>
                )}
              </div>

              {objective.goals.length > 0 && (
                <div className="table-container" style={{ marginBottom: '0.75rem' }}>
                  <table className="data-table">
                    <thead>
                      <tr><th>Meta</th><th>Indicador</th><th>Alvo</th><th>Atual</th><th></th></tr>
                    </thead>
                    <tbody>
                      {objective.goals.map((goal) => (
                        <tr key={goal.id}>
                          <td>{goal.description}</td>
                          <td>{goal.indicator || '—'}</td>
                          <td>{goal.targetValue || '—'}</td>
                          <td>{goal.currentValue || '—'}</td>
                          <td><button className="btn-small" onClick={() => handleGoalProgress(goal)}>Atualizar progresso</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {objective.actions.length > 0 && (
                <div className="table-container">
                  <table className="data-table">
                    <thead>
                      <tr><th>Ação</th><th>Responsável</th><th>Prazo</th><th>Status</th></tr>
                    </thead>
                    <tbody>
                      {objective.actions.map((action) => (
                        <tr key={action.id}>
                          <td>{action.title}</td>
                          <td>{action.responsibleMember?.fullName ?? '—'}</td>
                          <td>{formatDate(action.dueDate)}</td>
                          <td>
                            <select
                              className="filter-select"
                              aria-label={`Situação da ação ${action.title}`}
                              style={{ minWidth: 150, padding: '0.3rem 0.4rem', fontSize: '0.85rem' }}
                              value={action.status}
                              onChange={(e) => handleActionStatus(action.id, e.target.value)}
                            >
                              {Object.entries(ACTION_STATUS).map(([value, s]) => <option key={value} value={value}>{s.label}</option>)}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {objective.goals.length === 0 && objective.actions.length === 0 && (
                <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.9rem' }}>Sem metas ou ações ainda.</p>
              )}
            </div>
          ))}
          {plan.objectives.length === 0 && <div className="empty-state">Nenhum objetivo cadastrado neste plano.</div>}
        </div>
      )}

      {showPlanModal && (
        <div className="module-modal-overlay" {...planDialog.overlayProps}>
          <div className="module-modal" {...planDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowPlanModal(false)} />
            <h2 {...planDialog.titleProps}>Novo Plano Pastoral</h2>
            <form onSubmit={handleCreatePlan}>
              <div className="form-group">
                <label htmlFor="plano-titulo">Título *</label>
                <input id="plano-titulo" type="text" required value={planForm.title} onChange={(e) => setPlanForm({ ...planForm, title: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="plano-ano">Ano *</label>
                  <input id="plano-ano" type="number" required value={planForm.year} onChange={(e) => setPlanForm({ ...planForm, year: Number(e.target.value) })} />
                </div>
                <div className="form-group">
                  <label htmlFor="plano-comunidade">Comunidade (opcional)</label>
                  <CommunitySearchSelect
                    id="plano-comunidade"
                    value={planForm.communityId}
                    onChange={(communityId, community) => {
                      setPlanForm({ ...planForm, communityId });
                      if (community) setCommunityNames((names) => ({ ...names, [community.id]: community.name }));
                    }}
                    placeholder="Paróquia inteira"
                    allOption
                    searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                    selectedLabel={communityNames[planForm.communityId]}
                  />
                </div>
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowPlanModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={salvarPlano.busy}>Criar</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {goalModalObjective && (
        <div className="module-modal-overlay" {...goalDialog.overlayProps}>
          <div className="module-modal" {...goalDialog.dialogProps}>
            <ModalCloseButton onClick={() => setGoalModalObjective(null)} />
            <h2 {...goalDialog.titleProps}>Nova meta</h2>
            <p style={{ color: '#666', marginTop: '-0.75rem', marginBottom: '1rem' }}>{goalModalObjective.description}</p>
            <form onSubmit={handleAddGoal}>
              <div className="form-group">
                <label htmlFor="meta-descricao">Descrição *</label>
                <input id="meta-descricao" type="text" required value={goalForm.description} onChange={(e) => setGoalForm({ ...goalForm, description: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="meta-indicador">Indicador</label>
                  <input id="meta-indicador" type="text" placeholder="Ex.: nº de famílias visitadas" value={goalForm.indicator} onChange={(e) => setGoalForm({ ...goalForm, indicator: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="meta-alvo">Valor alvo</label>
                  <input id="meta-alvo" type="text" placeholder="Ex.: 50" value={goalForm.targetValue} onChange={(e) => setGoalForm({ ...goalForm, targetValue: e.target.value })} />
                </div>
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setGoalModalObjective(null)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={salvarMeta.busy}>Adicionar</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {actionModalObjective && (
        <div className="module-modal-overlay" {...actionDialog.overlayProps}>
          <div className="module-modal" {...actionDialog.dialogProps}>
            <ModalCloseButton onClick={() => setActionModalObjective(null)} />
            <h2 {...actionDialog.titleProps}>Nova ação</h2>
            <p style={{ color: '#666', marginTop: '-0.75rem', marginBottom: '1rem' }}>{actionModalObjective.description}</p>
            <form onSubmit={handleAddAction}>
              <div className="form-group">
                <label htmlFor="acao-titulo">Título *</label>
                <input id="acao-titulo" type="text" required value={actionForm.title} onChange={(e) => setActionForm({ ...actionForm, title: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="acao-prazo">Prazo</label>
                  <DateInput id="acao-prazo" value={actionForm.dueDate} onChange={(value) => setActionForm({ ...actionForm, dueDate: value })} />
                </div>
                <div className="form-group">
                  <label>Responsável</label>
                  <MemberPickerSelect
                    serverSearch
                    localOptions={[]}
                    value={actionForm.responsibleMemberId}
                    onChange={(responsibleMemberId) => setActionForm({ ...actionForm, responsibleMemberId })}
                    placeholder="Sem responsável"
                    communityId={plan?.communityId ?? undefined}
                  />
                </div>
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setActionModalObjective(null)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={salvarAcao.busy}>Adicionar</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default PlanningPage;
