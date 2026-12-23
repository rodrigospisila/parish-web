import React, { useCallback, useEffect, useMemo, useState } from 'react';
import TitleIcon from '../components/TitleIcon';
import axios from 'axios';
import Calendar from 'react-calendar';
import { useAuth } from '../contexts/AuthContext';
import CreateEventModal from '../components/CreateEventModal';
import { Link } from 'react-router-dom';
import EventCalendar, { type FixedOccurrence } from '../components/EventCalendar';
import { TimeInput } from '../components/DateInput';
import {
  eventStatuses,
  eventTypes,
  getEventStatusColor,
  getEventStatusLabel,
  getEventTypeColor,
  getEventTypeLabel,
} from '../constants/eventOptions';
import { confirm, notify } from '../services/notification.service';
import { downloadCsv } from '../utils/csvExport';
import SearchSelect from '../components/SearchSelect';
import {
  CommunitySearchSelect,
  EmptyState,
  ErrorState,
  LoadingState,
  confirmAction,
  runEach,
  saveBlob,
  useDialog,
  useLatestRequest,
  useSubmitLock,
} from '../components/ui';
import { getErrorMessage } from '../services/api';
import { isPagedResponse } from '../utils/useDebouncedValue';
import 'react-calendar/dist/Calendar.css';
import './EventsPage.css';

/** Ponto colorido para as opções de tipo/status */
const colorDot = (color: string) => (
  <span
    style={{ width: 12, height: 12, borderRadius: '50%', background: color, flexShrink: 0, display: 'inline-block' }}
  />
);

const API_URL = import.meta.env.VITE_API_URL;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Teto de datas por duplicação (o mesmo da API) */
const MAX_DUPLICATE_DATES = 120;
/**
 * A API filtra a janela pelo INÍCIO do evento: pedir desde 120 dias antes
 * traz o evento longo ainda em curso (Mês Vocacional, Campanha da Fraternidade)
 */
const LONG_EVENT_LOOKBACK_MS = 120 * DAY_MS;

const startOfToday = () => {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date;
};

interface Diocese {
  id: string;
  name: string;
}

interface Parish {
  id: string;
  name: string;
  diocese?: Diocese;
}

interface Community {
  id: string;
  name: string;
  parish?: Parish;
}

interface EventPastoralSummary {
  communityPastoralId: string;
  requiredPeople?: number;
  communityPastoral?: {
    id: string;
    name?: string;
    globalPastoral?: {
      id: string;
      name: string;
    };
  };
}

interface PastoralOption {
  id: string;
  name: string;
  communityId: string;
}

interface Event {
  id: string;
  title: string;
  description?: string;
  type: string;
  startDate: string;
  endDate?: string;
  location?: string;
  isRecurring: boolean;
  maxParticipants?: number;
  isPublic: boolean;
  status: string;
  community: Community;
  eventPastorals?: EventPastoralSummary[];
  _count: {
    participants: number;
  };
}

type SortField = 'title' | 'startDate' | 'type' | 'status' | 'community';

const toLocalInputValue = (date: Date) => {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return localDate.toISOString().slice(0, 16);
};

/** Dia local 'AAAA-MM-DD' (as datas da duplicação são guardadas como 'AAAA-MM-DDTHH:mm') */
const toLocalDay = (date: Date) => toLocalInputValue(date).slice(0, 10);

const formatDate = (dateString: string) =>
  new Date(dateString).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const getPastoralName = (eventPastoral: EventPastoralSummary) =>
  eventPastoral.communityPastoral?.globalPastoral?.name ||
  eventPastoral.communityPastoral?.name ||
  'Pastoral';

const EventsPage: React.FC = () => {
  const [events, setEvents] = useState<Event[]>([]);
  const [pastorals, setPastorals] = useState<PastoralOption[]>([]);
  // Primeira carga de eventos concluída (com ou sem erro) e o erro da última carga
  const [eventsLoaded, setEventsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [editingEvent, setEditingEvent] = useState<Event | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<Event | null>(null);
  const [initialEventStartDate, setInitialEventStartDate] = useState('');
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [duplicateCopyTeam, setDuplicateCopyTeam] = useState(false);
  const duplicateLock = useSubmitLock();
  const [filterType, setFilterType] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterCommunity, setFilterCommunity] = useState('');
  // Nome da comunidade do filtro (o seletor busca no servidor; não há lista inteira)
  const [filterCommunityInfo, setFilterCommunityInfo] = useState<{ name: string; parishName?: string } | null>(null);
  // Recorte temporal da visão Lista: próximos (padrão), anteriores ou todos
  const [periodFilter, setPeriodFilter] = useState<'upcoming' | 'past' | 'all'>('upcoming');
  // Anteriores/Todos: quantos meses de histórico pedir ao servidor ("Ver mais antigos" amplia)
  const [historyMonths, setHistoryMonths] = useState(12);

  // Arrastar para reagendar: apenas coordenação (o backend valida o escopo)
  const { user: currentUser } = useAuth();
  const canDragEvents = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR', 'PASTORAL_COORDINATOR']
    .includes(currentUser?.role ?? '');
  // Fiel/voluntário: agenda somente leitura (criar/editar/excluir é da
  // coordenação de pastoral para cima — o backend já barra, a UI esconde)
  const canManageEvents = canDragEvents;

  // Mini-calendário lateral: data clicada navega o calendário principal
  const [miniDate, setMiniDate] = useState<Date | null>(null);

  // Agenda fixa (Missa/Confissão/Adoração/Terço) sobreposta ao calendário
  const [fixedOccurrences, setFixedOccurrences] = useState<FixedOccurrence[]>([]);
  // Detalhe de uma ocorrência da agenda fixa (inclui "Não haverá" + motivo)
  const [selectedFixed, setSelectedFixed] = useState<FixedOccurrence | null>(null);
  const [showFixed, setShowFixed] = useState(true);
  const [calendarRange, setCalendarRange] = useState<{ from: Date; to: Date } | null>(null);
  // Plataforma (país inteiro): a agenda fixa só com uma comunidade escolhida
  const fixedNeedsCommunity = currentUser?.role === 'SYSTEM_ADMIN' && !filterCommunity;

  // Falha ao carregar a agenda fixa: aviso com "Tentar de novo" (não some calada)
  const [fixedError, setFixedError] = useState<string | null>(null);
  const [fixedReload, setFixedReload] = useState(0);

  // Navegando rápido entre meses, só a resposta do mês exibido vale
  const latestFixed = useLatestRequest();
  useEffect(() => {
    if (!calendarRange) return;
    const isLatest = latestFixed();
    setFixedError(null);
    if (!showFixed || fixedNeedsCommunity) {
      setFixedOccurrences([]);
      return;
    }
    const token = localStorage.getItem('token');
    axios
      .get(`${API_URL}/mass-schedules/occurrences`, {
        headers: { Authorization: `Bearer ${token}` },
        params: {
          from: calendarRange.from.toISOString(),
          to: calendarRange.to.toISOString(),
          communityId: filterCommunity || undefined,
        },
      })
      .then((res) => {
        if (isLatest()) setFixedOccurrences(res.data || []);
      })
      .catch((error) => {
        if (!isLatest()) return;
        setFixedOccurrences([]);
        setFixedError(getErrorMessage(error, 'Não foi possível carregar os horários fixos'));
      });
  }, [calendarRange, showFixed, filterCommunity, fixedNeedsCommunity, latestFixed, fixedReload]);
  // Preferência de visualização persistida por página
  const [viewMode, setViewModeState] = useState<'calendar' | 'table'>(
    () => (localStorage.getItem('parish:viewMode:events') === 'table' ? 'table' : 'calendar'),
  );
  const setViewMode = (mode: 'calendar' | 'table') => {
    setViewModeState(mode);
    localStorage.setItem('parish:viewMode:events', mode);
  };
  const [sortField, setSortField] = useState<SortField>('startDate');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [selectedEvents, setSelectedEvents] = useState<string[]>([]);

  // Filtro, período ou tamanho da página mudou: volta para a 1ª página
  useEffect(() => {
    setCurrentPage(1);
  }, [filterType, filterStatus, filterCommunity, periodFilter, itemsPerPage]);

  // A seleção vale só para o que está na tela: some ao trocar de página ou de filtro
  useEffect(() => {
    setSelectedEvents([]);
  }, [currentPage, filterType, filterStatus, filterCommunity, periodFilter, itemsPerPage]);

  // Só o período visível vem do servidor (a agenda cresce toda semana): no
  // calendário, o intervalo exibido (com folga para trás, para o evento longo
  // ainda em curso, e 7 dias à frente); na Lista, os próximos (com a mesma
  // folga) ou o histórico dos últimos meses
  const eventsWindow = useMemo(() => {
    if (viewMode === 'calendar') {
      if (!calendarRange) return null;
      return {
        from: new Date(calendarRange.from.getTime() - LONG_EVENT_LOOKBACK_MS).toISOString(),
        to: new Date(calendarRange.to.getTime() + 7 * DAY_MS).toISOString(),
      };
    }
    const today = startOfToday();
    if (periodFilter === 'upcoming') {
      return { from: new Date(today.getTime() - LONG_EVENT_LOOKBACK_MS).toISOString(), to: undefined };
    }
    const since = new Date(today);
    since.setMonth(since.getMonth() - historyMonths);
    return {
      from: since.toISOString(),
      to: periodFilter === 'past' ? new Date(today.getTime() + DAY_MS).toISOString() : undefined,
    };
  }, [viewMode, calendarRange, periodFilter, historyMonths]);
  const windowFrom = eventsWindow?.from;
  const windowTo = eventsWindow?.to;

  const latestEvents = useLatestRequest();
  const fetchData = useCallback(async () => {
    if (!windowFrom) return;
    const isLatest = latestEvents();
    try {
      const token = localStorage.getItem('token');
      const res = await axios.get(`${API_URL}/events`, {
        headers: { Authorization: `Bearer ${token}` },
        params: { from: windowFrom, to: windowTo, communityId: filterCommunity || undefined },
      });
      if (!isLatest()) return;
      setEvents(isPagedResponse<Event>(res.data) ? res.data.items : res.data);
      setLoadError(null);
    } catch (error) {
      if (!isLatest()) return;
      setLoadError(getErrorMessage(error, 'Não foi possível carregar os eventos'));
    } finally {
      if (isLatest()) setEventsLoaded(true);
    }
  }, [windowFrom, windowTo, filterCommunity, latestEvents]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  // Pastorais para vincular no cadastro do evento: carga à parte, a falha não esvazia a agenda
  useEffect(() => {
    const token = localStorage.getItem('token');
    axios
      .get(`${API_URL}/pastorals/community`, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) =>
        setPastorals(
          res.data.map((pastoral: any) => ({
            id: pastoral.id,
            name: pastoral.globalPastoral?.name || pastoral.name,
            communityId: pastoral.communityId,
          })),
        ),
      )
      .catch((error) => {
        notify.error(getErrorMessage(error, 'Não foi possível carregar as pastorais para vincular aos eventos'));
      });
  }, []);

  const closeCreateModal = () => {
    setShowModal(false);
    setEditingEvent(null);
    setInitialEventStartDate('');
  };

  const openNewEventModal = () => {
    setEditingEvent(null);
    setInitialEventStartDate('');
    setShowModal(true);
  };

  const handleEdit = (event: Event) => {
    setEditingEvent(event);
    setInitialEventStartDate('');
    setShowDetailModal(false);
    setShowModal(true);
  };

  const handleDelete = async (event: Event) => {
    const confirmed = await confirmAction({
      title: `Excluir o evento "${event.title}"?`,
      text: `${formatDate(event.startDate)} — ${event.community?.name ?? 'comunidade'}. O evento sai da agenda do painel e do app dos fiéis.`,
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!confirmed) {
      return;
    }

    try {
      const token = localStorage.getItem('token');
      await axios.delete(`${API_URL}/events/${event.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      notify.success('Evento excluído com sucesso!');
      setShowDetailModal(false);
      setSelectedEvents((selected) => selected.filter((eventId) => eventId !== event.id));
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir o evento'));
    }
  };

  const handleEventClick = (event: Event) => {
    setSelectedEvent(event);
    setShowDetailModal(true);
  };

  const handleDateClick = (date: Date) => {
    // Fiel/voluntário: agenda somente leitura — clicar na data não cria evento
    if (!canManageEvents) return;
    setEditingEvent(null);
    setInitialEventStartDate(toLocalInputValue(date));
    setShowModal(true);
  };

  const handleDuplicateClick = () => {
    setShowDetailModal(false);
    setShowDuplicateModal(true);
    setDuplicateCopyTeam(false);
  };

  const handleCalendarSelect = (date: Date) => {
    if (!selectedEvent) {
      return;
    }

    // Uma data por dia: a seleção é pelo DIA, e a hora (ajustável na lista)
    // não conta — clicar de novo no dia desmarca mesmo depois de mudar a hora
    const day = toLocalDay(date);
    const alreadySelected = selectedDates.some((selectedDate) => selectedDate.startsWith(day));
    if (!alreadySelected && selectedDates.length >= MAX_DUPLICATE_DATES) {
      notify.warning(`Escolha no máximo ${MAX_DUPLICATE_DATES} datas por vez.`);
      return;
    }
    const originalTime = toLocalInputValue(new Date(selectedEvent.startDate)).slice(11, 16);
    setSelectedDates((dates) =>
      alreadySelected
        ? dates.filter((selectedDate) => !selectedDate.startsWith(day))
        : [...dates, `${day}T${originalTime}`].sort(),
    );
  };

  const handleTimeChange = (oldDate: string, newTime: string) => {
    const newDateStr = `${oldDate.slice(0, 10)}T${newTime}`;
    setSelectedDates((dates) => dates.map((selectedDate) => (selectedDate === oldDate ? newDateStr : selectedDate)));
  };

  const handleDuplicate = () => duplicateLock.run(async () => {
    if (!selectedEvent || selectedDates.length === 0) {
      return;
    }
    // Hora apagada no campo fica como "aaaa-mm-ddT": não dá para enviar
    if (selectedDates.some((selectedDate) => !/T\d{2}:\d{2}$/.test(selectedDate))) {
      notify.warning('Informe a hora de todas as datas.');
      return;
    }

    // Horário local do navegador → instante com fuso (A19): sem o 'Z' o
    // servidor gravava a hora como UTC e o evento aparecia 3h mais cedo
    const sentDates = selectedDates.map((selectedDate) => ({
      local: selectedDate,
      iso: new Date(selectedDate).toISOString(),
    }));
    try {
      const token = localStorage.getItem('token');
      const response = await axios.post(
        `${API_URL}/events/${selectedEvent.id}/duplicate`,
        { dates: sentDates.map((date) => date.iso), copyTeam: duplicateCopyTeam },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      const failedDates: string[] = Array.isArray(response.data?.failedDates) ? response.data.failedDates : [];
      fetchData();
      if (failedDates.length > 0) {
        // Só as datas que falharam continuam marcadas, para tentar de novo
        setSelectedDates(sentDates.filter((date) => failedDates.includes(date.iso)).map((date) => date.local));
        notify.warning(`${response.data.message}. As datas que faltaram continuam marcadas para tentar de novo.`);
        return;
      }

      notify.success(response.data.message);
      setShowDuplicateModal(false);
      setSelectedDates([]);
      setDuplicateCopyTeam(false);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível duplicar o evento'));
    }
  });

  const filteredEvents = events.filter((event) => {
    const matchesType = !filterType || event.type === filterType;
    const matchesStatus = !filterStatus || event.status === filterStatus;
    const matchesCommunity = !filterCommunity || event.community?.id === filterCommunity;
    return matchesType && matchesStatus && matchesCommunity;
  });

  // Dias com evento (pontinhos no mini-calendário)
  const eventDays = useMemo(() => {
    const days = new Set<string>();
    for (const event of filteredEvents) {
      const date = new Date(event.startDate);
      days.add(`${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`);
    }
    return days;
  }, [filteredEvents]);

  /** Reagendar via arrastar-e-soltar: confirma, aplica o PATCH e recarrega */
  const handleCalendarEventDrop = async (
    event: { id: string; title: string; startDate: string; endDate?: string },
    newStart: Date,
  ): Promise<boolean> => {
    const when = newStart.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    const confirmed = await confirm.action('Reagendar evento', `Mover "${event.title}" para ${when}?`, 'Reagendar');
    if (!confirmed) return false;

    try {
      const token = localStorage.getItem('token');
      // Preserva a duração original quando o evento tem horário de término
      const duration = event.endDate
        ? new Date(event.endDate).getTime() - new Date(event.startDate).getTime()
        : null;
      await axios.patch(
        `${API_URL}/events/${event.id}`,
        {
          startDate: newStart.toISOString(),
          ...(duration !== null ? { endDate: new Date(newStart.getTime() + duration).toISOString() } : {}),
        },
        { headers: { Authorization: `Bearer ${token}` } },
      );
      notify.success('Evento reagendado!');
      fetchData();
      return true;
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível reagendar o evento'));
      return false;
    }
  };

  /** O usuário vê mais de uma comunidade? (só a contagem, sem baixar a lista) */
  const hasSeveralCommunities = async () => {
    try {
      const token = localStorage.getItem('token');
      const res = await axios.get(`${API_URL}/communities`, {
        headers: { Authorization: `Bearer ${token}` },
        params: { page: 1, pageSize: 2 },
      });
      return isPagedResponse(res.data) ? res.data.total > 1 : Array.isArray(res.data) && res.data.length > 1;
    } catch {
      return false;
    }
  };

  /** Exporta a agenda em .ics (Google Calendar, Outlook, Apple Calendar) */
  const handleExportIcs = async () => {
    // Escopo amplo sem comunidade escolhida: o backend limita a agenda fixa
    // (Missas, Confissões, Adoração, Terço) aos próximos 2 meses — avisa antes
    const broadScope =
      !filterCommunity &&
      (['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN'].includes(currentUser?.role ?? '') ||
        (await hasSeveralCommunities()));
    if (broadScope) {
      const proceed = await confirm.action(
        'Exportar todas as comunidades?',
        (currentUser?.role === 'SYSTEM_ADMIN'
          ? 'Com "Todas as comunidades", os horários fixos (Missas, Confissões, Adoração e Terço) ficam fora do ' +
            'arquivo; os eventos vão completos. Para incluí-los, escolha uma comunidade no filtro antes de exportar.'
          : 'Com "Todas as comunidades", os horários fixos (Missas, Confissões, Adoração e Terço) saem só para os ' +
            'próximos 2 meses; os eventos vão completos. Para a agenda fixa do ano inteiro, escolha uma comunidade ' +
            'no filtro antes de exportar.'),
        'Exportar assim mesmo',
        'Escolher comunidade',
      );
      if (!proceed) return;
    }
    try {
      const token = localStorage.getItem('token');
      const res = await axios.get(`${API_URL}/events/export.ics`, {
        headers: { Authorization: `Bearer ${token}` },
        params: { communityId: filterCommunity || undefined },
        responseType: 'blob',
        timeout: 120_000,
      });
      saveBlob(new Blob([res.data], { type: 'text/calendar' }), 'agenda-paroquial.ics');
      notify.success('Agenda exportada! Importe o .ics no Google Calendar, Outlook ou Apple Calendar.');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível exportar a agenda'));
    }
  };

  // A visão Lista mostra por padrão apenas os próximos eventos; o filtro de
  // período permite ver os anteriores ou todos. O calendário não é afetado.
  const now = Date.now();
  const isPastEvent = (event: Event) =>
    new Date(event.endDate || event.startDate).getTime() < now;
  const tableEvents = filteredEvents.filter((event) => {
    if (periodFilter === 'all') return true;
    return periodFilter === 'past' ? isPastEvent(event) : !isPastEvent(event);
  });

  const sortedEvents = [...tableEvents].sort((a, b) => {
    let comparison = 0;
    switch (sortField) {
      case 'title':
        comparison = a.title.localeCompare(b.title);
        break;
      case 'startDate':
        comparison = new Date(a.startDate).getTime() - new Date(b.startDate).getTime();
        break;
      case 'type':
        comparison = a.type.localeCompare(b.type);
        break;
      case 'status':
        comparison = a.status.localeCompare(b.status);
        break;
      case 'community':
        comparison = a.community.name.localeCompare(b.community.name);
        break;
    }
    return sortDirection === 'asc' ? comparison : -comparison;
  });

  const totalPages = Math.ceil(sortedEvents.length / itemsPerPage);
  // Depois de excluir os últimos itens, a página atual pode não existir mais
  const page = Math.min(currentPage, Math.max(1, totalPages));
  const paginatedEvents = sortedEvents.slice((page - 1) * itemsPerPage, page * itemsPerPage);
  const allPageSelected =
    paginatedEvents.length > 0 && paginatedEvents.every((event) => selectedEvents.includes(event.id));

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection((direction) => (direction === 'asc' ? 'desc' : 'asc'));
      return;
    }

    setSortField(field);
    setSortDirection('asc');
  };

  const getSortMarker = (field: SortField) => {
    if (sortField !== field) {
      return '';
    }
    return sortDirection === 'asc' ? ' ↑' : ' ↓';
  };

  // Ordenar pelo teclado: o botão ocupa o cabeçalho e aria-sort diz a ordem atual
  const renderSortableHeader = (field: SortField, label: string) => (
    <th
      className="sortable"
      aria-sort={sortField === field ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      <button type="button" className="events-sort-button" onClick={() => handleSort(field)}>
        {label}
        <span aria-hidden="true">{getSortMarker(field)}</span>
      </button>
    </th>
  );

  const handleSelectAll = (checked: boolean) => {
    setSelectedEvents(checked ? paginatedEvents.map((event) => event.id) : []);
  };

  const handleSelectEvent = (id: string, checked: boolean) => {
    setSelectedEvents((selected) => (checked ? [...selected, id] : selected.filter((eventId) => eventId !== id)));
  };

  const handleBulkDelete = async () => {
    if (selectedEvents.length === 0) {
      return;
    }

    const count = selectedEvents.length;
    const confirmed = await confirmAction({
      title: `Excluir ${count} evento(s)?`,
      text: 'Os eventos selecionados saem da agenda do painel e do app dos fiéis.',
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!confirmed) {
      return;
    }

    // Um por um, sem parar no primeiro erro: no fim a lista é recarregada e a
    // seleção limpa, mesmo que parte não tenha sido excluída
    const token = localStorage.getItem('token');
    const result = await runEach(selectedEvents, (id) =>
      axios.delete(`${API_URL}/events/${id}`, { headers: { Authorization: `Bearer ${token}` } }),
    );
    if (result.done.length > 0) {
      notify.success(`${result.done.length} evento(s) excluído(s).`);
    }
    if (result.failed.length > 0) {
      notify.error(
        `${result.failed.length} evento(s) não puderam ser excluídos: ${getErrorMessage(result.failed[0].error, 'erro ao excluir')}`,
      );
    }
    setSelectedEvents([]);
    fetchData();
  };

  const closeDuplicateModal = () => {
    setShowDuplicateModal(false);
    setSelectedDates([]);
    setDuplicateCopyTeam(false);
  };

  const detailDialog = useDialog({ open: showDetailModal && !!selectedEvent, onClose: () => setShowDetailModal(false) });
  const fixedDialog = useDialog({ open: !!selectedFixed, onClose: () => setSelectedFixed(null) });
  const duplicateDialog = useDialog({
    open: showDuplicateModal && !!selectedEvent,
    onClose: closeDuplicateModal,
    isDirty: selectedDates.length > 0,
  });

  const exportToCSV = () => {
    const headers = ['Título', 'Tipo', 'Data de início', 'Local', 'Comunidade', 'Situação', 'Participantes'];
    const rows = sortedEvents.map((event) => [
      event.title,
      getEventTypeLabel(event.type),
      formatDate(event.startDate),
      event.location || '',
      event.community.name,
      getEventStatusLabel(event.status),
      event._count.participants,
    ]);

    // Excel pt-BR: ';', BOM UTF-8 e aspas escapadas (ux-web-18)
    downloadCsv('eventos', headers, rows);
  };

  return (
    <div className="events-page">
      <div className="events-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="calendario-liturgico" /> Eventos</h1>
        {canManageEvents && (
          <button className="btn-new-event" onClick={openNewEventModal}>
            + Novo evento
          </button>
        )}
      </div>

      <div className="events-controls">
        <div className="events-filters">
          <SearchSelect
            options={eventTypes.map((type) => ({ value: type.value, label: type.label, icon: colorDot(type.color) }))}
            value={filterType}
            onChange={setFilterType}
            placeholder="Todos os tipos"
            allOption
            searchPlaceholder="Buscar tipo..."
            ariaLabel="Filtrar por tipo"
          />
          <SearchSelect
            options={eventStatuses.map((status) => ({ value: status.value, label: status.label, icon: colorDot(status.color) }))}
            value={filterStatus}
            onChange={setFilterStatus}
            placeholder="Todas as situações"
            allOption
            searchPlaceholder="Buscar situação..."
            ariaLabel="Filtrar por situação"
          />
          <CommunitySearchSelect
            ariaLabel="Filtrar por comunidade"
            value={filterCommunity}
            onChange={(id, community) => {
              setFilterCommunity(id);
              setFilterCommunityInfo(community ? { name: community.name, parishName: community.parish?.name } : null);
            }}
            placeholder="Todas as comunidades"
            allOption
            searchPlaceholder="Buscar comunidade pelo nome ou cidade"
            selectedLabel={filterCommunityInfo?.name}
          />
        </div>

        {/* Fora do mini-calendário lateral, que some abaixo de 1100 px: exportar vale em qualquer tela */}
        <div className="events-view-actions">
          <button type="button" className="ui-btn ui-btn--outline" onClick={handleExportIcs}>
            Exportar agenda (.ics)
          </button>
          <div className="view-toggle" role="group" aria-label="Forma de ver a agenda">
            <button
              type="button"
              className={`view-toggle-btn ${viewMode === 'calendar' ? 'active' : ''}`}
              aria-pressed={viewMode === 'calendar'}
              onClick={() => setViewMode('calendar')}
            >
              Calendário
            </button>
            <button
              type="button"
              className={`view-toggle-btn ${viewMode === 'table' ? 'active' : ''}`}
              aria-pressed={viewMode === 'table'}
              onClick={() => setViewMode('table')}
            >
              Lista
            </button>
          </div>
        </div>
      </div>

      {(filterCommunity || filterType || filterStatus) && (
        <div className="active-filters-banner">
          <div className="active-filters-content">
            <span className="filter-label">Filtros ativos:</span>
            {filterCommunity && (
              <span className="filter-badge filter-badge-community">
                Comunidade:{' '}
                {filterCommunityInfo?.parishName
                  ? `${filterCommunityInfo.parishName} - ${filterCommunityInfo.name}`
                  : filterCommunityInfo?.name}
                <button
                  aria-label="Remover filtro de comunidade"
                  className="filter-remove"
                  onClick={() => {
                    setFilterCommunity('');
                    setFilterCommunityInfo(null);
                  }}
                >
                  ×
                </button>
              </span>
            )}
            {filterType && (
              <span className="filter-badge filter-badge-type">
                Tipo: {getEventTypeLabel(filterType)}
                <button aria-label="Remover filtro de tipo" className="filter-remove" onClick={() => setFilterType('')}>
                  ×
                </button>
              </span>
            )}
            {filterStatus && (
              <span className="filter-badge filter-badge-status">
                Situação: {getEventStatusLabel(filterStatus)}
                <button aria-label="Remover filtro de situação" className="filter-remove" onClick={() => setFilterStatus('')}>
                  ×
                </button>
              </span>
            )}
            <button
              className="btn-clear-all-filters"
              onClick={() => {
                setFilterCommunity('');
                setFilterCommunityInfo(null);
                setFilterType('');
                setFilterStatus('');
              }}
            >
              Limpar todos
            </button>
          </div>
          <div className="filter-results-count">{filteredEvents.length} evento(s) encontrado(s)</div>
        </div>
      )}

      {loadError && <ErrorState compact message={loadError} onRetry={() => void fetchData()} />}

      {viewMode === 'calendar' ? (
        <div className="calendar-layout">
          {/* Mini-calendário lateral: navegação rápida + pontinhos nos dias com evento */}
          <aside className="calendar-side">
            <Calendar
              locale="pt-BR"
              value={miniDate}
              onChange={(value) => {
                const date = Array.isArray(value) ? value[0] : value;
                if (date instanceof Date) setMiniDate(date);
              }}
              tileContent={({ date, view }) =>
                view === 'month' && eventDays.has(`${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`) ? (
                  <span className="mini-cal-dot" />
                ) : null
              }
            />
            <p className="mini-cal-hint">
              Clique numa data para navegar. O arquivo de "Exportar agenda (.ics)" pode ser importado no Google
              Calendar, Outlook ou iPhone.
            </p>
          </aside>

          <div className="calendar-main">
            {/* Legenda clicável por tipo (padrão de mercado): clique filtra o calendário */}
            <div className="calendar-legend" role="group" aria-label="Filtrar o calendário por tipo">
              {eventTypes.map((type) => (
                <button
                  key={type.value}
                  type="button"
                  aria-pressed={filterType === type.value}
                  className={`legend-item ${filterType === type.value ? 'active' : filterType ? 'dimmed' : ''}`}
                  onClick={() => setFilterType(filterType === type.value ? '' : type.value)}
                  title={filterType === type.value ? 'Clique para limpar o filtro' : `Mostrar apenas: ${type.label}`}
                >
                  <span className="legend-dot" style={{ background: type.color }} />
                  {type.label}
                </button>
              ))}
              {/* Toggle da agenda fixa (Missa/Confissão/Adoração/Terço) */}
              <button
                type="button"
                aria-pressed={showFixed}
                className={`legend-item ${showFixed ? 'active' : 'dimmed'}`}
                onClick={() => setShowFixed((value) => !value)}
                title={showFixed ? 'Ocultar a agenda fixa' : 'Mostrar a agenda fixa'}
              >
                🕐 Agenda fixa
              </button>
            </div>
            {showFixed && fixedNeedsCommunity && (
              <p className="calendar-drag-hint">
                Escolha uma comunidade no filtro para ver os horários fixos (Missas, Confissões, Adoração e Terço).
              </p>
            )}
            {showFixed && fixedError && (
              <ErrorState compact message={fixedError} onRetry={() => setFixedReload((count) => count + 1)} />
            )}
            <EventCalendar
              events={filteredEvents}
              onEventClick={handleEventClick}
              onDateClick={handleDateClick}
              editable={canDragEvents}
              onEventDrop={handleCalendarEventDrop}
              focusDate={miniDate}
              fixedOccurrences={showFixed ? fixedOccurrences : []}
              onRangeChange={(from, to) => setCalendarRange({ from, to })}
              onFixedClick={setSelectedFixed}
            />
            {canDragEvents && (
              <p className="calendar-drag-hint calendar-drag-hint--drag">
                Dica: arraste um evento para outra data para reagendá-lo.
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="events-table-container entity-table">
          <div className="table-actions">
            <div className="bulk-actions" style={selectedEvents.length === 0 ? { display: 'none' } : undefined}>
              {canManageEvents && selectedEvents.length > 0 && (
                <>
                  <span className="selected-count">{selectedEvents.length} selecionado(s)</span>
                  <button className="btn-bulk-delete" onClick={handleBulkDelete}>
                    Excluir selecionados
                  </button>
                  <button className="btn-clear-selection" onClick={() => setSelectedEvents([])}>
                    Limpar seleção
                  </button>
                </>
              )}
            </div>
            <div className="table-controls">
              <div className="period-toggle" role="group" aria-label="Período">
                {([
                  { value: 'upcoming', label: 'Próximos' },
                  { value: 'past', label: 'Anteriores' },
                  { value: 'all', label: 'Todos' },
                ] as const).map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`period-toggle-btn ${periodFilter === option.value ? 'active' : ''}`}
                    aria-pressed={periodFilter === option.value}
                    onClick={() => {
                      setPeriodFilter(option.value);
                      // Anteriores: mais recentes primeiro; próximos: mais próximos primeiro
                      setSortField('startDate');
                      setSortDirection(option.value === 'past' ? 'desc' : 'asc');
                    }}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <button className="btn-export" onClick={exportToCSV}>
                Exportar CSV
              </button>
              <select
                value={itemsPerPage}
                onChange={(event) => setItemsPerPage(Number(event.target.value))}
                className="items-per-page"
                aria-label="Eventos por página"
              >
                <option value={10}>10 por página</option>
                <option value={25}>25 por página</option>
                <option value={50}>50 por página</option>
                <option value={100}>100 por página</option>
              </select>
            </div>
          </div>

          <table className="events-table">
            <thead>
              <tr>
                <th className="checkbox-col">
                  <input
                    type="checkbox"
                    aria-label="Selecionar todos os eventos da página"
                    checked={allPageSelected}
                    onChange={(event) => handleSelectAll(event.target.checked)}
                  />
                </th>
                {renderSortableHeader('title', 'Título')}
                {renderSortableHeader('type', 'Tipo')}
                {renderSortableHeader('startDate', 'Data')}
                <th>Local</th>
                {renderSortableHeader('community', 'Comunidade')}
                {renderSortableHeader('status', 'Situação')}
                <th>Participantes</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {paginatedEvents.map((event) => (
                <tr key={event.id} className={selectedEvents.includes(event.id) ? 'selected' : ''}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Selecionar ${event.title}`}
                      checked={selectedEvents.includes(event.id)}
                      onChange={(inputEvent) => handleSelectEvent(event.id, inputEvent.target.checked)}
                    />
                  </td>
                  <td className="title-cell">
                    <div>
                      <button
                        type="button"
                        className="ui-link-button event-title-link"
                        onClick={(clickEvent) => {
                          clickEvent.stopPropagation();
                          handleEventClick(event);
                        }}
                      >
                        {event.title}
                      </button>
                      {event.eventPastorals && event.eventPastorals.length > 0 && (
                        <small style={{ display: 'block', color: '#6b7280' }}>
                          {event.eventPastorals
                            .map(
                              (eventPastoral) =>
                                `${getPastoralName(eventPastoral)}${
                                  eventPastoral.requiredPeople ? ` (${eventPastoral.requiredPeople} vagas)` : ''
                                }`,
                            )
                            .join(', ')}
                        </small>
                      )}
                    </div>
                  </td>
                  <td>
                    <span className="type-badge" style={{ backgroundColor: getEventTypeColor(event.type) }}>
                      {getEventTypeLabel(event.type)}
                    </span>
                  </td>
                  <td>{formatDate(event.startDate)}</td>
                  <td>{event.location || '-'}</td>
                  <td>{event.community.name}</td>
                  <td>
                    <span className="status-badge" style={{ backgroundColor: getEventStatusColor(event.status) }}>
                      {getEventStatusLabel(event.status)}
                    </span>
                  </td>
                  <td className="center">
                    {event._count.participants}
                    {event.maxParticipants && ` / ${event.maxParticipants}`}
                  </td>
                  <td className="actions-cell">
                    {canManageEvents && (
                      <>
                        <button
                          type="button"
                          className="entity-icon-btn"
                          onClick={() => handleEdit(event)}
                          title="Editar"
                          aria-label={`Editar ${event.title}`}
                        >
                          <span aria-hidden="true">✏️</span>
                        </button>
                        <button
                          type="button"
                          className="entity-icon-btn danger"
                          onClick={() => handleDelete(event)}
                          title="Excluir"
                          aria-label={`Excluir ${event.title}`}
                        >
                          <span aria-hidden="true">🗑️</span>
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {!eventsLoaded ? (
            <LoadingState compact label="Carregando eventos…" />
          ) : (
            paginatedEvents.length === 0 &&
            !loadError && (
              <EmptyState
                compact
                title={periodFilter === 'upcoming' ? 'Nenhum evento futuro' : 'Nenhum evento encontrado para este filtro'}
                description={
                  periodFilter === 'upcoming' ? 'Use "Anteriores" ou "Todos" para ver o histórico.' : undefined
                }
                action={canManageEvents ? { label: '+ Novo evento', onClick: openNewEventModal } : undefined}
              />
            )
          )}

          {periodFilter !== 'upcoming' && eventsWindow && (
            <p className="events-history-hint">
              Mostrando eventos desde {new Date(eventsWindow.from).toLocaleDateString('pt-BR')}.{' '}
              <button type="button" className="ui-link-button" onClick={() => setHistoryMonths((months) => months + 12)}>
                Ver mais antigos
              </button>
            </p>
          )}

          {totalPages > 1 && (
            <div className="pagination">
              <button aria-label="Primeira página" className="pagination-btn" onClick={() => setCurrentPage(1)} disabled={page === 1}>
                {'<<'}
              </button>
              <button aria-label="Página anterior"
                className="pagination-btn"
                onClick={() => setCurrentPage(page - 1)}
                disabled={page === 1}
              >
                {'<'}
              </button>
              <span className="pagination-info">
                Página {page} de {totalPages} ({sortedEvents.length} eventos)
              </span>
              <button aria-label="Próxima página"
                className="pagination-btn"
                onClick={() => setCurrentPage(page + 1)}
                disabled={page === totalPages}
              >
                {'>'}
              </button>
              <button aria-label="Última página"
                className="pagination-btn"
                onClick={() => setCurrentPage(totalPages)}
                disabled={page === totalPages}
              >
                {'>>'}
              </button>
            </div>
          )}

        </div>
      )}

      {showDetailModal && selectedEvent && (
        <div className="modal-overlay" {...detailDialog.overlayProps}>
          <div className="modal-content event-detail-modal" {...detailDialog.dialogProps}>
            <button type="button" aria-label="Fechar" className="modal-close" onClick={() => setShowDetailModal(false)}>
              ×
            </button>

            <div className="event-detail-header">
              <h2 {...detailDialog.titleProps}>{selectedEvent.title}</h2>
              <span className="event-status-badge" style={{ backgroundColor: getEventStatusColor(selectedEvent.status) }}>
                {getEventStatusLabel(selectedEvent.status)}
              </span>
            </div>

            <div className="event-detail-body">
              <div className="detail-row">
                <strong>Tipo:</strong>
                <span>{getEventTypeLabel(selectedEvent.type)}</span>
              </div>

              {selectedEvent.description && (
                <div className="detail-row">
                  <strong>Descrição:</strong>
                  <p>{selectedEvent.description}</p>
                </div>
              )}

              <div className="detail-row">
                <strong>Início:</strong>
                <span>{formatDate(selectedEvent.startDate)}</span>
              </div>

              {selectedEvent.endDate && (
                <div className="detail-row">
                  <strong>Fim:</strong>
                  <span>{formatDate(selectedEvent.endDate)}</span>
                </div>
              )}

              {selectedEvent.location && (
                <div className="detail-row">
                  <strong>Local:</strong>
                  <span>{selectedEvent.location}</span>
                </div>
              )}

              <div className="detail-row">
                <strong>Comunidade:</strong>
                <span>
                  {selectedEvent.community.name}
                  {selectedEvent.community.parish && ` - ${selectedEvent.community.parish.name}`}
                </span>
              </div>

              {selectedEvent.eventPastorals && selectedEvent.eventPastorals.length > 0 && (
                <div className="detail-row">
                  <strong>Pastorais:</strong>
                  <span>
                    {selectedEvent.eventPastorals
                      .map(
                        (eventPastoral) =>
                          `${getPastoralName(eventPastoral)}${
                            eventPastoral.requiredPeople ? ` (${eventPastoral.requiredPeople} vagas)` : ''
                          }`,
                      )
                      .join(', ')}
                  </span>
                </div>
              )}

              {selectedEvent.maxParticipants && (
                <div className="detail-row">
                  <strong>Participantes:</strong>
                  <span>
                    {selectedEvent._count.participants} / {selectedEvent.maxParticipants} inscritos
                  </span>
                </div>
              )}

              <div className="detail-row">
                <strong>Visibilidade:</strong>
                <span>{selectedEvent.isPublic ? 'Público' : 'Privado'}</span>
              </div>
            </div>

            {canManageEvents && (
              <div className="event-detail-actions">
                <button className="btn-edit" onClick={() => handleEdit(selectedEvent)}>
                  Editar
                </button>
                <button className="btn-duplicate" onClick={handleDuplicateClick}>
                  Duplicar
                </button>
                <button className="btn-delete" onClick={() => handleDelete(selectedEvent)}>
                  Excluir
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {selectedFixed && (
        <div className="modal-overlay" {...fixedDialog.overlayProps}>
          <div className="modal-content event-detail-modal fixed-occ-modal" {...fixedDialog.dialogProps}>
            <button
              type="button"
              className="modal-close"
              onClick={() => setSelectedFixed(null)}
              aria-label="Fechar"
              data-autofocus
            >
              ×
            </button>
            <div className="event-detail-header">
              <h2 {...fixedDialog.titleProps} className="fixed-occ-title">
                {selectedFixed.title}
              </h2>
              <span
                className="event-status-badge"
                style={{ backgroundColor: selectedFixed.cancelled ? '#b02a37' : '#64748b' }}
              >
                {selectedFixed.cancelled ? 'Não haverá' : 'Agenda fixa'}
              </span>
            </div>
            <div className="event-detail-body">
              <div className="detail-row">
                <strong>Data:</strong>
                <span>
                  {new Date(`${selectedFixed.start.slice(0, 10)}T12:00:00`).toLocaleDateString('pt-BR', {
                    weekday: 'long',
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                  })}{' '}
                  às {selectedFixed.start.slice(11, 16)}
                </span>
              </div>
              {selectedFixed.community?.name && (
                <div className="detail-row">
                  <strong>Comunidade:</strong>
                  <span>{selectedFixed.community.name}</span>
                </div>
              )}
              {selectedFixed.cancelled ? (
                <div className="detail-row fixed-occ-cancelled">
                  <strong>Não haverá neste dia</strong>
                  <span>Motivo: {selectedFixed.cancelReason || 'não informado'}</span>
                </div>
              ) : (
                <div className="detail-row">
                  <strong>Situação:</strong>
                  <span>Acontece normalmente</span>
                </div>
              )}
              {selectedFixed.notes && (
                <div className="detail-row">
                  <strong>Observação:</strong>
                  <span>{selectedFixed.notes}</span>
                </div>
              )}
            </div>
            {canManageEvents && (
              <p className="fixed-occ-hint">
                Para suspender ou reativar este horário, use a{' '}
                <Link
                  to={`/admin/fixed-schedule${
                    selectedFixed.community?.id ? `?community=${selectedFixed.community.id}` : ''
                  }`}
                >
                  Agenda fixa
                </Link>
                .
              </p>
            )}
          </div>
        </div>
      )}

      <CreateEventModal
        isOpen={showModal}
        onClose={closeCreateModal}
        onSuccess={() => {
          fetchData();
          closeCreateModal();
        }}
        onDataChanged={fetchData}
        defaultCommunity={filterCommunity && filterCommunityInfo ? { id: filterCommunity, name: filterCommunityInfo.name } : null}
        pastorals={pastorals}
        editingEvent={editingEvent}
        initialStartDate={initialEventStartDate}
      />

      {showDuplicateModal && selectedEvent && (
        <div className="modal-overlay" {...duplicateDialog.overlayProps}>
          <div className="modal-content duplicate-modal" {...duplicateDialog.dialogProps}>
            <button type="button" aria-label="Fechar" className="modal-close" onClick={closeDuplicateModal}>
              ×
            </button>

            <h2 {...duplicateDialog.titleProps}>Duplicar evento</h2>
            <p className="duplicate-info">
              Selecione as datas (até {MAX_DUPLICATE_DATES}) para duplicar o evento <strong>"{selectedEvent.title}"</strong>
            </p>

            <div className="duplicate-content">
              <div className="calendar-section">
                <Calendar
                  onChange={(value) => {
                    if (value instanceof Date) {
                      handleCalendarSelect(value);
                    }
                  }}
                  value={null}
                  minDate={new Date()}
                  locale="pt-BR"
                  tileClassName={({ date }) => {
                    const day = toLocalDay(date);
                    return selectedDates.some((selectedDate) => selectedDate.startsWith(day)) ? 'selected-date' : '';
                  }}
                />
              </div>

              {selectedDates.length > 0 ? (
                <div className="selected-dates-list">
                  <h4>Datas selecionadas ({selectedDates.length})</h4>
                  <ul>
                    {selectedDates.map((date) => {
                      // Pelo dia gravado, não pela hora: com a hora apagada o Date seria inválido
                      const dateText = date.slice(0, 10).split('-').reverse().join('/');

                      return (
                        // Chave pelo dia: trocar a hora não recria o campo (o foco fica nele)
                        <li key={date.slice(0, 10)}>
                          <div className="date-item">
                            <span className="date-text">{dateText}</span>
                            <TimeInput
                              aria-label={`Hora em ${dateText}`}
                              value={date.slice(11, 16)}
                              onChange={(newTime) => handleTimeChange(date, newTime)}
                            />
                          </div>
                          <button aria-label={`Remover ${dateText}`} type="button" className="btn-remove-date" onClick={() => setSelectedDates((dates) => dates.filter((selectedDate) => selectedDate !== date))}>
                            ×
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : (
                <div className="empty-dates">
                  <p>Nenhuma data selecionada</p>
                  <small>Clique nas datas do calendário para selecionar</small>
                </div>
              )}
            </div>

            <label className="duplicate-copy-team">
              <input
                type="checkbox"
                checked={duplicateCopyTeam}
                onChange={(event) => setDuplicateCopyTeam(event.target.checked)}
              />
              Repetir a mesma equipe da escala (os escalados precisarão confirmar a presença de novo)
            </label>

            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={closeDuplicateModal}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn-submit"
                onClick={handleDuplicate}
                disabled={selectedDates.length === 0 || duplicateLock.busy}
              >
                {duplicateLock.busy ? 'Duplicando…' : `Duplicar para ${selectedDates.length} data(s)`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default EventsPage;
