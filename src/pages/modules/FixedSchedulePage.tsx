import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import TitleIcon from '../../components/TitleIcon';
import api, { getErrorMessage } from '../../services/api';
import { notify, confirm } from '../../services/notification.service';
import { DateInput, TimeInput } from '../../components/DateInput';
import {
  CommunitySearchSelect,
  EmptyState,
  confirmAction,
  ErrorState,
  ModalCloseButton,
  SubmitButton,
  useDialog,
  useSubmitLock,
} from '../../components/ui';
import { isPagedResponse } from '../../utils/useDebouncedValue';
import {
  descreverRecorrencia,
  ehMensal,
  proximaOcorrencia,
  SEMANAS_DO_MES,
  type MassRecurrence,
} from '../../utils/recorrencia';
import { useAuth } from '../../contexts/AuthContext';
import { usePlanEntitlements } from '../../hooks/usePlanEntitlements';
import {
  DEFAULT_DURATION_MIN,
  SuspendDatesModal,
  TYPE_META,
  UpcomingWeekPanel,
  addDaysISO,
  hhmmToMinutes,
  isConfession,
  longDate,
  occDate,
  timeRange,
  todayISO,
  type FixedOccurrence,
} from './ScheduleSuspensions';
import { formatCivilDate } from '../../utils/dateFormat';
import './ModulePages.css';

// Papéis que gerenciam a agenda fixa (criam/editam). O coordenador de pastoral
// só pode GERAR ESCALA a partir de um horário já configurado.
const MANAGE_ROLES = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR'];

interface CommunityPastoral {
  id: string;
  name?: string;
  globalPastoral?: { id: string; name: string };
  communityId?: string;
  community?: { id: string; name: string };
}

interface MassPastoral {
  id: string;
  requiredPeople: number;
  communityPastoral: {
    id: string;
    communityId?: string;
    community?: { id: string; name: string } | null;
    globalPastoral?: { id: string; name: string } | null;
  };
}

interface MassSchedule {
  id: string;
  dayOfWeek: number | null;
  recurrence?: MassRecurrence;
  weeksOfMonth?: number[];
  dayOfMonth?: number | null;
  time: string;
  /** Fim (HH:MM), opcional — sem ele vale a duração padrão do tipo */
  endTime?: string | null;
  /** Em andamento agora (ocorrência de hoje, no fuso da comunidade), quando o backend informa */
  happeningNow?: boolean;
  type: 'MASS' | 'WORD_CELEBRATION' | 'CONFESSION' | 'ADORATION' | 'ROSARY';
  notes?: string | null;
  isSpecial: boolean;
  specialDate?: string | null;
  community: { id: string; name: string; parish?: { id: string; name: string } | null };
  pastorals?: MassPastoral[];
  /** Datas suspensas ("não haverá") de hoje a +60 dias */
  upcomingCancellations?: { date: string; reason: string | null }[];
}

interface SelectedPastoral {
  communityPastoralId: string;
  name: string;
  requiredPeople: number;
}

const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

/** Acima disso o painel da semana pede para escolher uma comunidade */
const WEEK_PANEL_MAX_COMMUNITIES = 5;

const pastoralName = (p: CommunityPastoral) => p.globalPastoral?.name || p.name || 'Pastoral';

/** "7:30" → "07:30" (horário legado sem o zero à esquerda); o resto fica como está. */
const normalizarHora = (time: string | null | undefined) => {
  const valor = String(time ?? '').trim();
  return /^\d:\d{2}$/.test(valor) ? `0${valor}` : valor;
};

/** "Missa · Domingo às 19:00": diz QUAL horário, para não confundir os vários do mesmo tipo */
const descreverHorario = (schedule: MassSchedule) => {
  const dia =
    schedule.isSpecial && schedule.specialDate ? formatCivilDate(schedule.specialDate) : descreverRecorrencia(schedule);
  return `${TYPE_META[schedule.type].label} · ${dia} às ${normalizarHora(schedule.time)}`;
};

const FixedSchedulePage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  // Plano grátis: a agenda fixa é livre, mas escala/pastorais são do plano completo —
  // sem o plano, some tudo que é de escala (e não se chama a rota paga de pendências)
  const { isLocked, ready: planoPronto } = usePlanEntitlements();
  const escalasBloqueadas = isLocked('schedules');
  const canManage = MANAGE_ROLES.includes(user?.role ?? '');
  // Coordenador de pastoral: vincula/desvincula a PRÓPRIA pastoral aos
  // horários (o backend valida que ele coordena a pastoral em questão)
  const isPastoralCoord = user?.role === 'PASTORAL_COORDINATOR';

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [schedules, setSchedules] = useState<MassSchedule[]>([]);
  // ?community=<id> abre já filtrado (atalho das Sugestões dos fiéis)
  const [searchParams] = useSearchParams();
  const [communityFilter, setCommunityFilter] = useState(() => searchParams.get('community') ?? '');
  // Nome e paróquia da comunidade do filtro (o seletor busca no servidor, sem lista inteira)
  const [filterInfo, setFilterInfo] = useState<{ name: string; parishId: string } | null>(null);
  // Plataforma (país inteiro): a agenda fixa só com uma comunidade escolhida
  const [needsCommunity, setNeedsCommunity] = useState(false);
  // Pároco sem nenhuma comunidade cadastrada (paróquia recém-aprovada)
  const [communityTotal, setCommunityTotal] = useState<number | null>(null);

  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<MassSchedule | null>(null);
  const [formParishId, setFormParishId] = useState('');
  const [formCommunityName, setFormCommunityName] = useState('');
  const [formBaseline, setFormBaseline] = useState('');
  const salvar = useSubmitLock();
  const [form, setForm] = useState({
    communityId: '',
    type: 'MASS' as MassSchedule['type'],
    dayOfWeek: 0,
    recurrence: 'WEEKLY' as MassRecurrence,
    weeksOfMonth: [] as number[],
    dayOfMonth: 13,
    time: '',
    endTime: '',
    notes: '',
    isSpecial: false,
    specialDate: '',
  });

  // Pastorais vinculadas ao horário fixo
  const [communityPastorals, setCommunityPastorals] = useState<CommunityPastoral[]>([]);
  const [selectedPastorals, setSelectedPastorals] = useState<SelectedPastoral[]>([]);

  // Pendencias: datas dos proximos 30 dias sem escala, por horario fixo
  const [pendingByMass, setPendingByMass] = useState<Record<string, string[]>>({});

  // Modal de gerar escala
  const [genTarget, setGenTarget] = useState<MassSchedule | null>(null);
  const [genDate, setGenDate] = useState('');
  const [generating, setGenerating] = useState(false);

  // Vincular a própria pastoral (coordenador de pastoral)
  const [myPastorals, setMyPastorals] = useState<CommunityPastoral[]>([]);
  const [linkTarget, setLinkTarget] = useState<MassSchedule | null>(null);
  const [linkPastoralId, setLinkPastoralId] = useState('');
  const [linkRequired, setLinkRequired] = useState('0');
  const [linking, setLinking] = useState(false);

  // Suspensão por data ("não haverá")
  const [suspendTarget, setSuspendTarget] = useState<MassSchedule | null>(null);
  const [weekRefresh, setWeekRefresh] = useState(0);
  // Contagem de datas suspensas quando a listagem não traz upcomingCancellations
  const [fallbackCancelled, setFallbackCancelled] = useState<Record<string, { date: string; reason: string | null }[]>>({});

  // Relógio do selo "Acontecendo agora" (atualiza a cada minuto)
  const [clock, setClock] = useState(() => Date.now());
  // Instante em que a lista chegou: o `happeningNow` do servidor só vale até o próximo tique do relógio
  const [liveLoadedAt, setLiveLoadedAt] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!isPastoralCoord) return;
    api
      .get('/pastorals/community/coordinated-by-me')
      .then((res) => setMyPastorals(res.data ?? []))
      .catch(() => setMyPastorals([]));
  }, [isPastoralCoord]);

  // Pendências de escala (rota do plano completo): fora da carga da lista, para a
  // lista NÃO ser refeita só porque os entitlements chegaram depois
  const planoRef = useRef({ pronto: planoPronto, bloqueadas: escalasBloqueadas });
  planoRef.current = { pronto: planoPronto, bloqueadas: escalasBloqueadas };
  const listaCarregada = useRef(false);
  const loadPending = useCallback(() => {
    if (!planoRef.current.pronto || planoRef.current.bloqueadas || (user?.role === 'SYSTEM_ADMIN' && !communityFilter)) {
      setPendingByMass({});
      return;
    }
    const from = new Date().toISOString().slice(0, 10);
    const to = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    api
      .get('/mass-schedules/pending', {
        params: { from, to, communityId: communityFilter || undefined },
      })
      .then((res) => {
        const map: Record<string, string[]> = {};
        for (const item of res.data || []) {
          (map[item.massScheduleId] ??= []).push(item.date);
        }
        setPendingByMass(map);
      })
      .catch(() => setPendingByMass({}));
  }, [communityFilter, user?.role]);

  const fetchData = useCallback(async () => {
    setLoadError(null);
    // Sem comunidade, a plataforma pediria os horários do país inteiro
    if (user?.role === 'SYSTEM_ADMIN' && !communityFilter) {
      setNeedsCommunity(true);
      setSchedules([]);
      setLoading(false);
      return;
    }
    setNeedsCommunity(false);
    try {
      const schedulesRes = await api.get('/mass-schedules/managed', {
        params: { communityId: communityFilter || undefined },
      });
      setSchedules(schedulesRes.data);
      setLiveLoadedAt(Date.now());

      // Selo "N datas suspensas": usa upcomingCancellations; se a listagem não
      // trouxer o campo, conta pelas ocorrências dos próximos 60 dias
      const list: MassSchedule[] = schedulesRes.data ?? [];
      const communityCount = new Set(list.map((s) => s.community.id)).size;
      if (
        list.some((s) => s.upcomingCancellations === undefined) &&
        (communityFilter || (communityCount > 0 && communityCount <= WEEK_PANEL_MAX_COMMUNITIES))
      ) {
        const start = todayISO();
        api
          .get<FixedOccurrence[]>('/mass-schedules/occurrences', {
            params: {
              from: `${start}T00:00:00.000Z`,
              to: `${addDaysISO(start, 60)}T23:59:59.000Z`,
              communityId: communityFilter || undefined,
            },
          })
          .then((res) => {
            const map: Record<string, { date: string; reason: string | null }[]> = {};
            for (const o of res.data ?? []) {
              if (o.cancelled) (map[o.massScheduleId] ??= []).push({ date: occDate(o), reason: o.cancelReason ?? null });
            }
            setFallbackCancelled(map);
          })
          .catch(() => setFallbackCancelled({}));
      } else {
        setFallbackCancelled({});
      }

      listaCarregada.current = true;
      loadPending();
    } catch (error) {
      setSchedules([]);
      // 400 sem comunidade: escopo grande demais para listar de uma vez
      if (!communityFilter && (error as { response?: { status?: number } })?.response?.status === 400) {
        setNeedsCommunity(true);
      } else {
        setLoadError(getErrorMessage(error, 'Erro ao carregar a agenda fixa'));
      }
    } finally {
      setLoading(false);
    }
  }, [communityFilter, loadPending, user?.role]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    if (user?.role !== 'PARISH_ADMIN') return;
    let active = true;
    api
      .get('/communities', { params: { page: 1, pageSize: 1 } })
      .then(({ data }) => {
        if (active) setCommunityTotal(isPagedResponse(data) ? data.total : Array.isArray(data) ? data.length : null);
      })
      .catch(() => {
        if (active) setCommunityTotal(null);
      });
    return () => {
      active = false;
    };
  }, [user?.role]);

  // Entitlements chegaram (ou mudaram) depois da lista: só as pendências são refeitas
  useEffect(() => {
    if (listaCarregada.current) loadPending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planoPronto, escalasBloqueadas]);

  // Carrega as pastorais da comunidade selecionada no modal
  useEffect(() => {
    if (!showModal || !form.communityId) {
      setCommunityPastorals([]);
      return;
    }
    let active = true;
    // Ministérios de outras comunidades da MESMA paróquia também podem servir
    api
      .get('/pastorals/community', {
        params: formParishId ? { parishId: formParishId } : { communityId: form.communityId },
      })
      .then((res) => {
        if (active) setCommunityPastorals(res.data || []);
      })
      .catch(() => {
        if (active) setCommunityPastorals([]);
      });
    return () => {
      active = false;
    };
  }, [showModal, form.communityId, formParishId]);

  const filterCommunityName =
    filterInfo?.name ?? schedules.find((s) => s.community.id === communityFilter)?.community.name ?? '';

  const closeModal = () => setShowModal(false);
  const formDialog = useDialog({
    open: showModal,
    onClose: closeModal,
    isDirty: JSON.stringify([form, selectedPastorals]) !== formBaseline,
  });
  const linkDialog = useDialog({ open: !!linkTarget, onClose: () => setLinkTarget(null) });
  const genDialog = useDialog({ open: !!genTarget, onClose: () => setGenTarget(null) });

  const openCreate = () => {
    const initialForm: typeof form = {
      communityId: communityFilter || '',
      type: 'MASS',
      dayOfWeek: 0,
      recurrence: 'WEEKLY',
      weeksOfMonth: [],
      dayOfMonth: 13,
      time: '',
      endTime: '',
      notes: '',
      isSpecial: false,
      specialDate: '',
    };
    setEditing(null);
    setForm(initialForm);
    setFormParishId(
      communityFilter
        ? filterInfo?.parishId ?? schedules.find((s) => s.community.id === communityFilter)?.community.parish?.id ?? ''
        : '',
    );
    setFormCommunityName(communityFilter ? filterCommunityName : '');
    setSelectedPastorals([]);
    setFormBaseline(JSON.stringify([initialForm, []]));
    setShowModal(true);
  };

  const openEdit = (schedule: MassSchedule) => {
    const initialForm: typeof form = {
      communityId: schedule.community.id,
      type: schedule.type,
      dayOfWeek: schedule.dayOfWeek ?? 0,
      recurrence: schedule.recurrence ?? 'WEEKLY',
      weeksOfMonth: schedule.weeksOfMonth ?? [],
      dayOfMonth: schedule.dayOfMonth ?? 13,
      // Horário legado "7:30" (carga antiga) vira "07:30": o campo de hora e a
      // validação HH:MM do servidor não aceitam sem o zero (R3#49)
      time: normalizarHora(schedule.time),
      endTime: normalizarHora(schedule.endTime),
      notes: schedule.notes ?? '',
      isSpecial: schedule.isSpecial,
      specialDate: schedule.specialDate ? schedule.specialDate.slice(0, 10) : '',
    };
    const initialPastorals = (schedule.pastorals ?? []).map((p) => ({
      communityPastoralId: p.communityPastoral.id,
      name: p.communityPastoral.globalPastoral?.name || 'Pastoral',
      requiredPeople: p.requiredPeople ?? 0,
    }));
    setEditing(schedule);
    setForm(initialForm);
    setFormParishId(schedule.community.parish?.id ?? '');
    setFormCommunityName(schedule.community.name);
    setSelectedPastorals(initialPastorals);
    setFormBaseline(JSON.stringify([initialForm, initialPastorals]));
    setShowModal(true);
  };

  const togglePastoral = (p: CommunityPastoral) => {
    setSelectedPastorals((prev) => {
      const exists = prev.find((s) => s.communityPastoralId === p.id);
      if (exists) return prev.filter((s) => s.communityPastoralId !== p.id);
      return [...prev, { communityPastoralId: p.id, name: pastoralName(p), requiredPeople: 0 }];
    });
  };

  const setPastoralRequired = (communityPastoralId: string, requiredPeople: number) => {
    setSelectedPastorals((prev) =>
      prev.map((s) => (s.communityPastoralId === communityPastoralId ? { ...s, requiredPeople } : s)),
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await salvar.run(() => saveSchedule());
  };

  const saveSchedule = async () => {
    if (!form.communityId) {
      notify.warning('Selecione a comunidade.');
      return;
    }
    if (!/^\d{1,2}:\d{2}$/.test(form.time)) {
      notify.warning('Informe o horário no formato HH:MM.');
      return;
    }
    if (form.endTime) {
      const inicio = hhmmToMinutes(form.time);
      const fim = hhmmToMinutes(form.endTime);
      if (fim === null) {
        notify.warning('Informe o horário de término no formato HH:MM ou deixe o campo vazio.');
        return;
      }
      if (inicio !== null && fim <= inicio) {
        notify.warning('O horário de término precisa ser depois do início (no mesmo dia).');
        return;
      }
    }
    // Fim: só vai quando preenchido; na edição, esvaziar o campo limpa (null)
    const endTime = form.endTime ? normalizarHora(form.endTime) : editing?.endTime ? null : undefined;
    const payload = {
      communityId: form.communityId,
      type: form.type,
      recurrence: form.recurrence,
      dayOfWeek: form.recurrence === 'MONTHLY_DAY' ? undefined : Number(form.dayOfWeek),
      weeksOfMonth: form.recurrence === 'MONTHLY_NTH' ? form.weeksOfMonth : [],
      dayOfMonth: form.recurrence === 'MONTHLY_DAY' ? Number(form.dayOfMonth) : undefined,
      time: normalizarHora(form.time),
      ...(endTime !== undefined ? { endTime } : {}),
      notes: form.notes || undefined,
      isSpecial: form.isSpecial,
      specialDate: form.isSpecial && form.specialDate ? new Date(form.specialDate).toISOString() : undefined,
      pastoralSettings: selectedPastorals.map((s) => ({
        communityPastoralId: s.communityPastoralId,
        requiredPeople: Number(s.requiredPeople || 0),
      })),
    };
    try {
      if (editing) {
        await api.patch(`/mass-schedules/${editing.id}`, payload);
        notify.success('Horário atualizado!');
      } else {
        await api.post('/mass-schedules', payload);
        notify.success('Horário fixo criado — já aparece no calendário de Eventos!');
      }
      setShowModal(false);
      fetchData();
    } catch (error) {
      // 409: já existe horário igual (mesmo tipo, dia e hora) na comunidade —
      // mostra a orientação do servidor e mantém o formulário aberto para ajuste
      if ((error as { response?: { status?: number } })?.response?.status === 409) {
        notify.warning(
          getErrorMessage(
            error,
            'Já existe um horário igual nesta comunidade (mesmo tipo, dia e hora). Edite o horário existente em vez de criar outro.',
          ),
        );
        return;
      }
      notify.error(getErrorMessage(error, 'Erro ao salvar horário'));
    }
  };

  const handleDelete = async (schedule: MassSchedule) => {
    const confirmed = await confirm.delete(
      `o horário fixo "${descreverHorario(schedule)}" de ${schedule.community.name}`,
    );
    if (!confirmed) return;
    try {
      await api.delete(`/mass-schedules/${schedule.id}`);
      notify.success('Horário removido.');
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao remover horário'));
    }
  };

  const openLink = (schedule: MassSchedule) => {
    const linked = new Set((schedule.pastorals ?? []).map((p) => p.communityPastoral.id));
    const available = myPastorals.filter((p) => !linked.has(p.id));
    if (available.length === 0) {
      notify.warning('Todas as pastorais que você coordena já estão vinculadas a este horário.');
      return;
    }
    setLinkTarget(schedule);
    setLinkPastoralId(available[0].id);
    setLinkRequired('0');
  };

  const handleLink = async () => {
    if (!linkTarget || !linkPastoralId) return;
    setLinking(true);
    try {
      await api.post(`/mass-schedules/${linkTarget.id}/pastorals`, {
        communityPastoralId: linkPastoralId,
        requiredPeople: Math.max(0, Number(linkRequired) || 0),
      });
      notify.success('Pastoral vinculada — ela entra nas próximas escalas geradas deste horário.');
      setLinkTarget(null);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao vincular a pastoral'));
    } finally {
      setLinking(false);
    }
  };

  const handleUnlink = async (schedule: MassSchedule, pastoral: MassPastoral) => {
    const name = pastoral.communityPastoral.globalPastoral?.name || 'a pastoral';
    const confirmed = await confirmAction({
      title: `Desvincular ${name} deste horário?`,
      text: 'A pastoral deixa de entrar nas próximas escalas geradas deste horário. As escalas já geradas não mudam.',
      confirmLabel: 'Desvincular',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.delete(`/mass-schedules/${schedule.id}/pastorals/${pastoral.communityPastoral.id}`);
      notify.success('Pastoral desvinculada.');
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao desvincular a pastoral'));
    }
  };

  const openGenerate = (schedule: MassSchedule) => {
    if (!schedule.pastorals || schedule.pastorals.length === 0) {
      notify.warning('Vincule ao menos uma pastoral a este horário (Editar) antes de gerar a escala.');
      return;
    }
    setGenTarget(schedule);
    setGenDate(
      schedule.isSpecial && schedule.specialDate
        ? schedule.specialDate.slice(0, 10)
        : proximaOcorrencia(schedule),
    );
  };

  const handleGenerate = async () => {
    if (!genTarget || !genDate) return;
    setGenerating(true);
    try {
      await api.post(`/mass-schedules/${genTarget.id}/schedule`, {
        date: new Date(genDate).toISOString(),
      });
      notify.success('Escala gerada! Gerencie as atribuições na página Escalas.');
      setGenTarget(null);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao gerar escala'));
    } finally {
      setGenerating(false);
    }
  };

  const cancellationsOf = (schedule: MassSchedule) =>
    schedule.upcomingCancellations ?? fallbackCancelled[schedule.id] ?? [];

  /**
   * Selo "Acontecendo agora". No carregamento vale o `happeningNow` do backend
   * (fuso da comunidade); a partir do tique seguinte do relógio (1 min) o selo é
   * recalculado pelo relógio local — início, término (ou duração padrão do tipo)
   * e a suspensão de hoje — para não ficar congelado com a tela aberta.
   * APENAS para o selo. Suspenso hoje ("não haverá") nunca acende.
   */
  const isLiveNow = (schedule: MassSchedule) => {
    const hoje = todayISO();
    if (cancellationsOf(schedule).some((c) => c.date.slice(0, 10) === hoje)) return false;
    const doServidor = typeof schedule.happeningNow === 'boolean' ? schedule.happeningNow : null;
    // Lista recém-carregada (nenhum tique depois dela): o servidor é quem sabe
    if (doServidor !== null && clock <= liveLoadedAt) return doServidor;
    // Sem horário legível não há como recalcular: fica o que o servidor disse
    if (hhmmToMinutes(schedule.time) === null) return doServidor ?? false;
    const agora = new Date(clock);
    let aconteceHoje: boolean;
    if (schedule.isSpecial && schedule.specialDate) {
      aconteceHoje = schedule.specialDate.slice(0, 10) === hoje;
    } else if (schedule.recurrence === 'MONTHLY_DAY') {
      aconteceHoje = schedule.dayOfMonth === agora.getDate();
    } else {
      aconteceHoje = typeof schedule.dayOfWeek === 'number' && proximaOcorrencia(schedule, agora) === hoje;
    }
    if (!aconteceHoje) return false;
    const inicio = hhmmToMinutes(schedule.time);
    if (inicio === null) return false;
    const fim = hhmmToMinutes(schedule.endTime) ?? inicio + (DEFAULT_DURATION_MIN[schedule.type] ?? 45);
    const minutos = agora.getHours() * 60 + agora.getMinutes();
    return inicio <= minutos && minutos < fim;
  };

  // Painel "Próximos 7 dias": uma comunidade filtrada ou poucas no escopo
  const scopeCommunities = new Set(schedules.map((s) => s.community.id)).size;
  const weekPanelEnabled = !!communityFilter || scopeCommunities <= WEEK_PANEL_MAX_COMMUNITIES;

  // Agrupa por comunidade (pelo id: capelas de mesmo nome em paróquias diferentes não se misturam)
  const grouped = schedules.reduce<Record<string, { community: MassSchedule['community']; list: MassSchedule[] }>>(
    (acc, schedule) => {
      (acc[schedule.community.id] ??= { community: schedule.community, list: [] }).list.push(schedule);
      return acc;
    },
    {},
  );
  // Mais de uma paróquia na lista (diocese/plataforma): o título do grupo diz a paróquia
  const severalParishes = new Set(schedules.map((s) => s.community.parish?.id ?? '')).size > 1;

  // Término preenchido e não posterior ao início (aviso no formulário)
  const endTimeInvalid = (() => {
    const inicio = hhmmToMinutes(form.time);
    const fim = hhmmToMinutes(form.endTime);
    return !!form.endTime && inicio !== null && fim !== null && fim <= inicio;
  })();

  if (loading) return <div className={`module-page${escalasBloqueadas ? ' fixed-sem-escalas' : ''}`}><div className="loading">Carregando...</div></div>;

  return (
    <div className={`module-page${escalasBloqueadas ? ' fixed-sem-escalas' : ''}`}>
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="missa-proxima" /> Agenda fixa</h1>
        <div className="header-actions">
          {canManage && <button className="btn-primary" onClick={openCreate}>+ Novo horário fixo</button>}
        </div>
      </div>

      <div className="privacy-note" style={{ background: '#eef6ff', borderColor: '#b6d4fe', color: '#084298' }}>
        Horários fixos (Missa, Celebração da Palavra, Confissão, Adoração, Terço) da comunidade — toda semana ou uma vez
        por mês, como <em>1º e 3º sábado</em> ou <em>todo dia 13</em>. {escalasBloqueadas ? (
          <>É o que o fiel vê no mapa e no app.</>
        ) : (
          <>
        Aparecem no
        <strong> calendário de Eventos</strong> nas datas certas. Vincule as <strong>pastorais</strong> que
        servem em cada horário e use <strong>Gerar escala</strong> para criar a escala de uma data — as
        atribuições são feitas na página <strong>Escalas</strong>.
          </>
        )}
        <br />
        <strong>Confissão:</strong> informe início e <strong>término</strong> do atendimento — o app mostra
        “acontecendo agora” sozinho nesse intervalo. Num dia em que o padre não puder atender, use{' '}
        <strong>Não haverá neste dia</strong> no horário (vale também para missa e os demais).
      </div>

      <div className="filters">
        <CommunitySearchSelect
          ariaLabel="Filtrar por comunidade"
          value={communityFilter}
          onChange={(id, community) => {
            setCommunityFilter(id);
            setFilterInfo(community ? { name: community.name, parishId: community.parish?.id ?? '' } : null);
          }}
          placeholder="Todas as comunidades"
          allOption
          searchPlaceholder="Buscar comunidade pelo nome ou cidade"
          selectedLabel={filterCommunityName || undefined}
        />
      </div>

      {schedules.length > 0 &&
        (weekPanelEnabled ? (
          <UpcomingWeekPanel
            communityId={communityFilter}
            canManage={canManage}
            showCommunity={!communityFilter && scopeCommunities > 1}
            refreshKey={weekRefresh}
            onChanged={() => void fetchData()}
          />
        ) : (
          <div className="privacy-note" style={{ background: '#f4f6f8', borderColor: '#dde3ea', color: '#52606d' }}>
            <strong>Próximos 7 dias:</strong> escolha uma comunidade no filtro acima para ver a semana e marcar
            os horários que <strong>não vão acontecer</strong>.
          </div>
        ))}

      {loadError && schedules.length === 0 ? (
        <ErrorState message={loadError} onRetry={() => void fetchData()} />
      ) : needsCommunity ? (
        <EmptyState
          title="Escolha uma comunidade no filtro para ver os horários fixos"
          description="Sem filtro, a lista seria a do país inteiro."
        />
      ) : Object.keys(grouped).length === 0 ? (
        user?.role === 'PARISH_ADMIN' && communityTotal === 0 && !communityFilter ? (
          <EmptyState
            title="A paróquia ainda não tem comunidade cadastrada"
            description="Cadastre a primeira comunidade (a igreja matriz) para lançar os horários de Missa e Confissão."
            action={{ label: 'Cadastrar comunidade', onClick: () => navigate('/admin/communities') }}
          />
        ) : (
          <EmptyState
            title="Nenhum horário fixo cadastrado ainda"
            description={canManage ? 'Cadastre os horários de Missa, Confissão e as demais celebrações da comunidade.' : undefined}
            action={canManage ? { label: '+ Novo horário fixo', onClick: openCreate } : undefined}
          />
        )
      ) : (
        Object.entries(grouped).map(([communityId, { community, list }]) => (
          <div key={communityId} className="detail-section">
            <h4 style={{ color: '#555', textTransform: 'uppercase', fontSize: '0.9rem' }}>
              {community.name}
              {severalParishes && community.parish?.name ? ` · ${community.parish.name}` : ''}
            </h4>
            <div className="table-container entity-table">
              <table className="data-table fixed-table">
                <thead>
                  <tr>
                    <th>Tipo</th>
                    <th>Dia</th>
                    <th>Horário</th>
                    <th className="col-escala">Pastorais</th>
                    <th className="col-escala">Pendências</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((schedule) => {
                    const meta = TYPE_META[schedule.type];
                    const pastorals = schedule.pastorals ?? [];
                    return (
                      <tr key={schedule.id}>
                        <td>
                          <span className={`status-badge ${meta.color}`}>{meta.icon} {meta.label}</span>
                        </td>
                        <td data-label="Dia">
                          {schedule.isSpecial && schedule.specialDate
                            ? `Especial · ${formatCivilDate(schedule.specialDate)}`
                            : descreverRecorrencia(schedule)}
                          {ehMensal(schedule) && (
                            <span
                              className="status-badge gray"
                              style={{ marginLeft: 6 }}
                              title="Acontece uma ou mais vezes por mês, não toda semana"
                            >
                              mensal
                            </span>
                          )}
                          {(() => {
                            const suspended = cancellationsOf(schedule);
                            if (suspended.length === 0) return null;
                            const text = `⏸ ${suspended.length} ${suspended.length === 1 ? 'data suspensa' : 'datas suspensas'}`;
                            const detail = suspended
                              .map((c) => `${longDate(c.date.slice(0, 10))}${c.reason ? ` — ${c.reason}` : ''}`)
                              .join('\n');
                            return canManage ? (
                              <button
                                type="button"
                                className="status-badge red susp-badge"
                                title={`Não haverá:\n${detail}\n\nClique para ver ou reativar`}
                                onClick={() => setSuspendTarget(schedule)}
                              >
                                {text}
                              </button>
                            ) : (
                              <span className="status-badge red susp-badge" title={`Não haverá:\n${detail}`}>
                                {text}
                              </span>
                            );
                          })()}
                        </td>
                        <td data-label="Horário">
                          <strong style={{ whiteSpace: 'nowrap' }}>{timeRange(schedule.time, schedule.endTime)}</strong>
                          {isLiveNow(schedule) && (
                            <span
                              className="status-badge green susp-live"
                              style={{ marginLeft: 6 }}
                              title={
                                isConfession(schedule.type)
                                  ? 'Atendimento em andamento — é assim que o fiel vê no app'
                                  : 'Em andamento neste momento'
                              }
                            >
                              Acontecendo agora
                            </span>
                          )}
                        </td>
                        <td className="col-escala" data-label="Pastorais">
                          {pastorals.length === 0 ? (
                            <span style={{ color: 'var(--parish-text-muted)' }}>—</span>
                          ) : (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                              {pastorals.map((p) => {
                                const mine =
                                  isPastoralCoord && myPastorals.some((mp) => mp.id === p.communityPastoral.id);
                                return (
                                  <span
                                    key={p.id}
                                    className="status-badge blue fixed-pastoral-badge"
                                    style={{ fontSize: '0.72rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                    title={
                                      p.communityPastoral.communityId &&
                                      p.communityPastoral.communityId !== schedule.community.id
                                        ? `Pastoral de ${p.communityPastoral.community?.name ?? 'outra comunidade'}`
                                        : undefined
                                    }
                                  >
                                    {p.communityPastoral.globalPastoral?.name || 'Pastoral'}
                                    {p.communityPastoral.communityId &&
                                    p.communityPastoral.communityId !== schedule.community.id
                                      ? ` (${p.communityPastoral.community?.name ?? 'outra'})`
                                      : ''}
                                    {p.requiredPeople ? ` · ${p.requiredPeople}` : ''}
                                    {mine && (
                                      <button
                                        type="button"
                                        title="Desvincular a minha pastoral deste horário"
                                        aria-label="Desvincular a minha pastoral deste horário"
                                        style={{
                                          border: 'none',
                                          background: 'transparent',
                                          color: 'inherit',
                                          cursor: 'pointer',
                                          fontWeight: 800,
                                          padding: 0,
                                          lineHeight: 1,
                                        }}
                                        onClick={() => void handleUnlink(schedule, p)}
                                      >
                                        ×
                                      </button>
                                    )}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </td>
                        <td className="col-escala" data-label="Pendências">
                          {(() => {
                            const pendingDates = pendingByMass[schedule.id] ?? [];
                            if (pastorals.length === 0) {
                              return <span style={{ color: 'var(--parish-text-muted)' }}>—</span>;
                            }
                            if (pendingDates.length === 0) {
                              return <span className="status-badge green">Em dia (30 dias)</span>;
                            }
                            const [year, month, day] = pendingDates[0].split('-');
                            return (
                              <button
                                className="status-badge yellow"
                                style={{ border: 'none', cursor: 'pointer' }}
                                title={`Próxima sem escala: ${day}/${month}/${year} — clique para gerar`}
                                onClick={() => {
                                  openGenerate(schedule);
                                  setGenDate(pendingDates[0]);
                                }}
                              >
                                ⚠ {pendingDates.length} sem escala
                              </button>
                            );
                          })()}
                        </td>
                        <td>
                          <div className="fixed-actions">
                          <div className="fixed-actions-main">
                          <button
                            className="btn-secondary col-escala"
                            style={{ padding: '4px 10px', fontSize: '0.8rem' }}
                            onClick={() => openGenerate(schedule)}
                            title="Gerar escala para uma data"
                          >
                            📋 Gerar escala
                          </button>
                          {canManage && (
                            <button
                              type="button"
                              className="btn-secondary"
                              style={{ padding: '4px 10px', fontSize: '0.8rem' }}
                              onClick={() => setSuspendTarget(schedule)}
                              title={
                                isConfession(schedule.type)
                                  ? 'Marcar os dias em que não haverá atendimento de confissão'
                                  : 'Marcar os dias em que este horário não vai acontecer'
                              }
                            >
                              ⏸ Não haverá neste dia
                            </button>
                          )}
                          {isPastoralCoord && myPastorals.length > 0 && (
                            <button
                              className="btn-secondary col-escala"
                              style={{ padding: '4px 10px', fontSize: '0.8rem' }}
                              onClick={() => openLink(schedule)}
                              title="Vincular uma pastoral que você coordena a este horário"
                            >
                              ➕ Minha pastoral
                            </button>
                          )}
                          </div>
                          {canManage && (
                            <>
                              <button
                                type="button"
                                className="entity-icon-btn"
                                onClick={() => openEdit(schedule)}
                                title="Editar"
                                aria-label={`Editar ${descreverHorario(schedule)}`}
                              >
                                <span aria-hidden="true">✏️</span>
                              </button>
                              <button
                                type="button"
                                className="entity-icon-btn danger"
                                onClick={() => handleDelete(schedule)}
                                title="Excluir"
                                aria-label={`Excluir ${descreverHorario(schedule)}`}
                              >
                                <span aria-hidden="true">🗑️</span>
                              </button>
                            </>
                          )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ))
      )}

      {showModal && (
        <div className="module-modal-overlay" {...formDialog.overlayProps}>
          <div className="module-modal" {...formDialog.dialogProps}>
            <ModalCloseButton onClick={closeModal} />
            <h2 {...formDialog.titleProps}>{editing ? 'Editar horário fixo' : 'Novo horário fixo'}</h2>
            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label htmlFor="horario-comunidade">Comunidade *</label>
                <CommunitySearchSelect
                  id="horario-comunidade"
                  value={form.communityId}
                  onChange={(communityId, community) => {
                    setForm({ ...form, communityId });
                    setFormParishId(community?.parish?.id ?? '');
                    setFormCommunityName(community?.name ?? '');
                  }}
                  placeholder="Selecione a comunidade"
                  searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                  selectedLabel={formCommunityName || undefined}
                />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="fixed-type">Tipo *</label>
                  <select id="fixed-type" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as MassSchedule['type'] })}>
                    {Object.entries(TYPE_META).map(([value, meta]) => (
                      <option key={value} value={value}>{meta.icon} {meta.label}</option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="fixed-time">
                    {isConfession(form.type) ? 'Início do atendimento (HH:MM) *' : 'Horário (HH:MM) *'}
                  </label>
                  <TimeInput
                    id="fixed-time"
                    required
                    value={form.time}
                    onChange={(value) => setForm({ ...form, time: value })}
                  />
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="fixed-end-time">
                  Termina às <span style={{ fontWeight: 400, color: 'var(--parish-text-muted)' }}>(opcional)</span>
                </label>
                <TimeInput
                  id="fixed-end-time"
                  value={form.endTime}
                  onChange={(value) => setForm({ ...form, endTime: value })}
                  aria-label="Termina às (opcional)"
                />
                {endTimeInvalid ? (
                  <small role="alert" style={{ color: '#842029', fontWeight: 600 }}>
                    O término precisa ser depois do início ({form.time}).
                  </small>
                ) : !form.endTime ? (
                  <small style={{ color: '#6b7785' }}>
                    Sem horário de fim, consideramos {DEFAULT_DURATION_MIN[form.type]} min.
                  </small>
                ) : null}
                {isConfession(form.type) && (
                  <div
                    className="privacy-note"
                    style={{ background: '#fff8e6', borderColor: '#ffe1a1', color: '#7a5b00', margin: '6px 0 0' }}
                  >
                    {form.endTime && !endTimeInvalid ? (
                      <>
                        O app mostra <strong>“acontecendo agora”</strong> das {form.time || 'início'} às{' '}
                        {form.endTime}, sozinho. Se num dia não houver atendimento, marque{' '}
                        <strong>Não haverá neste dia</strong>.
                      </>
                    ) : (
                      <>
                        <strong>Preencha o término do atendimento:</strong> durante esse intervalo o app mostra
                        “acontecendo agora” para o fiel que procura confissão. Sem o término, o aviso some depois de{' '}
                        {DEFAULT_DURATION_MIN.CONFESSION} min.
                      </>
                    )}
                  </div>
                )}
              </div>

              <label className="form-check">
                <input
                  type="checkbox"
                  checked={form.isSpecial}
                  onChange={(e) => setForm({ ...form, isSpecial: e.target.checked })}
                />
                Horário especial (data única — festa/solenidade) em vez de semanal
              </label>

              {form.isSpecial ? (
                <div className="form-group">
                  <label htmlFor="fixed-special-date">Data especial *</label>
                  <DateInput id="fixed-special-date" required value={form.specialDate} onChange={(value) => setForm({ ...form, specialDate: value })} />
                </div>
              ) : (
                <>
                  <div className="form-group">
                    <label htmlFor="fixed-recurrence">Com que frequência *</label>
                    <select
                      id="fixed-recurrence"
                      value={form.recurrence}
                      onChange={(e) => setForm({ ...form, recurrence: e.target.value as MassRecurrence })}
                    >
                      <option value="WEEKLY">Toda semana</option>
                      <option value="MONTHLY_NTH">Uma ou mais vezes por mês (ex.: 1º e 3º sábado)</option>
                      <option value="MONTHLY_DAY">Em data fixa do mês (ex.: todo dia 13)</option>
                    </select>
                  </div>

                  {form.recurrence === 'MONTHLY_DAY' ? (
                    <div className="form-group">
                      <label htmlFor="fixed-day-of-month">Dia do mês *</label>
                      <input
                        id="fixed-day-of-month"
                        type="number"
                        min={1}
                        max={31}
                        value={form.dayOfMonth}
                        onChange={(e) => setForm({ ...form, dayOfMonth: Number(e.target.value) })}
                      />
                      <small style={{ color: '#6b7785' }}>
                        Meses sem esse dia são pulados — não empurramos para o mês seguinte.
                      </small>
                    </div>
                  ) : (
                    <>
                      <div className="form-group">
                        <label htmlFor="fixed-weekday">Dia da semana *</label>
                        <select id="fixed-weekday" value={form.dayOfWeek} onChange={(e) => setForm({ ...form, dayOfWeek: Number(e.target.value) })}>
                          {WEEKDAYS.map((day, i) => <option key={day} value={i}>{day}</option>)}
                        </select>
                      </div>

                      {form.recurrence === 'MONTHLY_NTH' && (
                        <div className="form-group">
                          <label id="fixed-weeks-label">Quais ocorrências do mês *</label>
                          <div role="group" aria-labelledby="fixed-weeks-label" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                            {SEMANAS_DO_MES.map(({ valor, rotulo }) => {
                              const marcada = form.weeksOfMonth.includes(valor);
                              return (
                                <label
                                  key={valor}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 5,
                                    padding: '6px 11px',
                                    borderRadius: 999,
                                    border: `1px solid ${marcada ? '#075aa9' : '#d8dee6'}`,
                                    background: marcada ? '#075aa9' : '#fff',
                                    color: marcada ? '#fff' : '#52606d',
                                    fontWeight: 600,
                                    fontSize: 13,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={marcada}
                                    onChange={() =>
                                      setForm({
                                        ...form,
                                        weeksOfMonth: marcada
                                          ? form.weeksOfMonth.filter((n) => n !== valor)
                                          : [...form.weeksOfMonth, valor],
                                      })
                                    }
                                    style={{ margin: 0 }}
                                  />
                                  {rotulo}
                                </label>
                              );
                            })}
                          </div>
                          <small style={{ color: '#6b7785' }}>
                            {form.weeksOfMonth.length > 0
                              ? descreverRecorrencia({
                                  recurrence: 'MONTHLY_NTH',
                                  dayOfWeek: form.dayOfWeek,
                                  weeksOfMonth: form.weeksOfMonth,
                                })
                              : 'Escolha ao menos uma.'}
                          </small>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              <div className="form-group">
                <label htmlFor="fixed-notes">Observação</label>
                <input id="fixed-notes" type="text" placeholder="Ex.: Missa com bênção das crianças" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </div>

              {/* Pastorais vinculadas */}
              <div className="form-group col-escala">
                <label id="fixed-pastorals-label">
                  Pastorais que servem neste horário
                  {selectedPastorals.length > 0 && (
                    <span style={{ color: '#075AA9', fontWeight: 700 }}> · {selectedPastorals.length} selecionada{selectedPastorals.length > 1 ? 's' : ''}</span>
                  )}
                </label>
                {!form.communityId ? (
                  <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.85rem', margin: 0 }}>Selecione a comunidade para listar as pastorais.</p>
                ) : communityPastorals.length === 0 ? (
                  <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.85rem', margin: 0 }}>Nenhuma pastoral cadastrada nesta comunidade.</p>
                ) : (
                  <div role="group" aria-labelledby="fixed-pastorals-label" style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 240, overflowY: 'auto', padding: 2 }}>
                    {communityPastorals.map((p) => {
                      const sel = selectedPastorals.find((s) => s.communityPastoralId === p.id);
                      return (
                        <div
                          key={p.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            padding: '9px 12px',
                            borderRadius: 10,
                            border: `1px solid ${sel ? '#0A84FF' : '#e5e7eb'}`,
                            background: sel ? '#eaf4ff' : '#fff',
                            transition: 'border-color .15s, background .15s',
                          }}
                        >
                          <button
                            type="button"
                            aria-pressed={!!sel}
                            onClick={() => togglePastoral(p)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              flex: 1,
                              minWidth: 0,
                              background: 'transparent',
                              border: 'none',
                              padding: 0,
                              margin: 0,
                              cursor: 'pointer',
                              font: 'inherit',
                              color: 'inherit',
                              textAlign: 'left',
                            }}
                          >
                            <span
                              aria-hidden="true"
                              style={{
                                width: 20,
                                height: 20,
                                flexShrink: 0,
                                borderRadius: 6,
                                border: `2px solid ${sel ? '#0A84FF' : '#c3ccd6'}`,
                                background: sel ? '#0A84FF' : '#fff',
                                color: '#fff',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: 13,
                                lineHeight: 1,
                                fontWeight: 800,
                              }}
                            >
                              {sel ? '✓' : ''}
                            </span>
                            <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {pastoralName(p)}
                              {p.communityId && p.communityId !== form.communityId && (
                                <small style={{ color: '#8a6d1b', fontWeight: 600 }}>
                                  {' '}
                                  · {p.community?.name ?? 'outra comunidade'}
                                </small>
                              )}
                            </span>
                          </button>
                          {sel && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', color: '#52606d', margin: 0, flexShrink: 0 }}>
                              vagas
                              <input
                                type="number"
                                min={0}
                                value={sel.requiredPeople}
                                onChange={(e) => setPastoralRequired(p.id, Math.max(0, Number(e.target.value)))}
                                style={{ width: 62, padding: '5px 8px', textAlign: 'center' }}
                              />
                            </label>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.78rem', margin: '6px 2px 0' }}>
                  As pastorais marcadas são copiadas para a escala ao clicar em “Gerar escala”. “Vagas” = quantidade sugerida de pessoas.
                </p>
              </div>

              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeModal}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={salvar.busy}>{editing ? 'Salvar' : 'Cadastrar'}</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal de vincular a própria pastoral (coordenador de pastoral) */}
      {linkTarget && (
        <div className="module-modal-overlay" {...linkDialog.overlayProps}>
          <div className="module-modal" {...linkDialog.dialogProps} style={{ maxWidth: 460 }}>
            <ModalCloseButton onClick={() => setLinkTarget(null)} />
            <h2 {...linkDialog.titleProps}>Vincular minha pastoral</h2>
            <p style={{ color: '#555', marginBottom: 12 }}>
              {TYPE_META[linkTarget.type].label} ·{' '}
              {linkTarget.isSpecial && linkTarget.specialDate
                ? `Especial ${formatCivilDate(linkTarget.specialDate)}`
                : descreverRecorrencia(linkTarget)}{' '}
              às <strong>{timeRange(linkTarget.time, linkTarget.endTime)}</strong> · {linkTarget.community.name}
            </p>
            <div className="form-group">
              <label htmlFor="link-pastoral">Pastoral *</label>
              <select id="link-pastoral" value={linkPastoralId} onChange={(e) => setLinkPastoralId(e.target.value)}>
                {myPastorals
                  .filter((p) => !(linkTarget.pastorals ?? []).some((lp) => lp.communityPastoral.id === p.id))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {pastoralName(p)}
                      {p.communityId && p.communityId !== linkTarget.community.id
                        ? ` · ${p.community?.name ?? 'outra comunidade'}`
                        : ''}
                    </option>
                  ))}
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="link-required">Vagas sugeridas (0 = sem número fixo)</label>
              <input id="link-required" type="number" min={0} value={linkRequired} onChange={(e) => setLinkRequired(e.target.value)} />
            </div>
            <p style={{ fontSize: '0.85rem', color: '#666' }}>
              A pastoral vinculada é copiada para as escalas geradas deste horário. Você vincula e
              desvincula apenas as pastorais que <strong>coordena</strong> — as demais seguem com a
              coordenação da comunidade.
            </p>
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => setLinkTarget(null)}>Cancelar</button>
              <button type="button" className="btn-submit" disabled={linking || !linkPastoralId} onClick={() => void handleLink()}>
                {linking ? 'Vinculando…' : 'Vincular'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de suspender datas ("não haverá") */}
      {suspendTarget && (
        <SuspendDatesModal
          schedule={{
            id: suspendTarget.id,
            type: suspendTarget.type,
            time: suspendTarget.time,
            endTime: suspendTarget.endTime ?? null,
            community: { id: suspendTarget.community.id, name: suspendTarget.community.name },
            description:
              suspendTarget.isSpecial && suspendTarget.specialDate
                ? `Especial ${formatCivilDate(suspendTarget.specialDate)}`
                : descreverRecorrencia(suspendTarget),
          }}
          onClose={() => setSuspendTarget(null)}
          onChanged={() => {
            setWeekRefresh((k) => k + 1);
            void fetchData();
          }}
        />
      )}

      {/* Modal de gerar escala */}
      {genTarget && (
        <div className="module-modal-overlay" {...genDialog.overlayProps}>
          <div className="module-modal" {...genDialog.dialogProps} style={{ maxWidth: 460 }}>
            <ModalCloseButton onClick={() => setGenTarget(null)} />
            <h2 {...genDialog.titleProps}>Gerar escala</h2>
            <p style={{ color: '#555', marginBottom: 12 }}>
              {TYPE_META[genTarget.type].label} das <strong>{genTarget.time}</strong> ·{' '}
              {genTarget.community.name}
            </p>
            <div className="form-group">
              <label htmlFor="gen-date">Data da celebração *</label>
              <DateInput id="gen-date" value={genDate} onChange={(value) => setGenDate(value)} />
            </div>
            <p style={{ fontSize: '0.85rem', color: '#666' }}>
              As pastorais vinculadas ({(genTarget.pastorals ?? []).length}) serão copiadas para a escala.
              As atribuições de membros são feitas na página <strong>Escalas</strong>.
            </p>
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => setGenTarget(null)}>Cancelar</button>
              <button type="button" className="btn-submit" disabled={generating || !genDate} onClick={handleGenerate}>
                {generating ? 'Gerando...' : 'Gerar escala'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default FixedSchedulePage;
