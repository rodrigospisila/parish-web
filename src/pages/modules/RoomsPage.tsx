import React, { useState, useEffect, useCallback, useRef } from 'react';
import TitleIcon from '../../components/TitleIcon';
import api, { getErrorMessage } from '../../services/api';
import { notify } from '../../services/notification.service';
import { DateTimeInput } from '../../components/DateInput';
import { useAuth } from '../../contexts/AuthContext';
import { forgetRoomsCache } from '../../components/RoomSelect';
import {
  CommunitySearchSelect,
  EmptyState,
  ErrorState,
  ModalCloseButton,
  SubmitButton,
  confirmAction,
  useDialog,
  useLatestRequest,
  useSubmitLock,
} from '../../components/ui';
import { isPagedResponse } from '../../utils/useDebouncedValue';
import './ModulePages.css';

interface Room {
  id: string;
  name: string;
  capacity?: number | null;
  resources?: string | null;
  communityId: string;
  /** Servidor atual manda o nome junto; o antigo, só o id */
  community?: { id: string; name: string } | null;
}

interface Reservation {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  status: string;
  requesterUserId?: string | null;
}

/** Reserva aguardando aprovação (GET /rooms/reservations/pending). */
interface PendingReservation extends Reservation {
  room: { id: string; name: string; communityId: string };
  requesterName?: string | null;
  mine?: boolean;
}

/** Quem aprova/recusa reservas: coordenação da comunidade para cima. */
const APPROVER_ROLES = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR'];

interface Community {
  id: string;
  name: string;
}

const RESERVATION_STATUS: Record<string, { label: string; color: string }> = {
  PENDING: { label: 'Pendente', color: 'yellow' },
  APPROVED: { label: 'Aprovada', color: 'green' },
  REJECTED: { label: 'Recusada', color: 'red' },
  CANCELLED: { label: 'Cancelada', color: 'gray' },
};

const EMPTY_ROOM_FORM = { communityId: '', name: '', capacity: '', resources: '' };

function startOfToday(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

const RoomsPage: React.FC = () => {
  const { user } = useAuth();
  // Coordenador de pastoral PEDE a reserva (nasce pendente) e só cancela as
  // próprias; aprovar/recusar é da coordenação da comunidade (backend valida)
  const canApprove = APPROVER_ROLES.includes(user?.role ?? '');
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<PendingReservation[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Nome das comunidades para os cartões: o que vem em cada espaço (GET /rooms),
  // as escolhidas nos seletores e, de reserva para o servidor antigo, a primeira
  // página do escopo — nunca a lista inteira
  const [communityNames, setCommunityNames] = useState<Record<string, string>>({});
  const [communityFilter, setCommunityFilter] = useState('');

  const [selectedRoom, setSelectedRoom] = useState<Room | null>(null);
  // A agenda abre abaixo dos cartões: rola até ela ao escolher outro espaço
  const agendaPanelRef = useRef<HTMLDivElement>(null);
  const selectedRoomId = selectedRoom?.id;
  useEffect(() => {
    if (selectedRoomId) agendaPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [selectedRoomId]);
  const [agendaFrom, setAgendaFrom] = useState(startOfToday());
  const [agenda, setAgenda] = useState<Reservation[]>([]);
  const [agendaLoading, setAgendaLoading] = useState(false);

  const [showRoomModal, setShowRoomModal] = useState(false);
  const [roomForm, setRoomForm] = useState(EMPTY_ROOM_FORM);
  // Espaço em edição (null = cadastro novo) e o formulário como abriu, para saber se mudou
  const [editingRoom, setEditingRoom] = useState<Room | null>(null);
  const [roomBaseline, setRoomBaseline] = useState(JSON.stringify(EMPTY_ROOM_FORM));

  const [showReserveModal, setShowReserveModal] = useState(false);
  const [reserveForm, setReserveForm] = useState({ title: '', startTime: '', endTime: '' });

  const salvarEspaco = useSubmitLock();
  const salvarReserva = useSubmitLock();
  const closeRoomModal = () => {
    setShowRoomModal(false);
    setEditingRoom(null);
    setRoomForm(EMPTY_ROOM_FORM);
  };
  const roomDialog = useDialog({
    open: showRoomModal,
    onClose: closeRoomModal,
    isDirty: JSON.stringify(roomForm) !== roomBaseline,
  });
  const reserveDialog = useDialog({
    open: showReserveModal && !!selectedRoom,
    onClose: () => setShowReserveModal(false),
    isDirty: !!(reserveForm.title || reserveForm.startTime || reserveForm.endTime),
  });

  const latestRooms = useLatestRequest();
  const fetchData = useCallback(async () => {
    const isLatest = latestRooms();
    try {
      const res = await api.get('/rooms', { params: { communityId: communityFilter || undefined } });
      if (!isLatest()) return;
      const list: Room[] = res.data;
      setRooms(list);
      setCommunityNames((names) => ({
        ...names,
        ...Object.fromEntries(list.flatMap((room) => (room.community ? [[room.community.id, room.community.name]] : []))),
      }));
      setLoadError(null);
    } catch (error) {
      if (!isLatest()) return;
      setLoadError(getErrorMessage(error, 'Não foi possível carregar os espaços'));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [communityFilter, latestRooms]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const rememberCommunity = (community: Community | null) => {
    if (community) setCommunityNames((names) => ({ ...names, [community.id]: community.name }));
  };

  useEffect(() => {
    api
      .get('/communities', { params: { page: 1, pageSize: 100 } })
      .then(({ data }) => {
        const list: Community[] = isPagedResponse<Community>(data) ? data.items : Array.isArray(data) ? data : [];
        setCommunityNames((names) => ({ ...Object.fromEntries(list.map((c) => [c.id, c.name])), ...names }));
      })
      .catch(() => undefined);
  }, []);

  // Pendências: quem aprova vê as do escopo; o coordenador de pastoral, os
  // próprios pedidos. Servidor antigo (sem a rota) → lista vazia, sem erro
  const loadPending = useCallback(async () => {
    try {
      const res = await api.get('/rooms/reservations/pending', { params: { communityId: communityFilter || undefined } });
      setPending(Array.isArray(res.data) ? res.data : []);
    } catch {
      setPending([]);
    }
  }, [communityFilter]);

  useEffect(() => {
    loadPending();
  }, [loadPending]);

  const isMine = (reservation: Reservation) => !!user?.id && reservation.requesterUserId === user.id;

  // Trocar rápido de semana ou de espaço: só a última resposta vale
  const latestAgenda = useLatestRequest();
  const loadAgenda = useCallback(async (room: Room, from: string) => {
    const isLatest = latestAgenda();
    setAgendaLoading(true);
    try {
      const res = await api.get(`/rooms/${room.id}/agenda`, { params: { from } });
      if (!isLatest()) return;
      setAgenda(res.data);
    } catch (error) {
      if (!isLatest()) return;
      notify.error(getErrorMessage(error, 'Não foi possível carregar a agenda do espaço'));
      setAgenda([]);
    } finally {
      if (isLatest()) setAgendaLoading(false);
    }
  }, [latestAgenda]);

  const openRoom = (room: Room) => {
    setSelectedRoom(room);
    loadAgenda(room, agendaFrom);
  };

  const shiftWeek = (days: number) => {
    const next = new Date(agendaFrom);
    next.setDate(next.getDate() + days);
    const iso = next.toISOString();
    setAgendaFrom(iso);
    if (selectedRoom) loadAgenda(selectedRoom, iso);
  };

  const openNewRoom = () => {
    setEditingRoom(null);
    setRoomForm(EMPTY_ROOM_FORM);
    setRoomBaseline(JSON.stringify(EMPTY_ROOM_FORM));
    setShowRoomModal(true);
  };

  const openEditRoom = (room: Room) => {
    const form = {
      communityId: room.communityId,
      name: room.name,
      capacity: room.capacity ? String(room.capacity) : '',
      resources: room.resources ?? '',
    };
    setEditingRoom(room);
    setRoomForm(form);
    setRoomBaseline(JSON.stringify(form));
    setShowRoomModal(true);
  };

  const handleSaveRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRoom && !roomForm.communityId) {
      notify.warning('Escolha a comunidade do espaço.');
      return;
    }
    await salvarEspaco.run(async () => {
      try {
        if (editingRoom) {
          // Na edição, capacidade e recursos apagados vão como null (a comunidade não muda)
          const res = await api.patch(`/rooms/${editingRoom.id}`, {
            name: roomForm.name.trim(),
            capacity: roomForm.capacity ? Number(roomForm.capacity) : null,
            resources: roomForm.resources.trim() || null,
          });
          notify.success('Espaço atualizado!');
          if (selectedRoom?.id === editingRoom.id) setSelectedRoom({ ...selectedRoom, ...res.data });
        } else {
          await api.post('/rooms', {
            communityId: roomForm.communityId,
            name: roomForm.name,
            capacity: roomForm.capacity ? Number(roomForm.capacity) : undefined,
            resources: roomForm.resources || undefined,
          });
          notify.success('Espaço cadastrado!');
        }
        forgetRoomsCache(roomForm.communityId);
        closeRoomModal();
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, editingRoom ? 'Erro ao salvar o espaço' : 'Erro ao cadastrar espaço'));
      }
    });
  };

  const handleDeactivateRoom = async (room: Room) => {
    const confirmed = await confirmAction({
      title: `Desativar "${room.name}"?`,
      text: 'O espaço sai desta lista e da escolha de local em eventos, escalas, catequese e pastorais. Não dá para desativar com reservas futuras.',
      confirmLabel: 'Desativar',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.delete(`/rooms/${room.id}`);
      notify.success('Espaço desativado.');
      forgetRoomsCache(room.communityId);
      if (selectedRoom?.id === room.id) setSelectedRoom(null);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao desativar o espaço'));
    }
  };

  const handleReserve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoom) return;
    if (!reserveForm.startTime || !reserveForm.endTime) {
      notify.warning('Informe a data e a hora do início e do fim da reserva.');
      return;
    }
    if (new Date(reserveForm.endTime) <= new Date(reserveForm.startTime)) {
      notify.warning('O fim da reserva precisa ser depois do início.');
      return;
    }
    await salvarReserva.run(async () => {
      try {
        const res = await api.post('/rooms/reservations', {
          roomId: selectedRoom.id,
          title: reserveForm.title,
          startTime: new Date(reserveForm.startTime).toISOString(),
          endTime: new Date(reserveForm.endTime).toISOString(),
        });
        // Coordenação de comunidade+ aprova direto; coordenador de pastoral pede
        notify.success(
          res.data?.status === 'APPROVED'
            ? 'Reserva confirmada!'
            : 'Reserva solicitada — aguardando aprovação da coordenação da comunidade.',
        );
        setShowReserveModal(false);
        setReserveForm({ title: '', startTime: '', endTime: '' });
        loadAgenda(selectedRoom, agendaFrom);
        loadPending();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Erro ao reservar — verifique conflito de horário'));
      }
    });
  };

  const handleReservationStatus = async (reservation: Reservation, status: string) => {
    // Cancelar e recusar liberam o horário: um toque errado não pode desfazer uma reserva aprovada
    if (status === 'CANCELLED' || status === 'REJECTED') {
      const cancelling = status === 'CANCELLED';
      const confirmed = await confirmAction({
        title: cancelling ? `Cancelar a reserva "${reservation.title}"?` : `Recusar o pedido "${reservation.title}"?`,
        text: `${formatDateTime(reservation.startTime)} até ${formatDateTime(reservation.endTime)}. O horário fica livre para outras reservas.`,
        confirmLabel: cancelling ? 'Cancelar reserva' : 'Recusar pedido',
        cancelLabel: 'Voltar',
        danger: true,
      });
      if (!confirmed) return;
    }
    try {
      await api.patch(`/rooms/reservations/${reservation.id}/status`, { status });
      notify.success(
        status === 'APPROVED' ? 'Reserva aprovada.' : status === 'REJECTED' ? 'Pedido recusado.' : 'Reserva cancelada.',
      );
      if (selectedRoom) loadAgenda(selectedRoom, agendaFrom);
      loadPending();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao atualizar reserva'));
    }
  };

  const formatDateTime = (value: string) =>
    new Date(value).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  const weekLabel = () => {
    const start = new Date(agendaFrom);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    return `${start.toLocaleDateString('pt-BR')} — ${end.toLocaleDateString('pt-BR')}`;
  };

  if (loading) return <div className="module-page"><div className="loading">Carregando...</div></div>;

  return (
    <div className="module-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="espacos" /> Espaços</h1>
        {canApprove && (
          <div className="header-actions">
            <button className="btn-primary" onClick={openNewRoom}>+ Novo espaço</button>
          </div>
        )}
      </div>

      <div className="filters">
        <CommunitySearchSelect
          ariaLabel="Filtrar por comunidade"
          value={communityFilter}
          onChange={(id, community) => {
            setCommunityFilter(id);
            rememberCommunity(community);
          }}
          placeholder="Todas as comunidades"
          allOption
          searchPlaceholder="Buscar comunidade pelo nome ou cidade"
          selectedLabel={communityNames[communityFilter]}
        />
      </div>

      {pending.length > 0 && (
        <div className="detail-panel">
          <h2>{canApprove ? 'Reservas aguardando aprovação' : 'Meus pedidos aguardando aprovação'}</h2>
          {!canApprove && (
            <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.85rem' }}>
              A coordenação da comunidade foi avisada e aprova ou recusa o pedido.
            </p>
          )}
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Espaço</th>
                  <th>Início</th>
                  <th>Fim</th>
                  <th>Atividade</th>
                  {canApprove && <th>Pedido por</th>}
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                {pending.map((reservation) => (
                  <tr key={reservation.id}>
                    <td>{reservation.room?.name ?? '—'}</td>
                    <td>{formatDateTime(reservation.startTime)}</td>
                    <td>{formatDateTime(reservation.endTime)}</td>
                    <td><strong>{reservation.title}</strong></td>
                    {canApprove && <td>{reservation.requesterName ?? '—'}</td>}
                    <td>
                      {/* O flex fica num div: no próprio <td> tirava a célula do alinhamento da linha */}
                      <div className="actions-cell">
                        {canApprove && (
                          <>
                            <button className="btn-small success" onClick={() => handleReservationStatus(reservation, 'APPROVED')}>Aprovar</button>
                            <button className="btn-small danger" onClick={() => handleReservationStatus(reservation, 'REJECTED')}>Recusar</button>
                          </>
                        )}
                        {(canApprove || reservation.mine || isMine(reservation)) && (
                          <button className="btn-small warning" onClick={() => handleReservationStatus(reservation, 'CANCELLED')}>Cancelar</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="module-grid">
        {rooms.map((room) => (
          <div key={room.id} className="module-card">
            <h3>{room.name}</h3>
            <p><strong>Comunidade:</strong> {communityNames[room.communityId] ?? '—'}</p>
            {room.capacity && <p><strong>Capacidade:</strong> {room.capacity} pessoas</p>}
            {room.resources && <p><strong>Recursos:</strong> {room.resources}</p>}
            <div className="card-footer">
              <button className="btn-small" onClick={() => openRoom(room)}>Ver agenda</button>
              {canApprove && (
                <>
                  <button type="button" className="btn-small" onClick={() => openEditRoom(room)} aria-label={`Editar ${room.name}`}>
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn-small danger"
                    onClick={() => handleDeactivateRoom(room)}
                    aria-label={`Desativar ${room.name}`}
                  >
                    Desativar
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
      {loadError && rooms.length === 0 ? (
        <ErrorState message={loadError} onRetry={() => void fetchData()} />
      ) : (
        rooms.length === 0 && (
          <EmptyState
            compact
            title={communityFilter ? 'Nenhum espaço nesta comunidade' : 'Nenhum espaço cadastrado'}
            description="Cadastre os salões, salas de catequese e auditórios para reservar horários sem choque."
            action={canApprove ? { label: '+ Novo espaço', onClick: openNewRoom } : undefined}
          />
        )
      )}

      {selectedRoom && (
        <div ref={agendaPanelRef} className="detail-panel">
          <h2>Agenda: {selectedRoom.name}</h2>
          <div className="detail-section">
            <div className="inline-form">
              <button className="btn-small" onClick={() => shiftWeek(-7)}>← Semana anterior</button>
              <span className="status-badge blue">{weekLabel()}</span>
              <button className="btn-small" onClick={() => shiftWeek(7)}>Próxima semana →</button>
              <button className="btn-small success" onClick={() => setShowReserveModal(true)}>+ Reservar</button>
              <button className="btn-small" onClick={() => setSelectedRoom(null)}>Fechar</button>
            </div>
          </div>

          {agendaLoading ? (
            <div className="loading">Carregando agenda...</div>
          ) : (
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Início</th>
                    <th>Fim</th>
                    <th>Atividade</th>
                    <th>Situação</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {agenda.map((reservation) => {
                    const st = RESERVATION_STATUS[reservation.status] ?? { label: reservation.status, color: 'gray' };
                    return (
                      <tr key={reservation.id}>
                        <td>{formatDateTime(reservation.startTime)}</td>
                        <td>{formatDateTime(reservation.endTime)}</td>
                        <td><strong>{reservation.title}</strong></td>
                        <td><span className={`status-badge ${st.color}`}>{st.label}</span></td>
                        <td>
                          <div className="actions-cell">
                            {canApprove && reservation.status === 'PENDING' && (
                              <>
                                <button className="btn-small success" onClick={() => handleReservationStatus(reservation, 'APPROVED')}>Aprovar</button>
                                <button className="btn-small danger" onClick={() => handleReservationStatus(reservation, 'REJECTED')}>Recusar</button>
                              </>
                            )}
                            {(reservation.status === 'PENDING' || reservation.status === 'APPROVED') && (canApprove || isMine(reservation)) && (
                              <button className="btn-small warning" onClick={() => handleReservationStatus(reservation, 'CANCELLED')}>Cancelar</button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {agenda.length === 0 && <div className="empty-state">Sem reservas nesta semana.</div>}
            </div>
          )}
        </div>
      )}

      {showRoomModal && (
        <div className="module-modal-overlay" {...roomDialog.overlayProps}>
          <div className="module-modal" {...roomDialog.dialogProps}>
            <ModalCloseButton onClick={closeRoomModal} />
            <h2 {...roomDialog.titleProps}>{editingRoom ? 'Editar espaço' : 'Novo espaço'}</h2>
            <form onSubmit={handleSaveRoom}>
              <div className="form-group">
                <label htmlFor="espaco-comunidade">Comunidade *</label>
                {editingRoom ? (
                  // Na edição a comunidade não muda (a API não aceita trocar)
                  <input
                    id="espaco-comunidade"
                    type="text"
                    disabled
                    value={communityNames[editingRoom.communityId] ?? 'Comunidade do espaço'}
                  />
                ) : (
                  <CommunitySearchSelect
                    id="espaco-comunidade"
                    value={roomForm.communityId}
                    onChange={(communityId, community) => {
                      setRoomForm({ ...roomForm, communityId });
                      rememberCommunity(community);
                    }}
                    placeholder="Selecione a comunidade"
                    searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                    selectedLabel={communityNames[roomForm.communityId]}
                  />
                )}
              </div>
              <div className="form-group">
                <label htmlFor="espaco-nome">Nome *</label>
                <input id="espaco-nome" type="text" required maxLength={120} placeholder="Ex.: Salão Paroquial" value={roomForm.name} onChange={(e) => setRoomForm({ ...roomForm, name: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="espaco-capacidade">Capacidade</label>
                  <input id="espaco-capacidade" type="number" min={1} value={roomForm.capacity} onChange={(e) => setRoomForm({ ...roomForm, capacity: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="espaco-recursos">Recursos</label>
                  <input id="espaco-recursos" type="text" maxLength={500} placeholder="Projetor, som..." value={roomForm.resources} onChange={(e) => setRoomForm({ ...roomForm, resources: e.target.value })} />
                </div>
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeRoomModal}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={salvarEspaco.busy}>{editingRoom ? 'Salvar' : 'Cadastrar'}</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showReserveModal && selectedRoom && (
        <div className="module-modal-overlay" {...reserveDialog.overlayProps}>
          <div className="module-modal" {...reserveDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowReserveModal(false)} />
            <h2 {...reserveDialog.titleProps}>Reservar {selectedRoom.name}</h2>
            <form onSubmit={handleReserve}>
              <div className="form-group">
                <label htmlFor="reserva-atividade">Atividade *</label>
                <input id="reserva-atividade" type="text" required placeholder="Ex.: Encontro de casais" value={reserveForm.title} onChange={(e) => setReserveForm({ ...reserveForm, title: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="reserva-inicio">Início *</label>
                  <DateTimeInput id="reserva-inicio" timeLabel="Hora de início" required value={reserveForm.startTime} onChange={(value) => setReserveForm({ ...reserveForm, startTime: value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="reserva-fim">Fim *</label>
                  <DateTimeInput id="reserva-fim" timeLabel="Hora de término" required value={reserveForm.endTime} onChange={(value) => setReserveForm({ ...reserveForm, endTime: value })} />
                </div>
              </div>
              <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.85rem' }}>
                Conflitos de horário com reservas pendentes/aprovadas são bloqueados automaticamente.
              </p>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowReserveModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={salvarReserva.busy} busyLabel="Reservando…">Reservar</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default RoomsPage;
