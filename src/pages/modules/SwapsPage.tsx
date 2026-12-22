import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import TitleIcon from '../../components/TitleIcon';
import api, { getErrorMessage } from '../../services/api';
import { notify, confirm } from '../../services/notification.service';
import { useAuth } from '../../contexts/AuthContext';
import { useCoordinatedPastoralIds } from '../../hooks/useCoordinatedPastoralIds';
import { useDialog, ModalCloseButton, useSubmitLock, SubmitButton } from '../../components/ui';
import './ModulePages.css';
import './SwapsPage.css';

/**
 * Escala da agenda fixa/avulsa grava `date` só com o dia (00:00Z) e a hora em
 * `startTime`; escala de evento grava o instante real. `isStandalone`, quando
 * vem, decide; sem ele, meia-noite UTC indica a primeira forma.
 */
interface ScheduleWhen {
  date: string;
  startTime?: string | null;
  isStandalone?: boolean;
}

interface SwapRow {
  id: string;
  status: string;
  message?: string | null;
  createdAt: string;
  requesterName?: string | null;
  /** Convidado (troca direcionada); null = troca ABERTA à pastoral */
  targetId?: string | null;
  targetName?: string | null;
  assignment?: {
    role: string;
    communityPastoralId?: string | null;
    schedule?: ({ id: string; title: string } & ScheduleWhen) | null;
  } | null;
}

interface MyAssignment {
  id: string;
  role: string;
  status: string;
  /** Já existe pedido de troca pendente desta atribuição (API nova) */
  hasPendingSwap?: boolean;
  schedule: { id: string; title: string; status?: string } & ScheduleWhen;
}

const formatScheduleWhen = (schedule?: ScheduleWhen | null) => {
  const date = schedule?.date ? new Date(schedule.date) : null;
  if (!date || Number.isNaN(date.getTime())) return '—';
  const midnightUtc = date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0;
  if (!(schedule!.isStandalone ?? midnightUtc)) {
    return date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  const day = date.toLocaleDateString('pt-BR', { timeZone: 'UTC', day: '2-digit', month: '2-digit' });
  return schedule!.startTime ? `${day}, ${schedule!.startTime}` : day;
};

/** Quem pode receber o convite de troca desta escala (GET /swaps/candidates) */
interface SwapCandidate {
  memberId: string;
  fullName: string;
}

/**
 * Estado da lista de convidáveis: 'unavailable' = servidor antigo (rota não
 * existe) — some o "Convidar alguém" e fica só "Deixar aberto à pastoral".
 */
type CandidatesState = 'idle' | 'loading' | 'ready' | 'unavailable' | 'error';

const SWAP_STATUS: Record<string, { label: string; color: string }> = {
  PENDING: { label: 'Pendente', color: 'yellow' },
  ACCEPTED: { label: 'Aceita', color: 'green' },
  REJECTED: { label: 'Recusada', color: 'red' },
  CANCELLED: { label: 'Cancelada', color: 'gray' },
  EXPIRED: { label: 'Expirada', color: 'gray' },
};

/** Papéis com escopo para moderar qualquer troca das escalas que alcançam */
const SWAP_MODERATOR_ROLES = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR'];

const SwapsPage: React.FC = () => {
  const { user } = useAuth();
  const coordinatedIds = useCoordinatedPastoralIds();
  const [loading, setLoading] = useState(true);
  const [requested, setRequested] = useState<SwapRow[]>([]);
  const [invited, setInvited] = useState<SwapRow[]>([]);
  const [hasMemberRecord, setHasMemberRecord] = useState(true);
  const [myAssignments, setMyAssignments] = useState<MyAssignment[]>([]);
  const [candidates, setCandidates] = useState<SwapCandidate[]>([]);
  const [candidatesState, setCandidatesState] = useState<CandidatesState>('idle');

  const [showRequestModal, setShowRequestModal] = useState(false);
  const [requestForm, setRequestForm] = useState({ assignmentId: '', targetMemberId: '', message: '' });
  const sendLock = useSubmitLock();
  // Aceitar/Recusar/Cancelar: uma ação por vez (evita clique duplo)
  const actLock = useSubmitLock();
  const closeRequestModal = () => setShowRequestModal(false);
  const requestDialog = useDialog({
    open: showRequestModal,
    onClose: closeRequestModal,
    isDirty: Boolean(requestForm.assignmentId || requestForm.targetMemberId || requestForm.message.trim()),
  });

  const fetchData = useCallback(async () => {
    try {
      const [swapsRes, mineRes] = await Promise.all([
        api.get('/swaps/mine'),
        api.get('/schedules/my-assignments'),
      ]);
      setRequested(swapsRes.data.requested ?? []);
      setInvited(swapsRes.data.invited ?? []);
      setHasMemberRecord(Boolean(swapsRes.data.memberId));
      // Escala cancelada ou que já tem pedido aberto não pode ser trocada de novo
      const tradable = ((mineRes.data.upcoming ?? []) as MyAssignment[]).filter(
        (assignment) => !assignment.hasPendingSwap && assignment.schedule?.status !== 'CANCELLED',
      );
      setMyAssignments(tradable);
      // Escala escolhida no pedido que deixou de valer (cancelada no meio): limpa a escolha
      setRequestForm((current) =>
        !current.assignmentId || tradable.some((assignment) => assignment.id === current.assignmentId)
          ? current
          : { ...current, assignmentId: '', targetMemberId: '' },
      );
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível carregar as trocas'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Convidáveis dependem da escala escolhida (mesma pastoral/função). GET /members
  // não serve: para o fiel ele devolve só o próprio cadastro.
  useEffect(() => {
    const assignmentId = requestForm.assignmentId;
    setCandidates([]);
    if (!assignmentId) {
      setCandidatesState((current) => (current === 'unavailable' ? current : 'idle'));
      return;
    }
    let alive = true;
    setCandidatesState((current) => (current === 'unavailable' ? current : 'loading'));
    api
      .get<SwapCandidate[]>('/swaps/candidates', { params: { assignmentId } })
      .then(({ data }) => {
        if (!alive) return;
        setCandidates((Array.isArray(data) ? data : []).filter((c) => c?.memberId && c?.fullName));
        setCandidatesState('ready');
      })
      .catch((error) => {
        if (!alive) return;
        setCandidatesState(axios.isAxiosError(error) && error.response?.status === 404 ? 'unavailable' : 'error');
      });
    return () => {
      alive = false;
    };
  }, [requestForm.assignmentId]);

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendLock.run(async () => {
      try {
        await api.post('/swaps', {
          assignmentId: requestForm.assignmentId,
          targetMemberId: requestForm.targetMemberId || undefined,
          message: requestForm.message || undefined,
        });
        notify.success('Pedido de troca enviado!');
        setShowRequestModal(false);
        setRequestForm({ assignmentId: '', targetMemberId: '', message: '' });
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível pedir a troca'));
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        // 409: já existe pedido aberto desta escala — ele aparece em "Meus pedidos"
        if (status === 409) {
          setShowRequestModal(false);
          setRequestForm({ assignmentId: '', targetMemberId: '', message: '' });
          fetchData();
        } else if (status === 400) {
          // A escala pode ter sido cancelada: recarrega e ela some de "Minha escala"
          fetchData();
        }
      }
    });
  };

  const act = (swapId: string, action: 'accept' | 'reject' | 'cancel') =>
    actLock.run(() => runAct(swapId, action));

  const runAct = async (swapId: string, action: 'accept' | 'reject' | 'cancel') => {
    const messages = { accept: 'Troca aceita — a escala agora é sua!', reject: 'Convite recusado.', cancel: 'Pedido cancelado.' };
    try {
      await api.patch(`/swaps/${swapId}/${action}`);
      notify.success(messages[action]);
      fetchData();
    } catch (error: any) {
      // Conflito global: você já serve em outra escala no mesmo dia/horário
      if (
        action === 'accept' &&
        error?.response?.status === 409 &&
        error?.response?.data?.code === 'GLOBAL_CONFLICT'
      ) {
        const proceed = await confirm.action(
          '⚠ Você já está escalado neste dia',
          `${error.response.data.message || 'Conflito de agenda detectado.'} Aceitar a troca mesmo assim?`,
          'Aceitar mesmo assim',
        );
        if (proceed) {
          try {
            await api.patch(`/swaps/${swapId}/accept`, { overrideConflict: true });
            notify.success(messages.accept);
            fetchData();
          } catch (retryError) {
            notify.error(getErrorMessage(retryError, 'Não foi possível aceitar a troca'));
            fetchData();
          }
        }
        return;
      }
      notify.error(getErrorMessage(error, 'Não foi possível concluir — verifique conflitos de horário'));
      // O pedido pode ter sido fechado por outra pessoa: mostra a situação atual
      fetchData();
    }
  };

  /**
   * Recusar (regra do backend): o CONVIDADO da troca direcionada ou a
   * coordenação com escopo. Troca ABERTA recusada por fiel dá 403 — para ele
   * basta não assumir a escala.
   */
  const canReject = (swap: SwapRow) => {
    if (swap.targetId) return true; // em "Convites para mim", troca direcionada = convite para mim
    if (SWAP_MODERATOR_ROLES.includes(user?.role ?? '')) return true;
    const pastoralId = swap.assignment?.communityPastoralId;
    return user?.role === 'PASTORAL_COORDINATOR' && !!pastoralId && !!coordinatedIds?.has(pastoralId);
  };

  const scheduleLabel = (swap: SwapRow) => {
    const schedule = swap.assignment?.schedule;
    if (!schedule) return '(escala removida)';
    return `${schedule.title} — ${formatScheduleWhen(schedule)}${swap.assignment?.role ? ` · ${swap.assignment.role}` : ''}`;
  };

  if (loading) return <div className="module-page"><div className="loading">Carregando...</div></div>;

  return (
    <div className="module-page swaps-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="trocas-escala" /> Trocas de escala</h1>
        <div className="header-actions">
          <button
            className="btn-primary"
            onClick={() => setShowRequestModal(true)}
            disabled={!hasMemberRecord}
            title={hasMemberRecord ? undefined : 'Disponível depois que a secretaria vincular seu usuário a um cadastro de membro'}
          >
            + Pedir troca
          </button>
        </div>
      </div>

      {!hasMemberRecord && (
        <div className="privacy-note">
          Seu usuário ainda não está vinculado a um cadastro de membro — peça à secretaria para vincular
          e você poderá pedir e aceitar trocas.
        </div>
      )}

      <div className="detail-section" style={{ marginBottom: '2rem' }}>
        <h4 style={{ color: '#555', textTransform: 'uppercase', fontSize: '0.9rem' }}>Convites para mim / abertos à pastoral</h4>
        <div className="table-container">
          <table className="data-table swaps-table">
            <thead>
              <tr><th>Escala</th><th>Quem pediu</th><th>Mensagem</th><th>Situação</th><th>Ações</th></tr>
            </thead>
            <tbody>
              {invited.map((swap) => {
                const st = SWAP_STATUS[swap.status] ?? { label: swap.status, color: 'gray' };
                return (
                  <tr key={swap.id}>
                    <td><strong>{scheduleLabel(swap)}</strong></td>
                    <td data-label="Quem pediu">{swap.requesterName ?? '—'}</td>
                    <td data-label="Mensagem">{swap.message || '—'}</td>
                    <td data-label="Situação"><span className={`status-badge ${st.color}`}>{st.label}</span></td>
                    <td className="actions-cell">
                      {swap.status === 'PENDING' && (
                        <>
                          <button type="button" className="btn-small success" disabled={actLock.busy} onClick={() => void act(swap.id, 'accept')}>Aceitar</button>
                          {canReject(swap) && (
                            <button
                              type="button"
                              className="btn-small danger"
                              disabled={actLock.busy}
                              onClick={() => void act(swap.id, 'reject')}
                              title={swap.targetId ? undefined : 'Encerra o pedido aberto para toda a pastoral'}
                            >
                              {swap.targetId ? 'Recusar' : 'Encerrar pedido'}
                            </button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {invited.length === 0 && <div className="empty-state">Nenhum convite de troca para você.</div>}
        </div>
      </div>

      <div className="detail-section">
        <h4 style={{ color: '#555', textTransform: 'uppercase', fontSize: '0.9rem' }}>Meus pedidos</h4>
        <div className="table-container">
          <table className="data-table swaps-table">
            <thead>
              <tr><th>Escala</th><th>Convidado</th><th>Mensagem</th><th>Situação</th><th>Ações</th></tr>
            </thead>
            <tbody>
              {requested.map((swap) => {
                const st = SWAP_STATUS[swap.status] ?? { label: swap.status, color: 'gray' };
                return (
                  <tr key={swap.id}>
                    <td><strong>{scheduleLabel(swap)}</strong></td>
                    <td data-label="Convidado">{swap.targetName ?? 'Aberto à pastoral'}</td>
                    <td data-label="Mensagem">{swap.message || '—'}</td>
                    <td data-label="Situação"><span className={`status-badge ${st.color}`}>{st.label}</span></td>
                    <td className="actions-cell">
                      {swap.status === 'PENDING' && (
                        <button type="button" className="btn-small warning" disabled={actLock.busy} onClick={() => void act(swap.id, 'cancel')}>Cancelar pedido</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {requested.length === 0 && <div className="empty-state">Você não pediu nenhuma troca.</div>}
        </div>
      </div>

      {showRequestModal && (
        <div className="module-modal-overlay" {...requestDialog.overlayProps}>
          <div className="module-modal" {...requestDialog.dialogProps}>
            <ModalCloseButton onClick={closeRequestModal} />
            <h2 {...requestDialog.titleProps}>Pedir troca de escala</h2>
            <form onSubmit={handleRequest}>
              <div className="form-group">
                <label htmlFor="troca-escala">Minha escala *</label>
                <select
                  id="troca-escala"
                  required
                  value={requestForm.assignmentId}
                  onChange={(e) => setRequestForm({ ...requestForm, assignmentId: e.target.value, targetMemberId: '' })}
                >
                  <option value="">Selecione</option>
                  {myAssignments.map((assignment) => (
                    <option key={assignment.id} value={assignment.id}>
                      {assignment.schedule.title} — {formatScheduleWhen(assignment.schedule)} ({assignment.role})
                    </option>
                  ))}
                </select>
                {myAssignments.length === 0 && (
                  <small style={{ color: 'var(--parish-text-muted)' }}>Você não tem escalas futuras para trocar.</small>
                )}
              </div>
              {candidatesState !== 'unavailable' && (
                <div className="form-group">
                  <label htmlFor="troca-convidado">Convidar alguém (opcional)</label>
                  <select
                    id="troca-convidado"
                    value={requestForm.targetMemberId}
                    disabled={candidatesState !== 'ready' || candidates.length === 0}
                    onChange={(e) => setRequestForm({ ...requestForm, targetMemberId: e.target.value })}
                  >
                    <option value="">Deixar aberto à pastoral</option>
                    {candidates.map((c) => <option key={c.memberId} value={c.memberId}>{c.fullName}</option>)}
                  </select>
                  {candidatesState === 'idle' && (
                    <small style={{ color: 'var(--parish-text-muted)' }}>Escolha a escala para ver quem pode ser convidado.</small>
                  )}
                  {candidatesState === 'loading' && <small style={{ color: 'var(--parish-text-muted)' }}>Carregando quem pode cobrir…</small>}
                  {candidatesState === 'ready' && candidates.length === 0 && (
                    <small style={{ color: 'var(--parish-text-muted)' }}>Ninguém disponível para convite direto — o pedido fica aberto à pastoral.</small>
                  )}
                  {candidatesState === 'error' && (
                    <small style={{ color: 'var(--parish-text-muted)' }}>Não foi possível carregar a lista — o pedido pode ficar aberto à pastoral.</small>
                  )}
                </div>
              )}
              <div className="form-group">
                <label htmlFor="troca-mensagem">Mensagem</label>
                <textarea
                  id="troca-mensagem"
                  rows={3}
                  placeholder="Ex.: Preciso viajar neste fim de semana, alguém cobre?"
                  value={requestForm.message}
                  onChange={(e) => setRequestForm({ ...requestForm, message: e.target.value })}
                />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeRequestModal}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={sendLock.busy} busyLabel="Enviando…">Enviar pedido</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default SwapsPage;
