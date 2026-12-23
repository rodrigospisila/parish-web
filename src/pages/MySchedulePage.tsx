import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import TitleIcon from '../components/TitleIcon';
import api, { getErrorMessage } from '../services/api';
import { notify } from '../services/notification.service';
import { isPlanRequiredError } from '../services/planErrors';
import { useAuth } from '../contexts/AuthContext';
import { BASE_ROLES } from '../components/accessRules';
import { useDialog, ModalCloseButton, confirmAction, EmptyState } from '../components/ui';

interface MyAssignment {
  id: string;
  role: string;
  status: 'PENDING' | 'CONFIRMED' | 'DECLINED';
  /** Pedido de troca PENDENTE desta atribuição (API nova; só em "Próximas") */
  hasPendingSwap?: boolean;
  pendingSwapId?: string | null;
  schedule: {
    id: string;
    title: string;
    date: string;
    /** Situação da escala (API nova): CANCELLED não pede resposta */
    status?: 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED';
    startTime?: string | null;
    endTime?: string | null;
    /** Sem evento (agenda fixa/avulsa): `date` é só-dia 00:00Z e a hora vem em startTime */
    isStandalone?: boolean;
    /** Local da própria escala (avulsa/agenda fixa), quando a API mandar */
    location?: string | null;
    community?: { name?: string } | null;
    event?: { title?: string; location?: string; community?: { name?: string } } | null;
  };
}

/**
 * Dia e hora da escala. Sem evento, o dia é o de `date` em UTC e a hora é a
 * startTime; com evento, `date` é o instante real e vale o fuso local (um
 * evento às 21:00 de Brasília cai em 00:00Z do dia seguinte). A API antiga não
 * manda isStandalone: aí meia-noite UTC indica só-dia.
 */
const scheduleWhen = (schedule: MyAssignment['schedule']) => {
  const date = new Date(schedule.date);
  const dateOnly =
    schedule.isStandalone ?? (date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0);
  if (dateOnly) {
    const start = schedule.startTime?.trim();
    const end = schedule.endTime?.trim();
    return {
      day: date.getUTCDate(),
      month: date.getUTCMonth() + 1,
      year: date.getUTCFullYear(),
      time: start ? (end ? `${start}–${end}` : start) : null,
    };
  }
  return {
    day: date.getDate(),
    month: date.getMonth() + 1,
    year: date.getFullYear(),
    time: date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
  };
};

const pad2 = (value: number) => String(value).padStart(2, '0');

/** A escala já começou? Sem hora (só-dia), vale o dia inteiro. */
const scheduleStarted = (schedule: MyAssignment['schedule']) => {
  const when = scheduleWhen(schedule);
  const start = /^(\d{1,2}):(\d{2})/.exec(when.time ?? '');
  const startMs = start
    ? new Date(when.year, when.month - 1, when.day, Number(start[1]), Number(start[2])).getTime()
    : new Date(when.year, when.month - 1, when.day, 23, 59, 59).getTime();
  return startMs <= Date.now();
};

const STATUS_LABEL: Record<string, { label: string; color: string; bg: string }> = {
  PENDING: { label: 'Aguardando resposta', color: '#b45309', bg: '#fffbeb' },
  CONFIRMED: { label: 'Confirmado', color: '#15803d', bg: '#f0fdf4' },
  DECLINED: { label: 'Recusado', color: '#b91c1c', bg: '#fef2f2' },
};

const CANCELLED_LABEL = { label: 'Escala cancelada', color: '#b91c1c', bg: '#fef2f2' };

const miniBtn: React.CSSProperties = {
  border: '1.5px solid #cbd5e1',
  background: '#fff',
  borderRadius: 8,
  padding: '0.35rem 0.7rem',
  fontSize: '0.8rem',
  fontWeight: 700,
  cursor: 'pointer',
  color: '#334155',
};

/**
 * Minha Escala: as escalas em que o usuário está servindo, com as mesmas ações
 * do app — confirmar presença, recusar e pedir troca (aberta à pastoral).
 */
const MySchedulePage: React.FC = () => {
  const { user } = useAuth();
  const [upcoming, setUpcoming] = useState<MyAssignment[]>([]);
  const [past, setPast] = useState<MyAssignment[]>([]);
  // Login sem cadastro de membro ligado: nenhuma escala vai aparecer até a secretaria vincular
  const [hasMember, setHasMember] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [swapFor, setSwapFor] = useState<MyAssignment | null>(null);
  const [swapMessage, setSwapMessage] = useState('');
  const [swapSending, setSwapSending] = useState(false);
  const closeSwap = () => {
    if (!swapSending) setSwapFor(null);
  };
  const swapDialog = useDialog({
    open: !!swapFor,
    onClose: closeSwap,
    isDirty: swapMessage.trim() !== '',
    closeOnOverlay: !swapSending,
  });

  const load = useCallback(async () => {
    try {
      const res = await api.get('/schedules/my-assignments');
      setUpcoming(res.data?.upcoming ?? []);
      setPast(res.data?.past ?? []);
      // API antiga não manda hasMember: aí a falta de memberId indica o mesmo caso
      setHasMember(res.data?.hasMember ?? Boolean(res.data?.memberId));
    } catch (error) {
      // Sem plano a vitrine do recurso já explica; o aviso de erro só confundiria
      if (!isPlanRequiredError(error)) {
        notify.error(getErrorMessage(error, 'Erro ao carregar suas escalas'));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const respond = async (assignment: MyAssignment, action: 'confirm' | 'decline') => {
    if (action === 'decline') {
      const ok = await confirmAction({
        title: 'Recusar esta escala?',
        text: 'A coordenação será avisada para buscar um substituto.',
        confirmLabel: 'Recusar escala',
        cancelLabel: 'Voltar',
        danger: true,
      });
      if (!ok) return;
    }
    setBusyId(assignment.id);
    try {
      await api.patch(`/schedules/assignments/${assignment.id}/${action}`);
      notify.success(action === 'confirm' ? 'Presença confirmada.' : 'Escala recusada — a coordenação foi avisada.');
      await load();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível responder'));
      // A escala pode ter sido cancelada ou mudado: mostra a situação atual
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const sendSwap = async () => {
    if (!swapFor || swapSending) return;
    setSwapSending(true);
    try {
      await api.post('/swaps', { assignmentId: swapFor.id, message: swapMessage.trim() || undefined });
      notify.success('Pedido de troca enviado — os colegas da pastoral podem assumir a vaga.');
      setSwapFor(null);
      setSwapMessage('');
      await load();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível pedir a troca'));
      // 409: já havia um pedido aberto desta escala — a lista passa a mostrar "Troca pedida".
      // 400: a escala foi cancelada ou já começou — a lista mostra a situação atual
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (status === 409 || status === 400) {
        setSwapFor(null);
        setSwapMessage('');
        await load();
      }
    } finally {
      setSwapSending(false);
    }
  };

  const cancelSwap = async (assignment: MyAssignment) => {
    if (!assignment.pendingSwapId) return;
    const ok = await confirmAction({
      title: 'Cancelar o pedido de troca?',
      text: 'A escala continua sendo sua e os colegas deixam de ver o pedido.',
      confirmLabel: 'Cancelar pedido',
      cancelLabel: 'Voltar',
    });
    if (!ok) return;
    setBusyId(assignment.id);
    try {
      await api.patch(`/swaps/${assignment.pendingSwapId}/cancel`);
      notify.success('Pedido de troca cancelado.');
      await load();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível cancelar o pedido de troca'));
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const renderRow = (assignment: MyAssignment, withActions: boolean) => {
    const cancelled = assignment.schedule.status === 'CANCELLED';
    const status = cancelled ? CANCELLED_LABEL : STATUS_LABEL[assignment.status] ?? STATUS_LABEL.PENDING;
    const showActions = withActions && !cancelled;
    const canAskSwap = assignment.status !== 'DECLINED' && !scheduleStarted(assignment.schedule);
    const when = scheduleWhen(assignment.schedule);
    const communityName = assignment.schedule.community?.name ?? assignment.schedule.event?.community?.name;
    const busy = busyId === assignment.id;
    return (
      <div
        key={assignment.id}
        style={{
          display: 'flex', alignItems: 'center', gap: '0.9rem', flexWrap: 'wrap',
          background: '#fff', border: '1px solid #e4ebf4', borderRadius: 12,
          padding: '0.8rem 1rem',
        }}
      >
        <div style={{ minWidth: 64, textAlign: 'center' }}>
          <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#1a2b3c' }}>
            {pad2(when.day)}/{pad2(when.month)}
          </div>
          <div style={{ fontSize: '0.72rem', color: '#64748b' }}>{when.year}</div>
          {when.time && <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#334155' }}>{when.time}</div>}
        </div>
        <div style={{ flex: 1, minWidth: 220 }}>
          <strong style={{ color: '#1a2b3c', textDecoration: cancelled ? 'line-through' : undefined }}>
            {assignment.schedule.title || assignment.schedule.event?.title || 'Escala'}
          </strong>
          <div style={{ fontSize: '0.82rem', color: '#64748b' }}>
            {[
              assignment.role ? `Função: ${assignment.role}` : '',
              communityName ?? '',
              assignment.schedule.location ?? assignment.schedule.event?.location ?? '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
        <span
          style={{
            fontSize: '0.75rem', fontWeight: 700, borderRadius: 999, padding: '0.25rem 0.7rem',
            background: status.bg, color: status.color, whiteSpace: 'nowrap',
          }}
        >
          {status.label}
        </span>
        {showActions && (
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
            {assignment.status !== 'CONFIRMED' && (
              <button
                type="button"
                style={{ ...miniBtn, borderColor: '#16a34a', color: '#15803d' }}
                disabled={busy}
                onClick={() => void respond(assignment, 'confirm')}
              >
                ✓ Confirmar
              </button>
            )}
            {assignment.status !== 'DECLINED' && (
              <button
                type="button"
                style={{ ...miniBtn, borderColor: '#fca5a5', color: '#b91c1c' }}
                disabled={busy}
                onClick={() => void respond(assignment, 'decline')}
              >
                Recusar
              </button>
            )}
            {assignment.hasPendingSwap ? (
              <>
                <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#475569' }}>↔ Troca pedida</span>
                {assignment.pendingSwapId && (
                  <button type="button" style={miniBtn} disabled={busy} onClick={() => void cancelSwap(assignment)}>
                    Cancelar pedido
                  </button>
                )}
              </>
            ) : (
              canAskSwap && (
                <button
                  type="button"
                  style={miniBtn}
                  disabled={busy}
                  onClick={() => {
                    setSwapMessage('');
                    setSwapFor(assignment);
                  }}
                >
                  ↔ Pedir troca
                </button>
              )
            )}
          </div>
        )}
      </div>
    );
  };

  if (loading) return <div className="loading">Carregando…</div>;

  // Fiel sem nenhuma escala: explica que o lugar dele é o aplicativo
  const isBaseRole = (BASE_ROLES as readonly string[]).includes(user?.role ?? '');
  const showFaithfulIntro = isBaseRole && upcoming.length === 0 && past.length === 0;

  return (
    <div className="members-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}>
          <TitleIcon name="escala" />Minha escala
        </h1>
        <p>As escalas em que você está servindo — confirme presença, recuse ou peça troca por aqui mesmo.</p>
      </div>

      {showFaithfulIntro && (
        <div
          style={{
            background: '#f4f8fc', border: '1px solid #d6e4f2', borderRadius: 12,
            padding: '1rem 1.1rem', marginBottom: '1.2rem', maxWidth: 920,
          }}
        >
          <strong style={{ color: '#1a2b3c' }}>O Parish do fiel é o aplicativo</strong>
          <p style={{ margin: '0.35rem 0 0.75rem', color: '#334155', fontSize: '0.92rem' }}>
            No aplicativo ficam os horários de Missa e de Confissão, o mapa das igrejas, a liturgia do dia e a
            catequese dos filhos. Aqui no site você vê as suas escalas e cuida da sua conta.
          </p>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Link to="/admin/account" style={{ ...miniBtn, textDecoration: 'none' }}>
              Minha conta
            </Link>
            <Link to="/admin/my-data" style={{ ...miniBtn, textDecoration: 'none' }}>
              Privacidade
            </Link>
          </div>
        </div>
      )}

      <h3 style={{ margin: '0 0 0.6rem' }}>Próximas ({upcoming.length})</h3>
      {!hasMember ? (
        <EmptyState
          title="Seu usuário ainda não está ligado a um cadastro de membro"
          description="Peça à secretaria para fazer o vínculo. Depois disso, as escalas em que você for colocado aparecem aqui."
          compact
        />
      ) : upcoming.length === 0 ? (
        <div className="empty-state">Nenhuma escala futura — quando a coordenação escalar você, aparece aqui.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', maxWidth: 920 }}>
          {upcoming.map((assignment) => renderRow(assignment, true))}
        </div>
      )}

      {past.length > 0 && (
        <>
          <h3 style={{ margin: '1.4rem 0 0.6rem' }}>
            {past.length >= 10 ? 'Anteriores (as 10 mais recentes)' : `Anteriores (${past.length})`}
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', maxWidth: 920, opacity: 0.75 }}>
            {past.slice(0, 10).map((assignment) => renderRow(assignment, false))}
          </div>
        </>
      )}

      {swapFor && (
        <div className="module-modal-overlay" {...swapDialog.overlayProps}>
          <div className="module-modal" {...swapDialog.dialogProps} style={{ maxWidth: 460 }}>
            <ModalCloseButton onClick={closeSwap} />
            <h2 {...swapDialog.titleProps}>↔ Pedir troca</h2>
            <p style={{ margin: '0 0 0.6rem', fontSize: '0.9rem', color: '#475569' }}>
              <strong>{swapFor.schedule.title || swapFor.schedule.event?.title || 'Escala'}</strong>
              {' · '}
              {(() => {
                const when = scheduleWhen(swapFor.schedule);
                return `${pad2(when.day)}/${pad2(when.month)}/${when.year}${when.time ? `, ${when.time}` : ''}`;
              })()}
              {swapFor.role ? ` · ${swapFor.role}` : ''}
            </p>
            <p style={{ margin: '0 0 0.6rem', fontSize: '0.82rem', color: '#64748b' }}>
              O pedido fica aberto aos colegas da pastoral — quem aceitar assume a vaga e a coordenação é avisada.
            </p>
            <div className="form-group">
              <label htmlFor="minha-escala-troca-mensagem">Mensagem (opcional)</label>
              <textarea
                id="minha-escala-troca-mensagem"
                rows={3}
                maxLength={300}
                placeholder="Ex.: estarei viajando neste fim de semana…"
                value={swapMessage}
                onChange={(e) => setSwapMessage(e.target.value)}
              />
            </div>
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" disabled={swapSending} onClick={closeSwap}>
                Cancelar
              </button>
              <button type="button" className="btn-submit" disabled={swapSending} onClick={() => void sendSwap()}>
                {swapSending ? 'Enviando…' : 'Enviar pedido'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MySchedulePage;
