import React, { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import TitleIcon from '../components/TitleIcon';
import RoomSelect from '../components/RoomSelect';
import { DateInput, TimeInput, DateTimeInput } from '../components/DateInput';
import { notify, confirm } from '../services/notification.service';
import { getErrorMessage } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useCoordinatedPastoralIds } from '../hooks/useCoordinatedPastoralIds';
import {
  useDialog,
  ModalCloseButton,
  useSubmitLock,
  SubmitButton,
  confirmAction,
  useLatestRequest,
  LoadingState,
  ErrorState,
  CommunitySearchSelect,
  saveBlob,
} from '../components/ui';
import { getEventTypeLabel } from '../constants/eventOptions';
import './SchedulesPage.css';

const API_URL = import.meta.env.VITE_API_URL;

/** Pendencia da agenda fixa: ocorrencia projetada sem escala criada. */
interface FixedPendingItem {
  massScheduleId: string;
  title: string;
  type: string;
  notes?: string | null;
  date: string; // YYYY-MM-DD (relogio de parede)
  time: string; // HH:MM
  community: { id: string; name: string } | null;
  pastorals: { id: string; name: string; requiredPeople?: number }[];
}

const FIXED_TYPE_LABELS: Record<string, string> = {
  MASS: 'Missa',
  WORD_CELEBRATION: 'Celebração da Palavra',
  CONFESSION: 'Confissão',
  ADORATION: 'Adoração',
  ROSARY: 'Terço',
};

const FIXED_WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

/** Formata 'YYYY-MM-DD' sem risco de deslocar o dia por fuso. */
const fixedPendingDateLabel = (isoDate: string) => {
  const [year, month, day] = isoDate.split('-').map(Number);
  const weekday = FIXED_WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  return `${weekday}, ${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}`;
};

type UserRole =
  | 'SYSTEM_ADMIN'
  | 'DIOCESAN_ADMIN'
  | 'PARISH_ADMIN'
  | 'COMMUNITY_COORDINATOR'
  | 'PASTORAL_COORDINATOR';

type ScheduleStatus = 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED';
type AssignmentStatus = 'PENDING' | 'CONFIRMED' | 'DECLINED';
type CandidateRecommendationLevel = 'RECOMMENDED' | 'ATTENTION' | 'CONFLICT';
type CandidateHistoryOutcome = 'CHECKED_IN' | 'NO_SHOW' | 'DECLINED';
type CandidateFilter = 'all' | 'recommended' | 'attention' | 'conflict';

interface SchedulePastoralInfo {
  id: string;
  communityPastoralId: string;
  role?: string | null;
  isLeader?: boolean;
  requiredPeople: number;
  communityPastoral?: {
    id: string;
    scheduleCouplesTogether?: boolean;
    scheduleByGroup?: boolean;
    globalPastoral?: { id: string; name: string } | null;
  } | null;
}

interface Schedule {
  id: string;
  title: string;
  description?: string;
  date: string;
  status: ScheduleStatus;
  // Escala sem evento (serviço contínuo): o backend sintetiza um resumo
  // "event-like" com os dados da própria escala e marca isStandalone.
  isStandalone?: boolean;
  startTime?: string | null;
  endTime?: string | null;
  location?: string | null;
  event: EventItem;
  // Pastorais vinculadas à ESCALA (fonte das vagas; vem no GET /schedules/:id)
  pastorals?: SchedulePastoralInfo[];
  /** Quem vê pode excluir/mudar a situação da escala inteira (API nova; a atual não manda) */
  canManageWhole?: boolean;
  assignments: Assignment[];
  _count: { assignments: number };
}

interface RotationSuggestion {
  role: string;
  memberId: string;
  memberName: string;
  score: number;
  spouseId?: string | null;
  /** Sugestão de GRUPO (pastorais que escalam por grupo) */
  pastoralGroupId?: string | null;
}

interface RotationGap {
  role: string;
  missing: number;
}

interface RotationPreviewItem {
  scheduleId: string;
  title: string;
  date: string;
  suggestions: RotationSuggestion[];
  gaps: RotationGap[];
  pastorals?: Array<{ communityPastoralId: string; name: string; requiredPeople: number }>;
  noPastorals?: boolean;
  noSlots?: boolean;
  allFilled?: boolean;
  coupleWarnings?: string[];
  groupWarnings?: string[];
}

interface RotationResponse {
  dryRun: boolean;
  created?: number;
  preview: RotationPreviewItem[];
}

interface EventItem {
  id: string;
  title: string;
  type: string;
  description?: string;
  startDate: string;
  endDate?: string;
  location?: string;
  isRecurring?: boolean;
  community: {
    id: string;
    name: string;
    parish?: {
      id: string;
      name: string;
    };
  };
  eventPastorals?: EventPastoral[];
}

interface EventPastoral {
  communityPastoralId: string;
  requiredPeople?: number;
  role?: string;
  isLeader: boolean;
  communityPastoral?: {
    id: string;
    globalPastoral?: {
      id: string;
      name: string;
    };
  };
}

interface Assignment {
  id: string;
  role: string;
  status: AssignmentStatus;
  checkedIn: boolean;
  checkedInAt?: string;
  member: {
    id: string;
    fullName: string;
    email?: string;
    phone?: string;
    photoUrl?: string | null;
    spouseId?: string | null;
    spouse?: { id: string; fullName: string } | null;
  };
  /** Pedidos de troca em aberto desta atribuição */
  swapRequests?: Array<{ id: string; message?: string | null; createdAt?: string }>;
  /** O cônjuge participa da mesma pastoral desta atribuição */
  spouseInSamePastoral?: boolean;
  /** Grupo escalado como unidade (pastorais por grupos) */
  pastoralGroup?: { id: string; name: string } | null;
  communityPastoral?: {
    id: string;
    globalPastoral?: {
      id: string;
      name: string;
    };
    community?: {
      id: string;
      name: string;
    };
  };
}

interface OverviewAssignment {
  id: string;
  memberId: string;
  memberName: string;
  role: string;
  status: AssignmentStatus;
  checkedIn: boolean;
  checkedInAt?: string;
  /** O membro tem pedido de troca em aberto para esta atribuição */
  hasPendingSwap?: boolean;
  /** Mensagem do pedido de troca mais recente (motivo informado pelo membro) */
  pendingSwapMessage?: string | null;
  /** Cônjuge (para destacar casais escalados juntos) */
  spouseId?: string | null;
}

/** Cônjuge do membro quando também está escalado no mesmo grupo. */
const coupleIn = <T,>(
  spouseId: string | null | undefined,
  list: T[],
  idOf: (item: T) => string,
  nameOf: (item: T) => string,
): string | null => {
  if (!spouseId) return null;
  const match = list.find((item) => idOf(item) === spouseId);
  return match ? nameOf(match) : null;
};

/** Link do WhatsApp a partir de um telefone BR (adiciona 55 quando faltar o DDI). */
const whatsappUrl = (phone: string) => {
  const digits = phone.replace(/\D/g, '');
  const full = digits.startsWith('55') && digits.length >= 12 ? digits : `55${digits}`;
  return `https://wa.me/${full}`;
};

/** Texto do tooltip do alerta de troca (inclui a mensagem, quando houver). */
const swapTooltip = (assignment: OverviewAssignment) =>
  assignment.pendingSwapMessage
    ? `Pediu troca: “${assignment.pendingSwapMessage}”`
    : 'Pediu troca desta escala (sem mensagem)';

/** Resumo dos pedidos de troca de uma escala, um por linha (tooltip do cabeçalho). */
const swapSummaryTooltip = (assignments: OverviewAssignment[]) =>
  assignments
    .filter((assignment) => assignment.hasPendingSwap)
    .map(
      (assignment) =>
        `${assignment.memberName}${assignment.pendingSwapMessage ? `: “${assignment.pendingSwapMessage}”` : ''}`,
    )
    .join('\n');

interface OverviewItem {
  scheduleId: string;
  title: string;
  date: string;
  startTime?: string | null;
  /** Sem evento: `date` é só-dia e a hora vem em startTime (API nova; a antiga não manda) */
  isStandalone?: boolean;
  /** Situação da escala (API nova; a antiga não manda) */
  status?: ScheduleStatus;
  event: EventItem;
  counts: {
    total: number;
    pending: number;
    confirmed: number;
    declined: number;
    checkedIn: number;
    /** Atribuições com pedido de troca em aberto */
    swapsPending?: number;
  };
  attendanceRate: number;
  assignments: OverviewAssignment[];
}

interface CandidatePastoralSummary {
  id: string;
  communityPastoralId: string;
  name: string;
  role?: string;
  isLeader?: boolean;
  requiredPeople: number;
  assignedCount: number;
  remainingPeople: number | null;
  /** Regra da pastoral: casais servem juntos */
  scheduleCouplesTogether?: boolean;
  /** Regra da pastoral: escala grupos/equipes em vez de pessoas */
  scheduleByGroup?: boolean;
}

interface CandidateGroupSummary {
  id: string;
  name: string;
  communityPastoralId: string;
  membersCount: number;
  leaderName?: string | null;
  alreadyAssigned: boolean;
}

interface CandidatePastoralMembership {
  id: string;
  communityPastoralId: string;
  name: string;
  role?: string;
  eventRole?: string;
  isLeader?: boolean;
}

interface CandidateConflictItem {
  assignmentId: string;
  scheduleId: string;
  title: string;
  role: string;
  date: string;
  location?: string | null;
  community?: string | null;
  status: AssignmentStatus;
  checkedIn: boolean;
}

interface CandidateHistoryItem {
  assignmentId: string;
  scheduleId: string;
  title: string;
  role: string;
  date: string;
  location?: string | null;
  outcome: CandidateHistoryOutcome;
  status: AssignmentStatus;
  checkedIn: boolean;
  checkedInAt?: string | null;
}

interface CandidateMember {
  id: string;
  fullName: string;
  email?: string;
  phone?: string;
  photoUrl?: string;
  spouseId?: string | null;
  spouse?: { id: string; fullName: string } | null;
  pastorals: CandidatePastoralMembership[];
  currentScheduleAssigned: boolean;
  conflicts: {
    sameDayAssignments: CandidateConflictItem[];
    overlappingAssignments: CandidateConflictItem[];
  };
  load: {
    upcoming30DaysCount: number;
    past30DaysCount: number;
    nextAssignments: CandidateConflictItem[];
  };
  history: {
    totalPastAssignments: number;
    actionableAssignments: number;
    respondedCount: number;
    checkedInCount: number;
    declinedCount: number;
    noShowCount: number;
    attendanceRate: number;
    responseRate: number;
    recent: CandidateHistoryItem[];
  };
  availability: {
    status: string;
    summary: string[];
  };
  recommendation: {
    level: CandidateRecommendationLevel;
    score: number;
    reasons: string[];
  };
}

interface ScheduleCandidatesResponse {
  scheduleId: string;
  title: string;
  date: string;
  event: {
    id: string;
    title: string;
    type: string;
    location?: string;
    community: {
      id: string;
      name: string;
      parish?: {
        id: string;
        name: string;
      };
    };
  };
  pastorals: CandidatePastoralSummary[];
  /** Grupos das pastorais que escalam por grupo */
  groups?: CandidateGroupSummary[];
  hasPastorals: boolean;
  availabilityFeatureEnabled: boolean;
  members: CandidateMember[];
}

interface CreateScheduleForm {
  eventId: string;
  title: string;
  description: string;
  date: string;
  pastoralSettings: CreateSchedulePastoralSetting[];
}

interface CreateSchedulePastoralSetting {
  communityPastoralId: string;
  name: string;
  role?: string;
  requiredPeople: number;
}

interface AssignmentForm {
  memberId: string;
  role: string;
  communityPastoralId: string;
}

interface CandidateReloadOptions {
  preserveRole?: string;
  preserveMemberId?: string;
  preservePastoralId?: string;
}

const canManageSchedule = (role?: string) => {
  if (!role) return false;
  return [
    'SYSTEM_ADMIN',
    'DIOCESAN_ADMIN',
    'PARISH_ADMIN',
    'COMMUNITY_COORDINATOR',
    'PASTORAL_COORDINATOR',
  ].includes(role);
};

const scheduleStatusMap: Record<ScheduleStatus, { label: string; color: string }> = {
  OPEN: { label: 'Aberta', color: '#2a9d8f' },
  CLOSED: { label: 'Fechada', color: '#f4a261' },
  COMPLETED: { label: 'Concluída', color: '#2f6d6f' },
  CANCELLED: { label: 'Cancelada', color: '#e63946' },
};

const statusLabel: Record<AssignmentStatus, string> = {
  PENDING: 'Pendente',
  CONFIRMED: 'Confirmado',
  DECLINED: 'Recusado',
};

const recommendationLabelMap: Record<CandidateRecommendationLevel, string> = {
  RECOMMENDED: 'Pronto',
  ATTENTION: 'Atenção',
  CONFLICT: 'Conflito',
};

const historyOutcomeLabelMap: Record<CandidateHistoryOutcome, string> = {
  CHECKED_IN: 'Presente',
  NO_SHOW: 'Falta',
  DECLINED: 'Recusou',
};

const toDateTimeInput = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 16);
};

/** Chave de dia local (YYYY-MM-DD). */
// schedule.date tem DUAS semânticas: date-only 00:00Z (agenda fixa/avulsa,
// horário em startTime) e timestamp real (escala criada a partir de evento).
// Quem decide é a origem (`isStandalone`, que a API manda): um evento às 21:00
// de Brasília também cai em 00:00Z. Meia-noite UTC fica só como reserva para
// dados sem essa marca. Todo helper de data DEVE passar por isDateOnly.
const isMidnightUtc = (value: string | Date) => {
  const date = new Date(value);
  return date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0;
};

const isDateOnly = (value: string | Date, dateOnly?: boolean) => dateOnly ?? isMidnightUtc(value);

const toDayKey = (value: string | Date, dateOnly?: boolean) => {
  const date = new Date(value);
  if (isDateOnly(value, dateOnly)) {
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
      date.getUTCDate(),
    ).padStart(2, '0')}`;
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
};

/** Dias (YYYY-MM-DD) cobertos pelo evento — um por dia entre início e fim (limite 60).
 *  Evento multi-dia (tríduo, novena…) tem uma celebração/escala por dia. */
const eventDayKeys = (eventItem: EventItem): string[] => {
  const start = new Date(eventItem.startDate);
  if (Number.isNaN(start.getTime())) return [];
  const end = eventItem.endDate ? new Date(eventItem.endDate) : start;
  const days: string[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const last = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  while (cursor <= last && days.length < 60) {
    days.push(toDayKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days.length ? days : [toDayKey(start)];
};

const toHumanDate = (value: string) =>
  new Date(value).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

// Datas de ESCALA são date-only (00:00Z) com startTime separado — renderizar
// no fuso local mostrava o dia anterior às 21:00. Sempre usar esta função
// para schedule.date (toHumanDate fica para timestamps reais, ex.: check-in).
const toScheduleDate = (value: string, startTime?: string | null, dateOnly?: boolean) => {
  if (!isDateOnly(value, dateOnly)) {
    // Timestamp real (escala de evento): dia e hora no fuso local
    return new Date(value).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  const date = new Date(value).toLocaleDateString('pt-BR', {
    timeZone: 'UTC',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  return startTime ? `${date}, ${startTime}` : date;
};

/** Início da escala em ms: timestamp real, ou dia (00:00Z) + startTime no horário local. */
type ScheduleWhen = { date: string; startTime?: string | null; isStandalone?: boolean };

const scheduleStartMs = (schedule: ScheduleWhen) => {
  if (!isDateOnly(schedule.date, schedule.isStandalone)) return new Date(schedule.date).getTime();
  const day = new Date(schedule.date).toISOString().slice(0, 10);
  const time = /^\d{1,2}:\d{2}$/.test(schedule.startTime?.trim() ?? '') ? schedule.startTime!.trim().padStart(5, '0') : '00:00';
  return new Date(`${day}T${time}`).getTime();
};

/** Até quando a escala conta como "próxima": o início, ou o fim do dia se não tem horário. */
const scheduleUpcomingUntilMs = (schedule: ScheduleWhen) => {
  if (isDateOnly(schedule.date, schedule.isStandalone) && !schedule.startTime) {
    const day = new Date(schedule.date).toISOString().slice(0, 10);
    return new Date(`${day}T23:59:59`).getTime();
  }
  return scheduleStartMs(schedule);
};

/**
 * Por que a equipe da escala não pode mudar agora (a API recusa escalar, convocar e
 * substituir em escala que não está aberta ou que já começou). `null` = pode.
 */
const teamLockedReason = (schedule: ScheduleWhen & { status: ScheduleStatus }) => {
  if (schedule.status !== 'OPEN') {
    return `Esta escala está ${scheduleStatusMap[schedule.status].label.toLowerCase()}: mude a situação para "Aberta" para alterar a equipe.`;
  }
  if (scheduleUpcomingUntilMs(schedule) < Date.now()) {
    return 'Esta escala já começou: a equipe não pode mais ser alterada.';
  }
  return null;
};

const toShortDate = (value: string) =>
  new Date(value).toLocaleDateString('pt-BR', {
    // Date-only fica em UTC; timestamp real (ex.: createdAt de troca) no local
    ...(isMidnightUtc(value) ? { timeZone: 'UTC' as const } : {}),
    day: '2-digit',
    month: '2-digit',
  });

const toDateTag = (value: string, dateOnly?: boolean) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleDateString('pt-BR', {
    ...(isDateOnly(value, dateOnly) ? { timeZone: 'UTC' as const } : {}),
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
};

const toBucket = (value: string, dateOnly?: boolean) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return new Intl.DateTimeFormat('en-CA', {
    dateStyle: 'short',
    ...(isDateOnly(value, dateOnly) ? { timeZone: 'UTC' } : {}),
  }).format(date);
};

const todayIsoDate = () => {
  const now = new Date();
  const tz = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return tz.toISOString().slice(0, 10);
};

const addDays = (date: Date, days: number) => {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
};

/** Grade do calendário do mês: do domingo anterior ao dia 1º, 6 semanas fixas (datas locais). */
const calendarGridRange = (month: Date) => {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  return { start, end: addDays(start, 41) };
};

/** Passado trazido na lista de escalas (as futuras vêm todas). */
const SCHEDULES_PAST_DAYS = 90;

const getPastoralName = (eventPastoral?: EventPastoral | null) =>
  eventPastoral?.communityPastoral?.globalPastoral?.name || 'Pastoral';

const getPastoralProgress = (schedule: Schedule) => {
  // Fonte preferida: as pastorais da PRÓPRIA escala (vagas editáveis por escala).
  // Fallback: as do evento (listagens que não trazem schedule.pastorals).
  const source =
    schedule.pastorals && schedule.pastorals.length > 0
      ? schedule.pastorals.map((pastoral) => ({
          communityPastoralId: pastoral.communityPastoralId,
          name: pastoral.communityPastoral?.globalPastoral?.name || 'Pastoral',
          role: pastoral.role ?? undefined,
          isLeader: pastoral.isLeader,
          requiredPeople: Number(pastoral.requiredPeople || 0),
        }))
      : (schedule.event.eventPastorals || []).map((eventPastoral) => ({
          communityPastoralId: eventPastoral.communityPastoralId,
          name: getPastoralName(eventPastoral),
          role: eventPastoral.role,
          isLeader: eventPastoral.isLeader,
          requiredPeople: Number(eventPastoral.requiredPeople || 0),
        }));

  return source.map((item) => {
    const assignedCount = schedule.assignments.filter(
      (assignment) => assignment.communityPastoral?.id === item.communityPastoralId,
    ).length;

    // Pastoral que escala por GRUPOS: o progresso conta grupos distintos.
    // O payload normalizado entrega as pastorais da escala em event.eventPastorals.
    const byGroup = Boolean(
      schedule.pastorals?.find(
        (pastoral) => pastoral.communityPastoralId === item.communityPastoralId,
      )?.communityPastoral?.scheduleByGroup ??
        ((schedule.event.eventPastorals || []) as any[]).find(
          (eventPastoral) => eventPastoral.communityPastoralId === item.communityPastoralId,
        )?.communityPastoral?.scheduleByGroup,
    );
    const groupsAssigned = byGroup
      ? new Set(
          schedule.assignments
            .filter(
              (assignment) =>
                assignment.communityPastoral?.id === item.communityPastoralId &&
                assignment.pastoralGroup,
            )
            .map((assignment) => assignment.pastoralGroup!.id),
        ).size
      : 0;
    const effectiveAssigned = byGroup ? groupsAssigned : assignedCount;

    // Selo de origem: pastoral de OUTRA comunidade servindo aqui
    const linkedPastoral = ((schedule.event.eventPastorals || []) as any[]).find(
      (eventPastoral) => eventPastoral.communityPastoralId === item.communityPastoralId,
    );
    const scheduleCommunityId = schedule.event.community?.id ?? null;
    const pastoralCommunity = linkedPastoral?.communityPastoral?.community ?? null;
    const foreignCommunityName =
      pastoralCommunity && scheduleCommunityId && pastoralCommunity.id !== scheduleCommunityId
        ? pastoralCommunity.name
        : null;

    return {
      ...item,
      assignedCount: effectiveAssigned,
      remainingPeople:
        item.requiredPeople > 0 ? Math.max(item.requiredPeople - effectiveAssigned, 0) : null,
      byGroup,
      peopleAssigned: assignedCount,
      foreignCommunityName,
    };
  });
};

const SchedulesPage: React.FC = () => {
  const { user: currentUser } = useAuth();
  const managerRole = canManageSchedule(currentUser?.role as UserRole | undefined);
  const isPastoralCoordinator = currentUser?.role === 'PASTORAL_COORDINATOR';

  const [events, setEvents] = useState<EventItem[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [overview, setOverview] = useState<OverviewItem[]>([]);
  // Visualização do resumo: cards (padrão), lista compacta ou calendário
  const [overviewView, setOverviewView] = useState<'cards' | 'list' | 'calendar'>(() => {
    const stored = localStorage.getItem('schedules:overviewView');
    return stored === 'list' || stored === 'calendar' ? stored : 'cards';
  });
  const changeOverviewView = (view: 'cards' | 'list' | 'calendar') => {
    setOverviewView(view);
    localStorage.setItem('schedules:overviewView', view);
  };
  // Linha expandida na visão em lista (mostra os membros escalados)
  const [expandedOverviewId, setExpandedOverviewId] = useState<string | null>(null);
  // Calendário: mês exibido + escala selecionada (mostra quem serve)
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [calSelectedId, setCalSelectedId] = useState<string | null>(null);
  // Mostrar os membros escalados dentro das células do calendário
  const [calShowMembers, setCalShowMembers] = useState(
    () => localStorage.getItem('schedules:calMembers') !== 'off',
  );
  const toggleCalMembers = () => {
    setCalShowMembers((prev) => {
      localStorage.setItem('schedules:calMembers', prev ? 'off' : 'on');
      return !prev;
    });
  };
  const [loading, setLoading] = useState(true);
  // Depois da primeira carga, as recargas não trocam a tela (nem desmontam os modais)
  const [hasLoaded, setHasLoaded] = useState(false);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [assignSubmitting, setAssignSubmitting] = useState(false);

  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ScheduleStatus>('all');
  const [eventFilter, setEventFilter] = useState('');
  const [showPastSchedules, setShowPastSchedules] = useState(false);
  // Quantos dias do passado a lista traz; "Ver escalas mais antigas" amplia a janela.
  // O ref guarda o valor para as recargas disparadas por ações já em andamento.
  const [schedulesPastDays, setSchedulesPastDays] = useState(SCHEDULES_PAST_DAYS);
  const schedulesPastDaysRef = useRef(SCHEDULES_PAST_DAYS);
  const [showCreateModal, setShowCreateModal] = useState(false);
  // Evento multi-dia: criar uma escala para cada dia pendente do período
  const [createAllDays, setCreateAllDays] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);

  const [createForm, setCreateForm] = useState<CreateScheduleForm>({
    eventId: '',
    title: '',
    description: '',
    date: '',
    pastoralSettings: [],
  });
  const [activeSchedule, setActiveSchedule] = useState<Schedule | null>(null);

  const [assignmentForm, setAssignmentForm] = useState<AssignmentForm>({
    memberId: '',
    role: '',
    communityPastoralId: '',
  });
  const [assignmentStatusFilter, setAssignmentStatusFilter] = useState<'all' | AssignmentStatus>('all');
  const [assignmentSearch, setAssignmentSearch] = useState('');

  const [candidates, setCandidates] = useState<ScheduleCandidatesResponse | null>(null);
  const [eligibleLoading, setEligibleLoading] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  // Preencher vaga: candidatos em cards ou lista compacta
  const [assignView, setAssignView] = useState<'cards' | 'list'>(
    () => (localStorage.getItem('schedules:assignView') === 'list' ? 'list' : 'cards'),
  );
  const changeAssignView = (view: 'cards' | 'list') => {
    setAssignView(view);
    localStorage.setItem('schedules:assignView', view);
  };
  const [memberPastoralFilter, setMemberPastoralFilter] = useState('all');
  const [candidateFilter, setCandidateFilter] = useState<CandidateFilter>('all');
  const [expandedCandidateId, setExpandedCandidateId] = useState('');

  const [overviewFrom, setOverviewFrom] = useState(todayIsoDate());
  const [exportingPdf, setExportingPdf] = useState(false);
  const [overviewTo, setOverviewTo] = useState(toDateTimeInput(addDays(new Date(), 30).toISOString()).slice(0, 10));

  // Escala sem evento (Fase 4.1)
  const [fixedPending, setFixedPending] = useState<FixedPendingItem[]>([]);
  const [fixedOnlyMine, setFixedOnlyMine] = useState(
    () => currentUser?.role === 'PASTORAL_COORDINATOR',
  );
  const [generatingFixedKey, setGeneratingFixedKey] = useState<string | null>(null);
  // Pendencias da agenda fixa do mes exibido no calendario
  const [fixedPendingMonth, setFixedPendingMonth] = useState<FixedPendingItem[]>([]);
  const [generatingAllFixed, setGeneratingAllFixed] = useState(false);
  const [showStandaloneModal, setShowStandaloneModal] = useState(false);
  const [standaloneSubmitting, setStandaloneSubmitting] = useState(false);
  const [standaloneForm, setStandaloneForm] = useState({
    title: '',
    description: '',
    date: '',
    communityId: '',
    startTime: '',
    endTime: '',
    location: '',
  });
  // Pastorais da comunidade escolhida e as vagas marcadas (communityPastoralId -> vagas)
  const [standalonePastorals, setStandalonePastorals] = useState<Array<{ id: string; name: string }>>([]);
  const [standalonePastoralsLoading, setStandalonePastoralsLoading] = useState(false);
  const [standaloneSlots, setStandaloneSlots] = useState<Record<string, number>>({});
  const coordinatedPastoralIds = useCoordinatedPastoralIds();
  // Falha da carga principal: com a lista vazia, mostra "Tentar de novo" em vez de "nenhuma escala"
  const [loadError, setLoadError] = useState<string | null>(null);

  // Gerador de rodízio (Fase 4.6)
  const [showRotationModal, setShowRotationModal] = useState(false);
  const [rotationSelection, setRotationSelection] = useState<string[]>([]);
  const [rotationPreview, setRotationPreview] = useState<RotationResponse | null>(null);
  const [rotationLoading, setRotationLoading] = useState(false);
  // Vagas definidas na geração do rodízio: scheduleId -> (communityPastoralId -> vagas)
  const [rotationSlots, setRotationSlots] = useState<Record<string, Record<string, number>>>({});
  // Vagas mexidas depois da prévia: publicar agora gravaria nomes que a pessoa não viu
  const [rotationPreviewStale, setRotationPreviewStale] = useState(false);
  // Casais juntos (aplica nas pastorais com a regra ativa)
  const [rotationCouples, setRotationCouples] = useState(true);

  // Edição de vagas da escala (detalhe)
  const [slotsEdit, setSlotsEdit] = useState<null | {
    scheduleId: string;
    items: Array<{ communityPastoralId: string; name: string; requiredPeople: number }>;
  }>(null);
  const [slotsSaving, setSlotsSaving] = useState(false);
  // Substituição de membro: ao escalar o novo, o anterior é removido
  const [replaceTarget, setReplaceTarget] = useState<Assignment | null>(null);
  // Convocação em lote (toda a pastoral de uma vez — reunião, mutirão)
  const [bulkTarget, setBulkTarget] = useState<{ communityPastoralId: string; name: string; remaining: number | null } | null>(null);
  const [bulkRole, setBulkRole] = useState('');
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  // Travas contra clique duplo: criar escala e ações na linha do escalado
  const createScheduleLock = useSubmitLock();
  // Criação em vários dias: quantas já foram, para o botão mostrar "Cadastrando 3 de 9…"
  const [createProgress, setCreateProgress] = useState<{ done: number; total: number } | null>(null);
  const assignmentActionLock = useSubmitLock();
  // Respostas fora de ordem (troca rápida de mês/período): só a última grava
  const latestOverview = useLatestRequest();
  const latestFixedMonth = useLatestRequest();
  const latestSchedules = useLatestRequest();

  const headers = {
    Authorization: `Bearer ${localStorage.getItem('token')}`,
  };

  /** Primeiro dia do evento ainda sem escala, mantendo o horário de início. */
  const firstPendingDateInput = (eventItem: EventItem): string => {
    const done = scheduledDaysByEvent.get(eventItem.id);
    const pending = eventDayKeys(eventItem).find((day) => !done?.has(day));
    if (!pending) return toDateTimeInput(eventItem.startDate);
    const time = toDateTimeInput(eventItem.startDate).slice(11) || '00:00';
    return `${pending}T${time}`;
  };

  const resetCreateForm = () => {
    setCreateForm({
      eventId: '',
      title: '',
      description: '',
      date: '',
      pastoralSettings: [],
    });
    setCreateAllDays(false);
  };

  const resetAssignmentForm = () => {
    setAssignmentForm({
      memberId: '',
      role: '',
      communityPastoralId: '',
    });
    setMemberSearch('');
    setMemberPastoralFilter('all');
    setCandidateFilter('all');
    setAssignmentStatusFilter('all');
    setAssignmentSearch('');
    setExpandedCandidateId('');
  };

  const buildCreatePastoralSettings = (eventItem?: EventItem | null): CreateSchedulePastoralSetting[] => {
    if (!eventItem?.eventPastorals?.length) {
      return [];
    }

    return eventItem.eventPastorals.map((eventPastoral) => ({
      communityPastoralId: eventPastoral.communityPastoralId,
      name: eventPastoral.communityPastoral?.globalPastoral?.name || 'Pastoral',
      role: eventPastoral.role,
      requiredPeople: Number(eventPastoral.requiredPeople || 0),
    }));
  };

  const handleCreateEventChange = (eventId: string) => {
    const selectedEvent = events.find((eventItem) => eventItem.id === eventId);

    setCreateForm((prev) => ({
      ...prev,
      eventId,
      title: selectedEvent ? `Escala - ${selectedEvent.title}` : prev.title,
      date: selectedEvent ? firstPendingDateInput(selectedEvent) : prev.date,
      pastoralSettings: buildCreatePastoralSettings(selectedEvent),
    }));
    setCreateAllDays(false);
  };

  const handleCreatePastoralRequiredPeopleChange = (communityPastoralId: string, rawValue: string) => {
    const nextValue = Math.max(0, Number(rawValue || 0));

    setCreateForm((prev) => ({
      ...prev,
      pastoralSettings: prev.pastoralSettings.map((item) =>
        item.communityPastoralId === communityPastoralId
          ? {
              ...item,
              requiredPeople: Number.isFinite(nextValue) ? nextValue : 0,
            }
          : item,
      ),
    }));
  };

  const syncScheduleState = (updatedSchedule: Schedule) => {
    setActiveSchedule(updatedSchedule);
    setSchedules((prev) => prev.map((item) => (item.id === updatedSchedule.id ? updatedSchedule : item)));
    return updatedSchedule;
  };

  const fetchScheduleById = async (scheduleId: string, withLoading = false) => {
    if (withLoading) {
      setDetailLoading(true);
    }

    try {
      const response = await axios.get<Schedule>(`${API_URL}/schedules/${scheduleId}`, { headers });
      return syncScheduleState(response.data);
    } catch (error: any) {
      console.error('Erro ao carregar detalhe da escala', error);
      notify.error(getErrorMessage(error, 'Não foi possível carregar a escala'));
      return null;
    } finally {
      if (withLoading) {
        setDetailLoading(false);
      }
    }
  };

  /**
   * Período do resumo. No calendário vale o mês exibido (não os campos De/Até):
   * 'grid' = as 6 semanas da grade com um dia de folga de cada lado (escala de
   * evento às 21:00 cai em 00:00Z do dia seguinte); 'month' = só o mês (PDF).
   */
  const overviewRangeParams = (calendarSpan: 'grid' | 'month'): Record<string, string> => {
    if (overviewView === 'calendar') {
      const span =
        calendarSpan === 'grid'
          ? calendarGridRange(calMonth)
          : {
              start: new Date(calMonth.getFullYear(), calMonth.getMonth(), 1),
              end: new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 0),
            };
      const margin = calendarSpan === 'grid' ? 1 : 0;
      return {
        from: `${toDayKey(addDays(span.start, -margin), false)}T00:00:00.000Z`,
        to: `${toDayKey(addDays(span.end, margin), false)}T23:59:59.999Z`,
      };
    }
    const params: Record<string, string> = {};
    if (overviewFrom) {
      // Range em UTC: meia-noite LOCAL virava 03:00Z e excluía as escalas
      // date-only (00:00Z) do PRÓPRIO dia do filtro
      params.from = `${overviewFrom}T00:00:00.000Z`;
    }
    if (overviewTo) {
      params.to = `${overviewTo}T23:59:59.999Z`;
    }
    return params;
  };

  const fetchOverview = async () => {
    if (!managerRole) {
      return;
    }

    const isLatest = latestOverview();
    setOverviewLoading(true);
    try {
      const response = await axios.get(`${API_URL}/schedules/coordinator-overview`, {
        headers,
        params: overviewRangeParams('grid'),
      });
      if (!isLatest()) return;
      setOverview(response.data || []);
    } catch (error: any) {
      if (!isLatest()) return;
      if (error?.response?.status !== 403) {
        notify.error(getErrorMessage(error, 'Não foi possível carregar o resumo do coordenador'));
      }
      setOverview([]);
    } finally {
      if (isLatest()) setOverviewLoading(false);
    }
  };

  /** Recarga leve depois de mexer numa escala aberta: ela e o resumo, sem refazer a página. */
  const refreshScheduleAndOverview = async (scheduleId: string) => {
    await Promise.all([fetchScheduleById(scheduleId), fetchOverview()]);
  };

  const handleExportPdf = async () => {
    setExportingPdf(true);
    try {
      const params = overviewRangeParams('month');

      const response = await axios.get(`${API_URL}/schedules/export.pdf`, {
        headers,
        params,
        responseType: 'blob',
        // Gerar o PDF de um mês cheio pode passar do prazo padrão de 30 s
        timeout: 120_000,
      });

      saveBlob(response.data, `escala-${params.from?.slice(0, 10) || 'periodo'}.pdf`);
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível gerar o PDF da escala'));
    } finally {
      setExportingPdf(false);
    }
  };

  const fetchData = async () => {
    const isLatest = latestSchedules();
    setLoading(true);
    setLoadError(null);
    try {
      // Janela explícita: os últimos meses do passado e todas as futuras (sem
      // `from` a API devolveria o histórico do escopo inteiro). Os eventos
      // (pendências, filtro e escolha do evento) ficam sempre na janela padrão;
      // só as escalas acompanham "Ver escalas mais antigas".
      const dayStartIso = (pastDays: number) =>
        `${toDateTimeInput(addDays(new Date(), -pastDays).toISOString()).slice(0, 10)}T00:00:00.000Z`;
      const eventsFrom = dayStartIso(SCHEDULES_PAST_DAYS);
      const schedulesFrom = dayStartIso(schedulesPastDaysRef.current);
      // Eventos são auxiliares (pendências, filtro, Nova escala): a falha deles não esvazia a lista
      const [eventsResult, schedulesResult] = await Promise.allSettled([
        axios.get(`${API_URL}/events`, { headers, params: { from: eventsFrom } }),
        axios.get(`${API_URL}/schedules`, { headers, params: { from: schedulesFrom } }),
      ]);
      // Outra carga começou depois (ex.: ampliou o período): só a última grava
      if (!isLatest()) return;
      if (schedulesResult.status === 'rejected') throw schedulesResult.reason;

      setSchedules(schedulesResult.value.data || []);
      if (eventsResult.status === 'fulfilled') {
        setEvents(eventsResult.value.data || []);
      } else {
        notify.error(getErrorMessage(eventsResult.reason, 'Não foi possível carregar os eventos'));
      }

      if (managerRole) {
        await fetchOverview();
        axios
          .get(`${API_URL}/mass-schedules/pending`, {
            headers,
            params: {
              from: todayIsoDate(),
              to: toDateTimeInput(addDays(new Date(), 30).toISOString()).slice(0, 10),
            },
          })
          .then((res) => setFixedPending(res.data || []))
          .catch(() => setFixedPending([]));
      } else {
        setOverview([]);
        setFixedPending([]);
      }
    } catch (error: any) {
      if (!isLatest()) return;
      console.error('Erro ao carregar dados de escalas', error);
      const message = getErrorMessage(error, 'Não foi possível carregar as escalas');
      setLoadError(message);
      notify.error(message);
    } finally {
      if (isLatest()) {
        setLoading(false);
        setHasLoaded(true);
      }
    }
  };

  // Amplia a janela do passado em um ano e recarrega, já mostrando as anteriores
  const loadOlderSchedules = () => {
    const next = schedulesPastDaysRef.current + 365;
    schedulesPastDaysRef.current = next;
    setSchedulesPastDays(next);
    setShowPastSchedules(true);
    void fetchData();
  };

  useEffect(() => {
    fetchData();
  }, []);

  const getFilteredSchedules = useMemo(() => {
    return schedules.filter((schedule) => {
      const text = searchText.toLowerCase().trim();
      const bySearch =
        !text ||
        schedule.title.toLowerCase().includes(text) ||
        schedule.event.title.toLowerCase().includes(text) ||
        schedule.event.community?.name.toLowerCase().includes(text);
      const byStatus = statusFilter === 'all' || schedule.status === statusFilter;
      const byEvent = !eventFilter || schedule.event.id === eventFilter;
      return bySearch && byStatus && byEvent;
    });
  }, [schedules, searchText, statusFilter, eventFilter]);

  const groupedSchedules = useMemo(() => {
    const result: Record<string, Schedule[]> = {};
    for (const schedule of getFilteredSchedules) {
      const key = toBucket(schedule.date, schedule.isStandalone);
      if (!key) continue;
      if (!result[key]) {
        result[key] = [];
      }
      result[key].push(schedule);
    }

    return Object.entries(result)
      .map(([date, list]) => ({ date, list: list.sort((a, b) => scheduleStartMs(a) - scheduleStartMs(b)) }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [getFilteredSchedules]);

  // A lista abre de hoje em diante; as anteriores (já carregadas) ficam atrás de um botão
  const todayKeyForList = todayIsoDate();
  const visibleScheduleGroups = showPastSchedules
    ? groupedSchedules
    : groupedSchedules.filter((group) => group.date >= todayKeyForList);
  const pastSchedulesCount = groupedSchedules
    .filter((group) => group.date < todayKeyForList)
    .reduce((acc, group) => acc + group.list.length, 0);

  // Nova escala: só eventos em andamento ou futuros (a API recusa data passada)
  const selectableEvents = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    return events.filter((eventItem) => new Date(eventItem.endDate ?? eventItem.startDate) >= startOfToday);
  }, [events]);

  // Dias já escalados por evento — evento multi-dia recebe UMA escala por dia
  const scheduledDaysByEvent = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const schedule of schedules) {
      if (schedule.isStandalone) continue;
      const eventId = schedule.event?.id;
      if (!eventId) continue;
      if (!map.has(eventId)) map.set(eventId, new Set());
      const days = map.get(eventId)!;
      // Escala de evento é instante real: o dia é o LOCAL (21:00 de Brasília = 00:00Z)
      days.add(toDayKey(schedule.date, false));
    }
    return map;
  }, [schedules]);

  const eventsWithoutSchedule = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    return events
      // Só é pendência o evento com pastoral vinculada (reunião, festa ou retiro sem pastoral
      // não terá escala); os demais continuam disponíveis em "Nova escala"
      .filter((event) => (event.eventPastorals?.length ?? 0) > 0)
      // Permanece pendente enquanto houver DIA do evento sem escala
      .filter((event) => {
        const done = scheduledDaysByEvent.get(event.id);
        return eventDayKeys(event).some((day) => !done?.has(day));
      })
      // Apenas eventos futuros ou ainda em andamento (multi-dia)
      .filter((event) => new Date(event.endDate ?? event.startDate) >= startOfToday)
      .filter((event) => {
        if (!searchText) return true;
        const text = searchText.toLowerCase().trim();
        return (
          event.title.toLowerCase().includes(text) ||
          event.type.toLowerCase().includes(text) ||
          (event.community?.name || '').toLowerCase().includes(text)
        );
      })
      .sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());
  }, [events, scheduledDaysByEvent, searchText]);

  /** `dayKey` (YYYY-MM-DD) força o dia — clique numa pendência do calendário */
  const openCreate = (event?: EventItem, dayKey?: string) => {
    resetCreateForm();
    if (event) {
      const time = toDateTimeInput(event.startDate).slice(11) || '00:00';
      setCreateForm({
        eventId: event.id,
        title: `Escala - ${event.title}`,
        description: '',
        date: dayKey ? `${dayKey}T${time}` : firstPendingDateInput(event),
        pastoralSettings: buildCreatePastoralSettings(event),
      });
    }
    setShowCreateModal(true);
  };

  const openDetail = async (schedule: Schedule) => {
    setActiveSchedule(schedule);
    setAssignmentSearch('');
    setAssignmentStatusFilter('all');
    setShowDetailModal(true);
    await fetchScheduleById(schedule.id, true);
  };

  const myPastoralIds = useMemo(
    () => new Set((currentUser?.pastorals ?? []).map((pastoral) => pastoral.id)),
    [currentUser],
  );

  const visibleFixedPending = useMemo(
    () =>
      fixedPending.filter(
        (item) =>
          !fixedOnlyMine ||
          myPastoralIds.size === 0 ||
          item.pastorals.some((pastoral) => myPastoralIds.has(pastoral.id)),
      ),
    [fixedPending, fixedOnlyMine, myPastoralIds],
  );

  const handleGenerateFixed = async (item: FixedPendingItem) => {
    const key = `${item.massScheduleId}-${item.date}`;
    setGeneratingFixedKey(key);
    try {
      const response = await axios.post(
        `${API_URL}/mass-schedules/${item.massScheduleId}/schedule`,
        { date: item.date },
        { headers },
      );
      notify.success('Escala criada. Agora escale os membros.');
      setFixedPendingMonth((prev) =>
        prev.filter(
          (pending) =>
            !(pending.massScheduleId === item.massScheduleId && pending.date === item.date),
        ),
      );
      await fetchData();
      const created = response.data;
      if (created?.id) {
        const full = await fetchScheduleById(created.id, true);
        if (full) {
          setActiveSchedule(full);
          setAssignmentSearch('');
          setAssignmentStatusFilter('all');
          setShowDetailModal(true);
        }
      }
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível gerar a escala'));
    } finally {
      setGeneratingFixedKey(null);
    }
  };

  const handleGenerateAllFixed = async (
    items: FixedPendingItem[],
    range: { from: string; to: string },
    scopeLabel: string,
  ) => {
    if (items.length === 0 || generatingAllFixed) return;
    const proceed = await confirm.action(
      'Gerar todas as escalas?',
      `Serão criadas ${items.length} escala(s) da agenda fixa (${scopeLabel}), copiando as pastorais e vagas de cada horário. Deseja continuar?`,
      `Gerar ${items.length} escala(s)`,
    );
    if (!proceed) return;
    setGeneratingAllFixed(true);
    try {
      const response = await axios.post(
        `${API_URL}/mass-schedules/generate-pending`,
        {
          from: range.from,
          to: range.to,
          pastoralIds:
            fixedOnlyMine && myPastoralIds.size > 0 ? Array.from(myPastoralIds) : undefined,
        },
        // Cria uma escala por horário, uma a uma: o mês inteiro passa dos 30 s do padrão
        { headers, timeout: 120_000 },
      );
      const { created = 0, failed = 0, schedules: createdSchedules = [] } = response.data ?? {};
      const createdKeys = new Set(
        createdSchedules.map((item: any) => `${item.massScheduleId}:${item.date}`),
      );
      setFixedPendingMonth((prev) =>
        prev.filter((pending) => !createdKeys.has(`${pending.massScheduleId}:${pending.date}`)),
      );
      if (failed > 0) {
        notify.warning(`${created} escala(s) criada(s); ${failed} falharam.`);
      } else {
        notify.success(`${created} escala(s) criada(s). Agora escale os membros de cada uma.`);
      }
      await fetchData();
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível gerar as escalas'));
    } finally {
      setGeneratingAllFixed(false);
    }
  };

  // ===== Escala sem evento (serviço contínuo) =====

  const resetStandaloneForm = () => {
    setStandaloneForm({ title: '', description: '', date: '', communityId: '', startTime: '', endTime: '', location: '' });
    setStandaloneSlots({});
  };

  // Pastorais da comunidade escolhida na escala avulsa (coordenador de pastoral: só as que coordena)
  useEffect(() => {
    const communityId = standaloneForm.communityId;
    setStandaloneSlots({});
    if (!showStandaloneModal || !communityId) {
      setStandalonePastorals([]);
      return;
    }
    let active = true;
    setStandalonePastoralsLoading(true);
    axios
      .get(`${API_URL}/pastorals/community`, { headers, params: { communityId } })
      .then((res) => {
        if (!active) return;
        const list: Array<{ id: string; name: string }> = (Array.isArray(res.data) ? res.data : [])
          .filter((item: any) => item?.communityId === communityId)
          .map((item: any) => ({ id: item.id, name: item.globalPastoral?.name || 'Pastoral' }))
          .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'pt-BR'));
        setStandalonePastorals(
          currentUser?.role === 'PASTORAL_COORDINATOR'
            ? list.filter((item) => coordinatedPastoralIds?.has(item.id))
            : list,
        );
      })
      .catch(() => {
        if (active) setStandalonePastorals([]);
      })
      .finally(() => {
        if (active) setStandalonePastoralsLoading(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showStandaloneModal, standaloneForm.communityId, coordinatedPastoralIds]);

  const toggleStandalonePastoral = (pastoralId: string, checked: boolean) => {
    setStandaloneSlots((prev) => {
      const next = { ...prev };
      if (checked) next[pastoralId] = prev[pastoralId] ?? 1;
      else delete next[pastoralId];
      return next;
    });
  };

  const handleCreateStandalone = async (formEvent: React.FormEvent) => {
    formEvent.preventDefault();
    if (!standaloneForm.communityId || !standaloneForm.date) {
      notify.warning('Escolha a comunidade e o dia da escala');
      return;
    }
    setStandaloneSubmitting(true);
    try {
      await axios.post(
        `${API_URL}/schedules/standalone`,
        {
          title: standaloneForm.title,
          description: standaloneForm.description || undefined,
          // Só o dia (AAAA-MM-DD): a hora vem do Início
          date: standaloneForm.date,
          communityId: standaloneForm.communityId,
          startTime: standaloneForm.startTime || undefined,
          endTime: standaloneForm.endTime || undefined,
          location: standaloneForm.location || undefined,
          pastoralSettings: Object.entries(standaloneSlots).map(([communityPastoralId, requiredPeople]) => ({
            communityPastoralId,
            requiredPeople: Math.max(0, Number(requiredPeople) || 0),
          })),
        },
        { headers },
      );
      notify.success('Escala de serviço contínuo criada.');
      setShowStandaloneModal(false);
      resetStandaloneForm();
      fetchData();
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível criar a escala avulsa'));
    } finally {
      setStandaloneSubmitting(false);
    }
  };

  // ===== Gerador de rodízio =====

  /** Escala elegível ao rodízio: aberta e de hoje em diante (dia inteiro conta). */
  const isRotationEligible = (schedule: Schedule) => {
    // Dia civil da escala (só-dia ou instante local) contra o dia de hoje
    return schedule.status === 'OPEN' && toDayKey(schedule.date, schedule.isStandalone) >= todayIsoDate();
  };

  const openRotation = () => {
    const openIds = schedules
      .filter((schedule) => isRotationEligible(schedule))
      .map((schedule) => schedule.id);
    setRotationSelection(openIds);
    setRotationPreview(null);
    setRotationSlots({});
    setShowRotationModal(true);
  };

  /** "Preencher automático" da gestão: gerador de rodízio focado numa única escala. */
  const openRotationForSchedule = (scheduleId: string) => {
    setRotationSelection([scheduleId]);
    setRotationPreview(null);
    setRotationSlots({});
    setShowRotationModal(true);
  };

  /** Vagas por pastoral definidas na tela do rodízio, no formato do backend. */
  const buildSlotOverrides = () =>
    Object.entries(rotationSlots)
      .map(([scheduleId, settings]) => ({
        scheduleId,
        settings: Object.entries(settings).map(([communityPastoralId, requiredPeople]) => ({
          communityPastoralId,
          requiredPeople: Math.max(0, Number(requiredPeople || 0)),
        })),
      }))
      .filter((override) => override.settings.length > 0);

  const setRotationSlot = (scheduleId: string, communityPastoralId: string, value: number) => {
    setRotationPreviewStale(true);
    setRotationSlots((prev) => ({
      ...prev,
      [scheduleId]: { ...(prev[scheduleId] || {}), [communityPastoralId]: Math.max(0, value) },
    }));
  };

  // ===== Edição de vagas da escala (detalhe) =====

  const openSlotsEdit = () => {
    if (!activeSchedule) return;
    setSlotsEdit({
      scheduleId: activeSchedule.id,
      items: detailPastoralProgress.map((pastoral) => ({
        communityPastoralId: pastoral.communityPastoralId,
        name: pastoral.name,
        requiredPeople: pastoral.requiredPeople,
      })),
    });
  };

  const handleSaveSlots = async () => {
    if (!slotsEdit) return;
    setSlotsSaving(true);
    try {
      await axios.patch(
        `${API_URL}/schedules/${slotsEdit.scheduleId}/pastorals`,
        {
          pastoralSettings: slotsEdit.items.map((item) => ({
            communityPastoralId: item.communityPastoralId,
            requiredPeople: Number(item.requiredPeople || 0),
          })),
        },
        { headers },
      );
      notify.success('Vagas atualizadas.');
      setSlotsEdit(null);
      await fetchScheduleById(slotsEdit.scheduleId, true);
      fetchData();
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível salvar as vagas'));
    } finally {
      setSlotsSaving(false);
    }
  };

  const toggleRotationSchedule = (scheduleId: string) => {
    setRotationSelection((prev) =>
      prev.includes(scheduleId) ? prev.filter((id) => id !== scheduleId) : [...prev, scheduleId],
    );
    setRotationPreview(null);
  };

  const handleGenerateRotation = async (dryRun: boolean) => {
    if (!rotationSelection.length) {
      notify.warning('Selecione ao menos uma escala aberta.');
      return;
    }
    setRotationLoading(true);
    try {
      const response = await axios.post<RotationResponse>(
        `${API_URL}/schedules/generate`,
        {
          scheduleIds: rotationSelection,
          dryRun,
          slotOverrides: buildSlotOverrides(),
          couplesTogether: rotationCouples,
        },
        // O rodízio calcula os candidatos de cada escala escolhida: pode passar dos 30 s do padrão
        { headers, timeout: 120_000 },
      );
      setRotationPreview(response.data);
      setRotationPreviewStale(false);
      if (!dryRun) {
        notify.success(`Rodízio publicado: ${response.data.created ?? 0} atribuição(ões) criada(s) como pendentes.`);
        const allCoupleWarnings = response.data.preview.flatMap((item) => item.coupleWarnings ?? []);
        if (allCoupleWarnings.length > 0) {
          notify.warning(`💍 ${allCoupleWarnings.join(' | ')}`);
        }
        const allGroupWarnings = response.data.preview.flatMap((item) => item.groupWarnings ?? []);
        if (allGroupWarnings.length > 0) {
          notify.warning(`🎵 ${allGroupWarnings.join(' | ')}`);
        }
        setShowRotationModal(false);
        setRotationPreview(null);
        fetchData();
        // Mantém o modal de gestão (se aberto) com os dados frescos
        if (showDetailModal && activeSchedule) {
          void fetchScheduleById(activeSchedule.id, true);
        }
      }
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível gerar o rodízio'));
    } finally {
      setRotationLoading(false);
    }
  };

  const loadScheduleCandidates = async (
    scheduleId: string,
    preferredPastoralId = '',
    options: CandidateReloadOptions = {},
  ) => {
    setEligibleLoading(true);
    try {
      const response = await axios.get<ScheduleCandidatesResponse>(`${API_URL}/schedules/${scheduleId}/candidates`, {
        headers,
      });
      const data = response.data;
      setCandidates(data);
      const preservedPastoralId = options.preservePastoralId || preferredPastoralId;
      const resolvedPastoralId =
        preservedPastoralId || (data.pastorals.length === 1 ? data.pastorals[0].communityPastoralId : '');
      const resolvedRole =
        options.preserveRole ||
        data.pastorals.find((pastoral) => pastoral.communityPastoralId === resolvedPastoralId)?.role ||
        data.pastorals[0]?.role ||
        '';
      const resolvedMemberId =
        options.preserveMemberId &&
        data.members.some(
          (member) => member.id === options.preserveMemberId && !member.currentScheduleAssigned,
        )
          ? options.preserveMemberId
          : '';

      setAssignmentForm({
        memberId: resolvedMemberId,
        role: resolvedRole,
        communityPastoralId: resolvedPastoralId,
      });
      setMemberPastoralFilter(resolvedPastoralId || 'all');
      setCandidateFilter('all');
    } catch (error: any) {
      console.error('Erro ao buscar candidatos da escala', error);
      notify.error(getErrorMessage(error, 'Não foi possível carregar os candidatos da escala'));
      setCandidates(null);
    } finally {
      setEligibleLoading(false);
    }
  };

  const closeAssignModal = () => {
    setShowAssignModal(false);
    setCandidates(null);
    resetAssignmentForm();
    setReplaceTarget(null);
  };

  /** Abre a gestão da escala a partir do calendário/resumo (busca se não estiver na lista). */
  const openManageFromOverview = async (scheduleId: string) => {
    const existing = schedules.find((schedule) => schedule.id === scheduleId);
    if (existing) {
      void openDetail(existing);
      return;
    }
    setShowDetailModal(true);
    await fetchScheduleById(scheduleId, true);
  };

  const openAssign = async (schedule: Schedule, preferredPastoralId = '') => {
    setActiveSchedule(schedule);
    setShowAssignModal(true);
    resetAssignmentForm();
    await loadScheduleCandidates(schedule.id, preferredPastoralId);
  };

  const handlePastoralSelection = (communityPastoralId: string) => {
    const suggestedRole =
      candidates?.pastorals.find((pastoral) => pastoral.communityPastoralId === communityPastoralId)?.role || '';

    setAssignmentForm((prev) => ({
      ...prev,
      communityPastoralId,
      role: suggestedRole || prev.role,
    }));
    setMemberPastoralFilter(communityPastoralId || 'all');
    setExpandedCandidateId('');
  };

  const getFilteredAssignments = useMemo(() => {
    if (!activeSchedule) return [];
    return activeSchedule.assignments
      .filter((assignment) => assignmentStatusFilter === 'all' || assignment.status === assignmentStatusFilter)
      .filter((assignment) => {
        const q = assignmentSearch.toLowerCase().trim();
        if (!q) return true;
        return (
          assignment.member.fullName.toLowerCase().includes(q) ||
          assignment.role.toLowerCase().includes(q)
        );
      });
  }, [activeSchedule, assignmentStatusFilter, assignmentSearch]);

  const availableCandidates = useMemo(() => {
    if (!candidates) return [];

    return candidates.members.filter((member) => !member.currentScheduleAssigned);
  }, [candidates]);

  const filteredCandidates = useMemo(() => {
    if (!availableCandidates.length) return [];
    const q = memberSearch.toLowerCase().trim();
    return availableCandidates
      .filter((member) => {
        const matchText =
          !q || member.fullName.toLowerCase().includes(q) || (member.email || '').toLowerCase().includes(q);
        const matchPastoral =
          memberPastoralFilter === 'all' ||
          member.pastorals.some((pastoral) => pastoral.communityPastoralId === memberPastoralFilter);
        const matchRecommendation =
          candidateFilter === 'all' ||
          (candidateFilter === 'recommended' && member.recommendation.level === 'RECOMMENDED') ||
          (candidateFilter === 'attention' && member.recommendation.level === 'ATTENTION') ||
          (candidateFilter === 'conflict' && member.recommendation.level === 'CONFLICT');

        return matchText && matchPastoral && matchRecommendation;
      })
      .sort((a, b) => b.recommendation.score - a.recommendation.score || a.fullName.localeCompare(b.fullName));
  }, [availableCandidates, memberSearch, memberPastoralFilter, candidateFilter]);

  const candidateCounts = useMemo(() => {
    if (!availableCandidates.length) {
      return { all: 0, recommended: 0, attention: 0, conflict: 0 };
    }

    return availableCandidates.reduce(
      (acc, member) => {
        acc.all += 1;
        if (member.recommendation.level === 'RECOMMENDED') acc.recommended += 1;
        if (member.recommendation.level === 'ATTENTION') acc.attention += 1;
        if (member.recommendation.level === 'CONFLICT') acc.conflict += 1;
        return acc;
      },
      { all: 0, recommended: 0, attention: 0, conflict: 0 },
    );
  }, [availableCandidates]);

  const selectedCandidate = useMemo(() => {
    if (!assignmentForm.memberId || !candidates) {
      return null;
    }

    return candidates.members.find((member) => member.id === assignmentForm.memberId) || null;
  }, [candidates, assignmentForm.memberId]);

  const assignedMembersForPanel = useMemo(() => {
    if (!activeSchedule) {
      return [];
    }

    return [...activeSchedule.assignments]
      .filter(
        (assignment) =>
          !assignmentForm.communityPastoralId ||
          assignment.communityPastoral?.id === assignmentForm.communityPastoralId,
      )
      .sort((left, right) => left.member.fullName.localeCompare(right.member.fullName, 'pt-BR'));
  }, [activeSchedule, assignmentForm.communityPastoralId]);

  const roleSuggestions = useMemo(() => {
    const items = new Set<string>();

    activeSchedule?.event.eventPastorals?.forEach((eventPastoral) => {
      if (eventPastoral.role) {
        items.add(eventPastoral.role);
      }
    });

    candidates?.pastorals.forEach((pastoral) => {
      if (pastoral.role) {
        items.add(pastoral.role);
      }
    });

    selectedCandidate?.pastorals.forEach((pastoral) => {
      if (pastoral.eventRole) {
        items.add(pastoral.eventRole);
      }
      if (pastoral.role) {
        items.add(pastoral.role);
      }
    });

    return Array.from(items).filter(Boolean);
  }, [activeSchedule, candidates, selectedCandidate]);

  const detailPastoralProgress = useMemo(() => {
    if (!activeSchedule) return [];
    return getPastoralProgress(activeSchedule);
  }, [activeSchedule]);

  // Escalas do resumo agrupadas por dia (visão calendário)
  const overviewByDay = useMemo(() => {
    const map = new Map<string, OverviewItem[]>();
    for (const item of overview) {
      const key = toDayKey(item.date, item.isStandalone);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(item);
    }
    for (const list of map.values()) {
      list.sort((a, b) => scheduleStartMs(a) - scheduleStartMs(b));
    }
    return map;
  }, [overview]);

  // Células do mês exibido (inicia no domingo anterior; 6 semanas fixas)
  const calCells = useMemo(() => {
    const { start } = calendarGridRange(calMonth);
    return Array.from({ length: 42 }, (_, index) => {
      const date = addDays(start, index);
      return { date, key: toDayKey(date, false), inMonth: date.getMonth() === calMonth.getMonth() };
    });
  }, [calMonth]);

  // Impressão no calendário: só o mês exibido (a grade traz dias dos meses vizinhos)
  // A folha vai para o mural: escala cancelada não entra (não vale mais)
  const printOverview = useMemo(() => {
    const valid = overview.filter((item) => item.status !== 'CANCELLED');
    if (overviewView !== 'calendar') return valid;
    const monthKey = `${calMonth.getFullYear()}-${String(calMonth.getMonth() + 1).padStart(2, '0')}`;
    return valid.filter((item) => toDayKey(item.date, item.isStandalone).startsWith(monthKey));
  }, [overview, overviewView, calMonth]);

  const calSelected = useMemo(
    () => overview.find((item) => item.scheduleId === calSelectedId) ?? null,
    [overview, calSelectedId],
  );

  // Range visivel da grade do calendario (a partir de hoje); null se todo no passado
  const calFixedRange = () => {
    const { start, end } = calendarGridRange(calMonth);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (end < today) return null;
    return { from: toDayKey(start < today ? today : start, false), to: toDayKey(end, false) };
  };

  // Carrega as pendencias da agenda fixa para a grade do mes exibido
  useEffect(() => {
    if (!managerRole || overviewView !== 'calendar') return;
    const isLatest = latestFixedMonth();
    const range = calFixedRange();
    if (!range) {
      setFixedPendingMonth([]);
      return;
    }
    axios
      .get(`${API_URL}/mass-schedules/pending`, {
        headers,
        params: { from: range.from, to: range.to },
      })
      .then((res) => {
        if (isLatest()) setFixedPendingMonth(res.data || []);
      })
      .catch(() => {
        if (isLatest()) setFixedPendingMonth([]);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [managerRole, overviewView, calMonth]);

  // O resumo acompanha o período da tela: no calendário, cada troca de mês busca as
  // escalas da grade; ao voltar para cards/lista, vale de novo o De/Até. A primeira
  // carga fica com o fetchData.
  const overviewRangeKey = overviewView === 'calendar' ? `cal-${calMonth.getTime()}` : 'period';
  const overviewRangeKeyLoaded = useRef(overviewRangeKey);
  useEffect(() => {
    if (overviewRangeKeyLoaded.current === overviewRangeKey) return;
    overviewRangeKeyLoaded.current = overviewRangeKey;
    void fetchOverview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overviewRangeKey]);

  // Pendencias do mes visiveis (respeita o filtro "somente minhas pastorais")
  const visibleFixedPendingMonth = useMemo(
    () =>
      fixedPendingMonth.filter(
        (item) =>
          !fixedOnlyMine ||
          myPastoralIds.size === 0 ||
          item.pastorals.some((pastoral) => myPastoralIds.has(pastoral.id)),
      ),
    [fixedPendingMonth, fixedOnlyMine, myPastoralIds],
  );

  const fixedPendingByDay = useMemo(() => {
    const map = new Map<string, FixedPendingItem[]>();
    for (const item of visibleFixedPendingMonth) {
      if (!map.has(item.date)) map.set(item.date, []);
      map.get(item.date)!.push(item);
    }
    for (const list of map.values()) list.sort((a, b) => a.time.localeCompare(b.time));
    return map;
  }, [visibleFixedPendingMonth]);

  // Eventos sem escala, por dia (cada dia do evento ainda sem escala vira uma pendência)
  const eventsPendingByDay = useMemo(() => {
    const map = new Map<string, EventItem[]>();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayKey = toDayKey(startOfToday);
    const now = Date.now();
    for (const eventItem of eventsWithoutSchedule) {
      // Evento de hoje que já terminou não é mais pendência (o backend recusaria a escala)
      if (new Date(eventItem.endDate ?? eventItem.startDate).getTime() < now) continue;
      const done = scheduledDaysByEvent.get(eventItem.id);
      for (const day of eventDayKeys(eventItem)) {
        if (day < todayKey || done?.has(day)) continue;
        if (!map.has(day)) map.set(day, []);
        map.get(day)!.push(eventItem);
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());
    }
    return map;
  }, [eventsWithoutSchedule, scheduledDaysByEvent]);

  const overviewTotal = overview.length;
  const overviewAssignments = overview.reduce((acc, item) => acc + item.counts.total, 0);
  const overviewChecked = overview.reduce((acc, item) => acc + item.counts.checkedIn, 0);
  const overviewAttendance = overviewAssignments > 0 ? Math.round((overviewChecked / overviewAssignments) * 100) : 0;
  // B2: "abertas" são só as de hoje em diante — nada encerra escala vencida,
  // e contar as passadas fazia o número crescer para sempre
  const todayKeyForCounts = todayIsoDate();
  const openSchedulesCount = schedules.filter(
    (schedule) => schedule.status === 'OPEN' && toDayKey(schedule.date, schedule.isStandalone) >= todayKeyForCounts,
  ).length;
  // A lista só traz o passado a partir desta data: os números e avisos dizem o período
  const pastWindowLabel = addDays(new Date(), -schedulesPastDays).toLocaleDateString('pt-BR');
  const completedSchedulesCount = schedules.filter((schedule) => schedule.status === 'COMPLETED').length;
  // Como "Escalas abertas": só as escalas de hoje em diante
  const confirmedAssignmentsCount = schedules
    .filter((schedule) => toDayKey(schedule.date, schedule.isStandalone) >= todayKeyForCounts)
    .reduce(
      (acc, schedule) =>
        acc + schedule.assignments.filter((assignment) => assignment.status === 'CONFIRMED').length,
      0,
    );
  const pendingEventsPreview = eventsWithoutSchedule.slice(0, 5);
  // B2: próxima = a primeira que ainda não começou (sem horário, vale o dia
  // todo). Sem nenhuma futura, NÃO cai na mais antiga: o aviso diz isso.
  const nowMs = Date.now();
  const nextSchedule = [...schedules]
    .filter((schedule) => schedule.status !== 'CANCELLED' && scheduleUpcomingUntilMs(schedule) >= nowMs)
    .sort((left, right) => scheduleStartMs(left) - scheduleStartMs(right))[0];

  const eventPastoralText = (event: EventItem) => {
    if (!event.eventPastorals || event.eventPastorals.length === 0) {
      return 'Sem pastoral vinculada';
    }
    return event.eventPastorals
      .map((item) => {
        const name = item.communityPastoral?.globalPastoral?.name || 'Pastoral';
        const vagas = item.requiredPeople ? `${item.requiredPeople} vagas` : 'sem limite';
        return `${name} (${vagas})`;
      })
      .join(' | ');
  };

  const handleSubmitSchedule = async (event: React.FormEvent) => {
    event.preventDefault();
    await createScheduleLock.run(() => submitSchedule());
  };

  const submitSchedule = async () => {
    if (!createForm.eventId || !createForm.title || !createForm.date) {
      notify.warning('Informe evento, título e data');
      return;
    }

    const basePayload = {
      description: createForm.description,
      eventId: createForm.eventId,
      pastoralSettings: createForm.pastoralSettings.map((item) => ({
        communityPastoralId: item.communityPastoralId,
        requiredPeople: Number(item.requiredPeople || 0),
      })),
    };

    // Evento multi-dia: cria uma escala para cada dia ainda sem escala,
    // usando o horário informado no formulário para todos os dias.
    const selectedEvent = events.find((item) => item.id === createForm.eventId);
    if (createAllDays && selectedEvent && eventDayKeys(selectedEvent).length > 1) {
      const done = scheduledDaysByEvent.get(selectedEvent.id);
      const pendingDays = eventDayKeys(selectedEvent).filter((day) => !done?.has(day));
      if (pendingDays.length === 0) {
        notify.warning('Todos os dias deste evento já possuem escala.');
        return;
      }
      // Sem vagas definidas o rodízio não terá o que sugerir — confirma a intenção
      const totalSlots = basePayload.pastoralSettings.reduce(
        (acc, item) => acc + Number(item.requiredPeople || 0),
        0,
      );
      if (totalSlots === 0) {
        const proceed = await confirm.action(
          'Criar escalas sem vagas?',
          'Nenhuma vaga por pastoral foi definida. O gerador de rodízio não terá o que sugerir nessas escalas. Deseja criar mesmo assim?',
          'Criar mesmo assim',
        );
        if (!proceed) return;
      }
      const time = createForm.date.slice(11) || '00:00';
      let created = 0;
      const failures: string[] = [];
      for (const [index, day] of pendingDays.entries()) {
        const label = `${day.slice(8, 10)}/${day.slice(5, 7)}`;
        setCreateProgress({ done: index + 1, total: pendingDays.length });
        try {
          await axios.post(
            `${API_URL}/schedules`,
            {
              ...basePayload,
              title: `${createForm.title} — ${label}`,
              date: new Date(`${day}T${time}`).toISOString(),
            },
            { headers },
          );
          created++;
        } catch (error: any) {
          failures.push(`${label}: ${getErrorMessage(error, 'erro')}`);
        }
      }
      setCreateProgress(null);
      if (created > 0) notify.success(`${created} escala(s) criada(s) para "${selectedEvent.title}".`);
      if (failures.length > 0) notify.error(`Não foram criadas: ${failures.join(' | ')}`);
      if (created > 0) {
        setShowCreateModal(false);
        resetCreateForm();
        await fetchData();
      }
      return;
    }

    try {
      await axios.post(
        `${API_URL}/schedules`,
        {
          ...basePayload,
          title: createForm.title,
          date: new Date(createForm.date).toISOString(),
        },
        { headers },
      );
      notify.success('Escala criada.');

      setShowCreateModal(false);
      resetCreateForm();
      await fetchData();
    } catch (error: any) {
      console.error('Erro ao salvar escala', error);
      notify.error(getErrorMessage(error, 'Não foi possível criar a escala'));
    }
  };

  /**
   * Coordenador de pastoral só exclui ou muda a situação de escala cujas pastorais
   * coordena TODAS (a API recusa com 403). A API mostra a ele só as pastorais dele:
   * escala sem nenhuma visível é das outras pastorais ou não tem pastoral.
   */
  const canManageWholeSchedule = (schedule: Schedule) => {
    if (typeof schedule.canManageWhole === 'boolean') return schedule.canManageWhole;
    if (!isPastoralCoordinator) return true;
    const linked = schedule.event?.eventPastorals ?? [];
    return (
      linked.length > 0 &&
      (!coordinatedPastoralIds || linked.every((pastoral) => coordinatedPastoralIds.has(pastoral.communityPastoralId)))
    );
  };

  /** A API avisa quem sai da escala, a não ser que tenha recusado ou que a escala esteja cancelada ou já tenha passado. */
  const removalWillNotify = (assignment: Assignment) =>
    assignment.status !== 'DECLINED' &&
    !!activeSchedule &&
    activeSchedule.status !== 'CANCELLED' &&
    scheduleUpcomingUntilMs(activeSchedule) >= Date.now();

  const handleDeleteSchedule = async (schedule: Schedule) => {
    // A API avisa a equipe (como no cancelamento) quando a escala ainda não passou
    const team = schedule.assignments.filter((assignment) => assignment.status !== 'DECLINED').length;
    const willNotify =
      team > 0 && schedule.status !== 'CANCELLED' && scheduleUpcomingUntilMs(schedule) >= Date.now();
    const ok = await confirmAction({
      title: 'Excluir esta escala?',
      text: willNotify
        ? `"${schedule.title}" sai da lista e ${
            team === 1 ? 'a pessoa escalada será avisada' : `as ${team} pessoas escaladas serão avisadas`
          } de que ela foi cancelada. Esta ação não pode ser desfeita.`
        : `"${schedule.title}" sai da lista. Esta ação não pode ser desfeita.`,
      confirmLabel: 'Excluir escala',
      danger: true,
    });
    if (!ok) return;

    try {
      await axios.delete(`${API_URL}/schedules/${schedule.id}`, { headers });
      notify.success('Escala excluída.');
      setShowDetailModal(false);
      await fetchData();
    } catch (error: any) {
      console.error('Erro ao remover escala', error);
      notify.error(getErrorMessage(error, 'Não foi possível excluir a escala'));
    }
  };

  const handleUpdateStatus = async (scheduleId: string, status: ScheduleStatus) => {
    // Cancelar avisa toda a equipe por notificação: só com confirmação explícita
    if (status === 'CANCELLED') {
      const team =
        activeSchedule?.id === scheduleId
          ? activeSchedule.assignments.filter((assignment) => assignment.status !== 'DECLINED').length
          : 0;
      const ok = await confirmAction({
        title: 'Cancelar esta escala?',
        text:
          team > 0
            ? `${team === 1 ? 'A pessoa escalada será avisada' : `As ${team} pessoas escaladas serão avisadas`} de que a escala foi cancelada.`
            : 'A escala fica marcada como cancelada.',
        confirmLabel: 'Cancelar escala',
        cancelLabel: 'Voltar',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await axios.patch(`${API_URL}/schedules/${scheduleId}/status`, { status }, { headers });
      notify.success('Situação atualizada.');
      await fetchData();
      await fetchScheduleById(scheduleId);
    } catch (error: any) {
      console.error('Erro ao atualizar status', error);
      notify.error(getErrorMessage(error, 'Não foi possível mudar a situação da escala'));
    }
  };

  const handleNotifyTeam = async (scheduleId: string) => {
    // Coordenador de pastoral: a API avisa só os escalados das pastorais dele
    const message = await confirm.withTextarea(
      isPastoralCoordinator ? 'Avisar minha equipe' : 'Avisar equipe',
      isPastoralCoordinator
        ? 'Mensagem para os membros das suas pastorais escalados nesta escala'
        : 'Mensagem para todos os membros escalados nesta escala',
      'Ex.: Missa adiantada 15 minutos hoje',
      'Enviar aviso'
    );

    if (!message) {
      return;
    }

    try {
      const response = await axios.post(
        `${API_URL}/schedules/${scheduleId}/notify-team`,
        { message },
        { headers }
      );
      const notified = response.data?.notified ?? 0;
      notify.success(
        notified > 0
          ? `${notified} pessoa(s) da equipe foram notificadas.`
          : 'Nenhum membro escalado possui notificações habilitadas.'
      );
    } catch (error: any) {
      console.error('Erro ao avisar equipe', error);
      notify.error(getErrorMessage(error, 'Não foi possível avisar a equipe'));
    }
  };

  /** Cônjuge do candidato quando ele também está na lista de candidatos. */
  const spouseCandidateOf = (member: CandidateMember) =>
    member.spouseId ? (candidates?.members.find((m) => m.id === member.spouseId) ?? null) : null;

  /** Cônjuge do candidato quando participa da MESMA pastoral da vaga selecionada. */
  const spouseInCurrentPastoral = (member: CandidateMember) => {
    const spouse = spouseCandidateOf(member);
    if (!spouse || !assignmentForm.communityPastoralId) return null;
    return spouse.pastorals?.some((p) => p.communityPastoralId === assignmentForm.communityPastoralId)
      ? spouse
      : null;
  };

  // ===== Popup de escalação (abre ao clicar "Selecionar") =====
  const [assignTarget, setAssignTarget] = useState<CandidateMember | null>(null);
  const [assignTargetRole, setAssignTargetRole] = useState('');
  const [assignWithSpouse, setAssignWithSpouse] = useState(false);

  /** Vagas restantes da pastoral selecionada (null = sem limite definido). */
  const currentPastoralRemaining = () => {
    const pastoral = candidates?.pastorals.find(
      (p) => p.communityPastoralId === assignmentForm.communityPastoralId,
    );
    if (!pastoral || pastoral.requiredPeople <= 0) return null;
    return Math.max(0, pastoral.requiredPeople - pastoral.assignedCount);
  };

  const openAssignTarget = (member: CandidateMember) => {
    // Na substituição a função de quem sai é mantida pela API
    const defaultRole =
      replaceTarget?.role ||
      candidates?.pastorals.find((p) => p.communityPastoralId === assignmentForm.communityPastoralId)?.role ||
      '';
    setAssignTargetRole(defaultRole);
    const spouse = spouseInCurrentPastoral(member);
    const spouseAssigned = spouse
      ? activeSchedule?.assignments.some((a) => a.member.id === spouse.id)
      : false;
    const remaining = currentPastoralRemaining();
    const ruleOn = candidates?.pastorals.find(
      (p) => p.communityPastoralId === assignmentForm.communityPastoralId,
    )?.scheduleCouplesTogether;
    // Pré-marca "escalar junto" quando a regra está ativa e há vaga para os dois
    setAssignWithSpouse(
      Boolean(!replaceTarget && ruleOn && spouse && !spouseAssigned && (remaining === null || remaining >= 2)),
    );
    setAssignTarget(member);
  };

  // ===== ⚠ Conflito global (já escalado em outra escala/comunidade) =====
  const isGlobalConflict = (error: any) =>
    error?.response?.status === 409 && error?.response?.data?.code === 'GLOBAL_CONFLICT';

  const confirmGlobalConflict = async (error: any) => {
    const conflicts = error?.response?.data?.conflicts ?? [];
    const lines = conflicts
      .slice(0, 6)
      .map(
        (conflict: any) =>
          `${conflict.memberName}: "${conflict.scheduleTitle}"${
            conflict.communityName ? ` (${conflict.communityName})` : ''
          } — ${conflict.type === 'OVERLAP' ? 'horário sobreposto' : 'mesmo dia'}`,
      )
      .join(' • ');
    return confirm.action(
      '⚠ Já escalado em outra escala',
      `${lines || error?.response?.data?.message || 'Conflito de agenda detectado.'}. Escalar mesmo assim?`,
      'Escalar mesmo assim',
    );
  };

  /** POST de atribuição; em conflito global, confirma e reenvia com override. */
  const postAssignment = async (payload: Record<string, unknown>) => {
    try {
      await axios.post(`${API_URL}/schedules/assignments`, payload, { headers });
    } catch (error: any) {
      if (isGlobalConflict(error) && (await confirmGlobalConflict(error))) {
        await axios.post(
          `${API_URL}/schedules/assignments`,
          { ...payload, overrideConflict: true },
          { headers },
        );
        return;
      }
      throw error;
    }
  };

  /** Substituição atômica (a vaga de quem sai não conta); em conflito global, confirma e reenvia. */
  const replaceAssignment = async (assignmentId: string, memberId: string) => {
    const url = `${API_URL}/schedules/assignments/${assignmentId}/replace`;
    try {
      await axios.patch(url, { memberId }, { headers });
    } catch (error: any) {
      if (isGlobalConflict(error) && (await confirmGlobalConflict(error))) {
        await axios.patch(url, { memberId, overrideConflict: true }, { headers });
        return;
      }
      throw error;
    }
  };

  /** POST de grupo com a mesma confirmação de conflito. */
  const postGroupAssignment = async (payload: Record<string, unknown>) => {
    try {
      return await axios.post(`${API_URL}/schedules/assignments/group`, payload, { headers });
    } catch (error: any) {
      if (isGlobalConflict(error) && (await confirmGlobalConflict(error))) {
        return await axios.post(
          `${API_URL}/schedules/assignments/group`,
          { ...payload, overrideConflict: true },
          { headers },
        );
      }
      throw error;
    }
  };

  /** Convoca todos os membros ativos da pastoral com a mesma função (uma chamada). */
  const confirmBulkAssign = async () => {
    if (!bulkTarget || !activeSchedule) return;
    const role = bulkRole.trim();
    if (!role) {
      notify.warning('Informe a função com que todos serão convocados');
      return;
    }
    setBulkSubmitting(true);
    try {
      const { data } = await axios.post(
        `${API_URL}/schedules/${activeSchedule.id}/assignments/bulk`,
        { role, communityPastoralId: bulkTarget.communityPastoralId },
        { headers },
      );
      let created: number = data?.created?.length ?? 0;
      let skipped: { memberId: string; fullName: string; reason: string; conflict?: boolean }[] = data?.skipped ?? [];

      // Quem tem conflito de horário em outra escala só entra com confirmação explícita
      const conflicted = skipped.filter((item) => item.conflict);
      if (conflicted.length > 0) {
        const names = conflicted.slice(0, 4).map((item) => item.fullName).join(', ');
        const proceed = await confirm.action(
          'Conflito de horário',
          `${conflicted.length} membro(s) já estão em outra escala no mesmo horário: ${names}${conflicted.length > 4 ? '…' : ''}. Escalar mesmo assim?`,
          'Escalar mesmo assim',
          'Deixar de fora',
        );
        if (proceed) {
          const retry = await axios.post(
            `${API_URL}/schedules/${activeSchedule.id}/assignments/bulk`,
            {
              role,
              communityPastoralId: bulkTarget.communityPastoralId,
              memberIds: conflicted.map((item) => item.memberId),
              overrideConflict: true,
            },
            { headers },
          );
          created += retry.data?.created?.length ?? 0;
          skipped = [...skipped.filter((item) => !item.conflict), ...(retry.data?.skipped ?? [])];
        }
      }

      if (created > 0) {
        notify.success(`👥 ${created} membro(s) de ${bulkTarget.name} convocado(s).`);
      }
      if (skipped.length > 0) {
        const preview = skipped
          .slice(0, 3)
          .map((item) => `${item.fullName} (${item.reason})`)
          .join('; ');
        notify.warning(
          `${skipped.length} ficaram de fora: ${preview}${skipped.length > 3 ? '…' : ''}`,
        );
      }
      if (created === 0 && skipped.length === 0) {
        notify.info('Esta pastoral não tem membros ativos para convocar.');
      }
      setBulkTarget(null);
      // fetchScheduleById já sincroniza a lista; o calendário/resumo vem do overview
      await fetchScheduleById(activeSchedule.id);
      await fetchOverview();
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível convocar a pastoral'));
    } finally {
      setBulkSubmitting(false);
    }
  };

  const confirmAssignTarget = async () => {
    if (!assignTarget || !activeSchedule) return;
    const role = assignTargetRole.trim();
    if (!role) {
      notify.warning('Informe a função para esta vaga');
      return;
    }
    const spouse = spouseInCurrentPastoral(assignTarget);
    const assigned = await createAssignment(assignTarget.id, role, true, { skipSpouseOffer: true });
    if (assigned && assignWithSpouse && spouse) {
      try {
        await postAssignment({
          scheduleId: activeSchedule.id,
          memberId: spouse.id,
          role,
          communityPastoralId: assignmentForm.communityPastoralId || undefined,
        });
        notify.success(`💍 Casal escalado junto: ${assignTarget.fullName} e ${spouse.fullName}.`);
        await fetchScheduleById(activeSchedule.id);
        await loadScheduleCandidates(activeSchedule.id, assignmentForm.communityPastoralId, {
          preservePastoralId: assignmentForm.communityPastoralId,
        });
      } catch (error: any) {
        notify.error(getErrorMessage(error, 'Não foi possível escalar o cônjuge'));
      }
    }
    setAssignTarget(null);
  };

  // ===== 🎵 Grupos/equipes (pastorais com scheduleByGroup) =====
  const [groupPickerPastoralId, setGroupPickerPastoralId] = useState<string | null>(null);
  const [assigningGroupId, setAssigningGroupId] = useState<string | null>(null);

  const openGroupPicker = async (pastoralId: string) => {
    if (!activeSchedule) return;
    setGroupPickerPastoralId(pastoralId);
    if (!candidates || candidates.scheduleId !== activeSchedule.id) {
      await loadScheduleCandidates(activeSchedule.id, pastoralId, { preservePastoralId: pastoralId });
    }
  };

  const handleAssignGroup = async (group: CandidateGroupSummary) => {
    if (!activeSchedule) return;
    setAssigningGroupId(group.id);
    try {
      const response = await postGroupAssignment({
        scheduleId: activeSchedule.id,
        pastoralGroupId: group.id,
      });
      const created = response.data?.created ?? 0;
      notify.success(`🎵 Grupo "${group.name}" escalado (${created} integrante(s)).`);
      setGroupPickerPastoralId(null);
      await fetchScheduleById(activeSchedule.id, true);
      fetchData();
      await loadScheduleCandidates(activeSchedule.id, group.communityPastoralId, {
        preservePastoralId: group.communityPastoralId,
      });
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível escalar o grupo'));
    } finally {
      setAssigningGroupId(null);
    }
  };

  const handleRemoveGroup = async (groupId: string, groupName: string) => {
    if (!activeSchedule) return;
    const ok = await confirm.action(
      'Remover grupo da escala',
      `Remover o grupo "${groupName}" e todos os seus integrantes desta escala?`,
      'Remover grupo',
    );
    if (!ok) return;
    try {
      await axios.delete(`${API_URL}/schedules/assignments/group`, {
        headers,
        params: { scheduleId: activeSchedule.id, pastoralGroupId: groupId },
      });
      notify.success(`Grupo "${groupName}" removido da escala.`);
      await fetchScheduleById(activeSchedule.id, true);
      fetchData();
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível remover o grupo'));
    }
  };

  /** Troca o grupo escalado: remove o atual e escala o novo em sequência. */
  const handleSwapGroup = async (
    newGroup: CandidateGroupSummary,
    currentGroup: { id: string; name: string; count: number },
  ) => {
    if (!activeSchedule) return;
    const ok = await confirm.action(
      'Trocar grupo',
      `Remover "${currentGroup.name}" (${currentGroup.count} integrante(s)) e escalar "${newGroup.name}" (${newGroup.membersCount} integrante(s)) nesta escala?`,
      '🔁 Trocar',
    );
    if (!ok) return;
    setAssigningGroupId(newGroup.id);
    try {
      // Troca atômica no backend: se houver conflito e o usuário cancelar,
      // o grupo atual permanece escalado (nada foi removido).
      const response = await postGroupAssignment({
        scheduleId: activeSchedule.id,
        pastoralGroupId: newGroup.id,
        replaceGroupId: currentGroup.id,
      });
      const created = response.data?.created ?? 0;
      notify.success(`🔁 Troca feita: "${newGroup.name}" escalado (${created} integrante(s)).`);
      setGroupPickerPastoralId(null);
      await fetchScheduleById(activeSchedule.id, true);
      fetchData();
      await loadScheduleCandidates(activeSchedule.id, newGroup.communityPastoralId, {
        preservePastoralId: newGroup.communityPastoralId,
      });
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível trocar o grupo'));
      // O grupo atual pode já ter sido removido — recarrega o estado real
      await fetchScheduleById(activeSchedule.id, true);
    } finally {
      setAssigningGroupId(null);
    }
  };

  /** Grupos escalados numa pastoral (nome + nº de integrantes), a partir das atribuições. */
  const assignedGroupsFor = (pastoralId: string) => {
    if (!activeSchedule) return [] as Array<{ id: string; name: string; count: number }>;
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const assignment of activeSchedule.assignments) {
      if (assignment.communityPastoral?.id !== pastoralId || !assignment.pastoralGroup) continue;
      const current = map.get(assignment.pastoralGroup.id);
      if (current) {
        current.count += 1;
      } else {
        map.set(assignment.pastoralGroup.id, {
          id: assignment.pastoralGroup.id,
          name: assignment.pastoralGroup.name,
          count: 1,
        });
      }
    }
    return Array.from(map.values());
  };

  /** Escala o cônjuge do membro em 1 clique (mesma pastoral e mesma função). */
  const quickAssignSpouse = async (assignment: Assignment) => {
    if (!activeSchedule || !assignment.member.spouseId) return;
    try {
      await postAssignment({
        scheduleId: activeSchedule.id,
        memberId: assignment.member.spouseId,
        role: assignment.role,
        communityPastoralId: assignment.communityPastoral?.id || undefined,
      });
      notify.success(
        `💍 Cônjuge ${assignment.member.spouse?.fullName || ''} escalado(a) junto de ${assignment.member.fullName}.`,
      );
      await fetchScheduleById(activeSchedule.id, true);
      fetchData();
      if (showAssignModal) {
        await loadScheduleCandidates(activeSchedule.id, assignmentForm.communityPastoralId, {
          preservePastoralId: assignmentForm.communityPastoralId,
        });
      }
    } catch (error: any) {
      notify.error(getErrorMessage(error, 'Não foi possível escalar o cônjuge'));
    }
  };

  const createAssignment = async (
    memberIdOverride?: string,
    roleOverride?: string,
    keepOpen = false,
    opts: { skipSpouseOffer?: boolean } = {},
  ) => {
    if (!activeSchedule) {
      notify.warning('Selecione uma escala');
      return false;
    }

    const memberId = memberIdOverride || assignmentForm.memberId;
    const role = roleOverride !== undefined ? roleOverride : assignmentForm.role;

    if (!memberId || !role.trim()) {
      notify.warning('Defina a função e selecione o membro');
      return false;
    }

    const eventPastoralsCount = activeSchedule.event.eventPastorals?.length ?? 0;
    if (eventPastoralsCount > 1 && !assignmentForm.communityPastoralId) {
      notify.warning('Selecione a pastoral da vaga');
      return false;
    }

    const candidate = candidates?.members.find((item) => item.id === memberId);
    const matchesSelectedPastoral =
      !assignmentForm.communityPastoralId ||
      !candidates?.hasPastorals ||
      candidate?.pastorals.some(
        (pastoral) => pastoral.communityPastoralId === assignmentForm.communityPastoralId,
      );

    if (!matchesSelectedPastoral) {
      notify.warning('O membro selecionado não pertence à pastoral desta vaga');
      return false;
    }

    if (candidate?.currentScheduleAssigned) {
      notify.warning('Este membro já está atribuído nesta mesma escala');
      return false;
    }

    const warnings: string[] = [];
    if (candidate?.conflicts.overlappingAssignments.length) {
      warnings.push('há conflito de horário com outra escala');
    }
    if (candidate?.conflicts.sameDayAssignments.length) {
      warnings.push('o membro já serve em outra escala no mesmo dia');
    }
    if (candidate?.history.noShowCount) {
      warnings.push(`houve ${candidate.history.noShowCount} falta(s) recente(s)`);
    }

    if (warnings.length > 0) {
      const shouldContinue = await confirm.action(
        'Escalar com alerta?',
        `${candidate?.fullName || 'Este membro'} possui alertas: ${warnings.join('; ')}. Deseja continuar?`,
        'Escalar mesmo assim',
      );
      if (!shouldContinue) {
        return false;
      }
    }

    setAssignSubmitting(true);
    try {
      if (replaceTarget) {
        // Troca numa operação só: funciona com a pastoral lotada e mantém a função de quem sai
        await replaceAssignment(replaceTarget.id, memberId);
        notify.success(`${replaceTarget.member.fullName} foi substituído(a).`);
        setReplaceTarget(null);
      } else {
        await postAssignment({
          scheduleId: activeSchedule.id,
          memberId,
          role: role.trim(),
          communityPastoralId: assignmentForm.communityPastoralId || undefined,
        });
        notify.success('Membro escalado.');
      }

      // 💍 Casais juntos: oferece escalar o cônjuge quando a regra da pastoral está ativa
      if (!replaceTarget && candidates && !opts.skipSpouseOffer) {
        const justAssigned = candidates.members.find((m) => m.id === memberId);
        const pastoralRule = candidates.pastorals.find(
          (p) => p.communityPastoralId === assignmentForm.communityPastoralId,
        )?.scheduleCouplesTogether;
        const spouse = justAssigned?.spouseId
          ? candidates.members.find((m) => m.id === justAssigned.spouseId)
          : null;
        const spouseInPastoral = spouse?.pastorals?.some(
          (p) => p.communityPastoralId === assignmentForm.communityPastoralId,
        );
        const spouseAlreadyAssigned = spouse
          ? activeSchedule.assignments.some((a) => a.member.id === spouse.id)
          : false;
        if (pastoralRule && spouse && spouseInPastoral && !spouseAlreadyAssigned) {
          const wantsSpouse = await confirm.action(
            '💍 Escalar o casal junto?',
            `${justAssigned!.fullName} é casado(a) com ${spouse.fullName}, que também é candidato(a) desta pastoral. Escalar o cônjuge na mesma função?`,
            'Escalar cônjuge',
          );
          if (wantsSpouse) {
            try {
              await postAssignment({
                scheduleId: activeSchedule.id,
                memberId: spouse.id,
                role: role.trim(),
                communityPastoralId: assignmentForm.communityPastoralId || undefined,
              });
              notify.success(`Cônjuge ${spouse.fullName} escalado(a) junto.`);
            } catch (error: any) {
              notify.error(getErrorMessage(error, 'Não foi possível escalar o cônjuge'));
            }
          } else {
            notify.warning(`💍 ${justAssigned!.fullName} ficou escalado(a) sem o cônjuge (${spouse.fullName}).`);
          }
        }
        // Cônjuge fora da pastoral: sem alerta — o vínculo só importa quando
        // os dois participam da mesma pastoral.
      }

      // Substituição feita: volta para a gestão (o modal não continua em "Substituir membro")
      if (keepOpen && !replaceTarget) {
        setExpandedCandidateId('');
        await refreshScheduleAndOverview(activeSchedule.id);
        await loadScheduleCandidates(activeSchedule.id, assignmentForm.communityPastoralId, {
          preservePastoralId: assignmentForm.communityPastoralId,
        });
      } else {
        closeAssignModal();
        await refreshScheduleAndOverview(activeSchedule.id);
      }
      return true;
    } catch (error: any) {
      console.error('Erro ao adicionar atribuição', error);
      notify.error(getErrorMessage(error, 'Não foi possível escalar o membro'));
      return false;
    } finally {
      setAssignSubmitting(false);
    }
  };

  const handleExpandMember = (memberId: string) => {
    setExpandedCandidateId(expandedCandidateId === memberId ? '' : memberId);
  };

  const handleRemoveAssignment = async (assignment: Assignment) => {
    const name = assignment.member.fullName;
    const ok = await confirmAction({
      title: 'Remover da escala',
      text: `Remover ${name} desta escala? O cadastro da pessoa não muda e ela pode ser escalada de novo.${
        removalWillNotify(assignment) ? ' A pessoa será avisada.' : ''
      }`,
      confirmLabel: 'Remover da escala',
    });
    if (!ok) return;

    try {
      await axios.delete(`${API_URL}/schedules/assignments/${assignment.id}`, { headers });
      notify.success(`${name} saiu da escala.`);
      if (!activeSchedule) {
        await fetchData();
      } else {
        await refreshScheduleAndOverview(activeSchedule.id);
        if (showAssignModal) {
          await loadScheduleCandidates(activeSchedule.id, assignmentForm.communityPastoralId, {
            preservePastoralId: assignmentForm.communityPastoralId,
            preserveRole: assignmentForm.role,
            preserveMemberId: assignmentForm.memberId,
          });
        }
      }
    } catch (error: any) {
      console.error('Erro ao remover atribuição', error);
      notify.error(getErrorMessage(error, 'Não foi possível tirar a pessoa da escala'));
    }
  };

  const refreshAfterAssignmentAction = async () => {
    if (activeSchedule) {
      await refreshScheduleAndOverview(activeSchedule.id);
    } else {
      await fetchData();
    }
  };

  const handleCheckIn = (assignment: Assignment) =>
    assignmentActionLock.run(async () => {
      const undo = assignment.checkedIn;
      // Quem não respondeu pelo app: a coordenação confirma por ele antes da presença
      const confirmFirst = !undo && assignment.status === 'PENDING';
      try {
        if (confirmFirst) {
          await axios.patch(`${API_URL}/schedules/assignments/${assignment.id}/confirm`, {}, { headers });
        }
        const endpoint = undo
          ? `${API_URL}/schedules/assignments/${assignment.id}/undo-checkin`
          : `${API_URL}/schedules/assignments/${assignment.id}/checkin`;

        await axios.patch(endpoint, {}, { headers });
        await refreshAfterAssignmentAction();
        notify.success(
          undo
            ? `Presença de ${assignment.member.fullName} removida.`
            : confirmFirst
              ? `${assignment.member.fullName} confirmado(a) e com presença registrada.`
              : `Presença de ${assignment.member.fullName} registrada.`,
        );
      } catch (error: any) {
        console.error('Erro ao atualizar presença', error);
        notify.error(getErrorMessage(error, 'Não foi possível registrar a presença'));
        // A confirmação pode ter passado mesmo com a presença recusada
        if (confirmFirst) await refreshAfterAssignmentAction();
      }
    });

  /** Resposta assistida: a coordenação confirma ou recusa pelo membro (fica registrado quem respondeu). */
  const handleRespondFor = (assignment: Assignment, action: 'confirm' | 'decline') =>
    assignmentActionLock.run(async () => {
      if (action === 'decline') {
        const ok = await confirmAction({
          title: `Marcar ${assignment.member.fullName} como recusado(a)?`,
          text: 'Use quando a pessoa avisou que não pode servir. A vaga fica livre para outra pessoa.',
          confirmLabel: 'Marcar recusa',
          cancelLabel: 'Voltar',
          danger: true,
        });
        if (!ok) return;
      }
      try {
        await axios.patch(`${API_URL}/schedules/assignments/${assignment.id}/${action}`, {}, { headers });
        await refreshAfterAssignmentAction();
        notify.success(
          action === 'confirm'
            ? `${assignment.member.fullName} confirmado(a) na escala.`
            : `${assignment.member.fullName} marcado(a) como recusado(a).`,
        );
      } catch (error: any) {
        notify.error(getErrorMessage(error, 'Não foi possível registrar a resposta'));
      }
    });

  // ===== Modais: papel de diálogo, Esc, foco preso e fundo que não apaga o formulário =====
  const closeCreateModal = () => {
    setShowCreateModal(false);
    resetCreateForm();
  };
  const closeStandaloneModal = () => {
    setShowStandaloneModal(false);
    resetStandaloneForm();
  };
  const createDialog = useDialog({
    open: showCreateModal,
    onClose: closeCreateModal,
    isDirty: Boolean(createForm.eventId || createForm.title.trim() || createForm.description.trim() || createForm.date),
  });
  const detailDialog = useDialog({
    open: showDetailModal && !!activeSchedule,
    onClose: () => setShowDetailModal(false),
  });
  const assignDialog = useDialog({ open: showAssignModal && !!activeSchedule, onClose: closeAssignModal });
  const standaloneDialog = useDialog({
    open: showStandaloneModal,
    onClose: closeStandaloneModal,
    isDirty: Object.values(standaloneForm).some((value) => value.trim() !== ''),
  });
  const groupPickerDialog = useDialog({
    open: !!groupPickerPastoralId && !!activeSchedule,
    onClose: () => setGroupPickerPastoralId(null),
  });
  const assignTargetDialog = useDialog({
    open: !!assignTarget && !!activeSchedule,
    onClose: () => setAssignTarget(null),
  });
  const bulkDialog = useDialog({
    open: !!bulkTarget && !!activeSchedule,
    onClose: () => {
      if (!bulkSubmitting) setBulkTarget(null);
    },
    closeOnOverlay: !bulkSubmitting,
  });
  const slotsDialog = useDialog({ open: !!slotsEdit, onClose: () => setSlotsEdit(null) });
  const rotationDialog = useDialog({ open: showRotationModal, onClose: () => setShowRotationModal(false) });
  // Escala fechada, cancelada ou já começada: as ações de equipe ficam desabilitadas com o motivo
  const activeTeamLock = activeSchedule ? teamLockedReason(activeSchedule) : null;

  if (loading && !hasLoaded) {
    return <LoadingState label="Carregando escalas…" />;
  }

  // Falha ao carregar não vira "nenhuma escala": explica e oferece tentar de novo
  if (loadError && !loading && schedules.length === 0 && events.length === 0) {
    return (
      <div className="schedules-page">
        <ErrorState message={loadError} onRetry={() => void fetchData()} />
      </div>
    );
  }

  return (
    <div className="schedules-page">
      <header className="schedules-hero">
        <div className="schedules-hero-copy">
          <span className="schedules-eyebrow">Coordenação de escalas</span>
          <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="escala" />Escalas</h1>
          <p>
            Organize os eventos da comunidade, acompanhe vagas abertas e centralize confirmações e
            presenças em um único painel.
          </p>
          <div className="schedules-hero-note">
            {nextSchedule
              ? `Próxima escala: ${nextSchedule.title} em ${toScheduleDate(nextSchedule.date, nextSchedule.startTime, nextSchedule.isStandalone)}`
              : schedules.length > 0
                ? 'Nenhuma escala futura.'
                : `Nenhuma escala de ${pastWindowLabel} em diante.`}
          </div>
          {loading && <LoadingState compact label="Atualizando…" />}
        </div>
        <div className="schedules-hero-actions">
          {managerRole && (
            <button className="btn-primary schedules-primary-action" onClick={() => openCreate()}>
              Nova escala
            </button>
          )}
          {managerRole && (
            <>
              <button className="overview-action-button is-secondary" onClick={() => setShowStandaloneModal(true)}>
                Escala avulsa
              </button>
              <button className="overview-action-button is-secondary" onClick={openRotation}>
                Gerar rodízio
              </button>
            </>
          )}
        </div>
        <div className="schedules-hero-stats">
          <div className="schedule-summary-card is-blue">
            <span>Escalas abertas</span>
            <strong>{openSchedulesCount}</strong>
          </div>
          <div className="schedule-summary-card is-amber">
            <span>Eventos sem escala</span>
            <strong>{eventsWithoutSchedule.length}</strong>
          </div>
          {managerRole && (
            <div className="schedule-summary-card is-red">
              <span>Agenda fixa sem escala</span>
              <strong>{visibleFixedPending.length}</strong>
            </div>
          )}
          <div className="schedule-summary-card is-green">
            <span>Membros confirmados</span>
            <strong>{confirmedAssignmentsCount}</strong>
            <small>de hoje em diante</small>
          </div>
          <div className="schedule-summary-card is-slate">
            <span>Escalas concluídas</span>
            <strong>{completedSchedulesCount}</strong>
            <small>desde {pastWindowLabel}</small>
          </div>
        </div>
      </header>

      {managerRole && (
        <section className="coordinator-overview schedule-surface">
          <div className="coordinator-overview-header">
            <div>
              <span className="section-kicker">Visão consolidada</span>
              <h2>Resumo do coordenador</h2>
              <p className="section-description">
                Veja o volume de escalas do período, presenças registradas e os compromissos mais recentes.
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <div className="overview-view-toggle" role="group" aria-label="Modo de visualização">
                <button
                  type="button"
                  className={overviewView === 'cards' ? 'active' : ''}
                  aria-pressed={overviewView === 'cards'}
                  onClick={() => changeOverviewView('cards')}
                >
                  Cartões
                </button>
                <button
                  type="button"
                  className={overviewView === 'list' ? 'active' : ''}
                  aria-pressed={overviewView === 'list'}
                  onClick={() => changeOverviewView('list')}
                >
                  Lista
                </button>
                <button
                  type="button"
                  className={overviewView === 'calendar' ? 'active' : ''}
                  aria-pressed={overviewView === 'calendar'}
                  onClick={() => changeOverviewView('calendar')}
                >
                  Calendário
                </button>
              </div>
              <button className="overview-action-button is-secondary" onClick={fetchOverview}>
                {overviewLoading ? 'Carregando…' : 'Atualizar'}
              </button>
            </div>
          </div>

          <div className="coordinator-controls">
            {overviewView === 'calendar' ? (
              <p className="coordinator-period-note">
                Período: o mês exibido no calendário. Use ‹ › para trocar de mês.
              </p>
            ) : (
              <div className="coordinator-period">
                <div className="coordinator-date-field">
                  <label htmlFor="resumo-de">De</label>
                  <DateInput id="resumo-de" value={overviewFrom} onChange={(value) => setOverviewFrom(value)} />
                </div>
                <span className="coordinator-period-sep" aria-hidden="true">
                  →
                </span>
                <div className="coordinator-date-field">
                  <label htmlFor="resumo-ate">Até</label>
                  <DateInput id="resumo-ate" value={overviewTo} onChange={(value) => setOverviewTo(value)} />
                </div>
                <button className="overview-action-button is-primary" onClick={fetchOverview}>
                  Aplicar
                </button>
              </div>
            )}
            <div className="coordinator-actions">
              <button className="overview-action-button is-secondary" onClick={() => window.print()}>
                🖨️ Imprimir
              </button>
              <button className="overview-action-button is-secondary" onClick={handleExportPdf} disabled={exportingPdf}>
                {exportingPdf ? 'Gerando PDF…' : '⬇️ Baixar PDF'}
              </button>
            </div>
          </div>

          <div className="coordinator-summary-grid">
            <div className="coordinator-kpi-card">
              <strong>{overviewTotal}</strong>
              <span>Escalas</span>
            </div>
            <div className="coordinator-kpi-card">
              <strong>{overviewAssignments}</strong>
              <span>Escalados</span>
            </div>
            <div className="coordinator-kpi-card">
              <strong>{overviewChecked}</strong>
              <span>Presentes</span>
            </div>
            <div className="coordinator-kpi-card">
              <strong>{overviewAttendance}%</strong>
              <span>Presença</span>
            </div>
          </div>

          {overview.length === 0 && overviewView !== 'calendar' ? (
            <p className="coordinator-empty">Nenhuma escala encontrada no período selecionado.</p>
          ) : overviewView === 'calendar' ? (
            <div className="coordinator-calendar">
              {overview.length === 0 && (
                <p className="coordinator-empty">
                  Nenhuma escala no período — os avisos ⚠ em âmbar mostram a agenda fixa ainda sem
                  escala. Clique em um deles para gerar.
                </p>
              )}
              <div className="cal-toolbar">
                <div className="cal-nav">
                  <button
                    type="button"
                    onClick={() => setCalMonth(new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1))}
                    aria-label="Mês anterior"
                  >
                    ‹
                  </button>
                  <strong className="cal-month-label">
                    {calMonth.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}
                  </strong>
                  <button
                    type="button"
                    onClick={() => setCalMonth(new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1))}
                    aria-label="Próximo mês"
                  >
                    ›
                  </button>
                </div>
                <div className="cal-toolbar-right">
                  {visibleFixedPendingMonth.length > 0 && (
                    <button
                      type="button"
                      className="cal-generate-all"
                      disabled={generatingAllFixed}
                      onClick={() => {
                        const range = calFixedRange();
                        if (range) {
                          void handleGenerateAllFixed(
                            visibleFixedPendingMonth,
                            range,
                            'mês exibido',
                          );
                        }
                      }}
                      title="Cria de uma vez todas as escalas pendentes da agenda fixa deste mês"
                    >
                      {generatingAllFixed
                        ? 'Gerando…'
                        : `⚡ Gerar todas (${visibleFixedPendingMonth.length})`}
                    </button>
                  )}
                  <button
                    type="button"
                    className={`cal-members-toggle${calShowMembers ? ' active' : ''}`}
                    aria-pressed={calShowMembers}
                    onClick={toggleCalMembers}
                    title="Exibir os membros escalados dentro dos dias"
                  >
                    Membros
                  </button>
                  <button
                    type="button"
                    className="cal-today-btn"
                    onClick={() => {
                      const now = new Date();
                      setCalMonth(new Date(now.getFullYear(), now.getMonth(), 1));
                    }}
                  >
                    Hoje
                  </button>
                </div>
              </div>

              <div className="cal-grid-scroll">
                <div className="cal-grid cal-grid-head">
                  {['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB'].map((weekday) => (
                    <span key={weekday} className="cal-weekday">
                      {weekday}
                    </span>
                  ))}
                </div>
                <div className="cal-grid">
                  {calCells.map((cell) => {
                    const daySchedules = overviewByDay.get(cell.key) ?? [];
                    const isToday = cell.key === toDayKey(new Date(), false);
                    return (
                      <div
                        key={cell.key}
                        className={`cal-cell${cell.inMonth ? '' : ' is-out'}${isToday ? ' is-today' : ''}`}
                      >
                        <span className="cal-day-num">{cell.date.getDate()}</span>
                        {daySchedules.map((item) => {
                          const time = isDateOnly(item.date, item.isStandalone)
                            ? item.startTime ?? '00:00'
                            : new Date(item.date).toLocaleTimeString('pt-BR', {
                                hour: '2-digit',
                                minute: '2-digit',
                              });
                          const statusOf = (assignment: OverviewAssignment) =>
                            assignment.checkedIn
                              ? { label: 'Presente', cls: 'st-present' }
                              : assignment.status === 'CONFIRMED'
                                ? { label: 'Confirmado', cls: 'st-confirmed' }
                                : assignment.status === 'DECLINED'
                                  ? { label: 'Recusado', cls: 'st-declined' }
                                  : { label: 'Pendente', cls: 'st-pending' };
                          return (
                            <div key={item.scheduleId} className="cal-entry">
                              <button
                                type="button"
                                className={`cal-pill${item.counts.total === 0 ? ' is-empty' : ''}${
                                  calSelectedId === item.scheduleId ? ' is-active' : ''
                                }${item.status === 'CANCELLED' ? ' is-cancelled' : ''}`}
                                onClick={() => {
                                  setCalSelectedId(item.scheduleId);
                                  void openManageFromOverview(item.scheduleId);
                                }}
                                title={`${item.status === 'CANCELLED' ? 'Cancelada — ' : ''}${item.title} — ${item.counts.total} escalado(s) · clique para gerenciar`}
                              >
                                {time !== '00:00' && <span className="cal-pill-time">{time}</span>}
                                {item.status === 'CANCELLED' && <span className="sr-only">Cancelada: </span>}
                                <span className="cal-pill-title">{item.title.replace(/^Escala - /, '')}</span>
                                {(item.counts.swapsPending ?? 0) > 0 && (
                                  <span
                                    className="cal-pill-swap"
                                    title={`Pedido(s) de troca em aberto:\n${swapSummaryTooltip(item.assignments)}`}
                                  >
                                    🔁
                                  </span>
                                )}
                                <span className="cal-pill-count">
                                  {item.counts.total === 0 ? '⚠' : item.counts.total}
                                </span>
                              </button>
                              {calShowMembers && (
                                <div className="cal-members">
                                  {item.assignments.length === 0 ? (
                                    <span className="cal-member-empty">Sem membros</span>
                                  ) : (
                                    item.assignments.map((assignment) => {
                                      const status = statusOf(assignment);
                                      return (
                                        <span
                                          key={assignment.id}
                                          className="cal-member-row"
                                          title={`${assignment.memberName} — ${assignment.role}${
                                            assignment.hasPendingSwap ? ` · ${swapTooltip(assignment)}` : ''
                                          }`}
                                        >
                                          <span className="cal-member-name">{assignment.memberName}</span>
                                          {coupleIn(
                                            assignment.spouseId,
                                            item.assignments,
                                            (a) => a.memberId,
                                            (a) => a.memberName,
                                          ) && (
                                            <span
                                              className="cal-member-badge st-couple"
                                              title={`Casal escalado junto: ${assignment.memberName} e ${coupleIn(
                                                assignment.spouseId,
                                                item.assignments,
                                                (a) => a.memberId,
                                                (a) => a.memberName,
                                              )}`}
                                            >
                                              💍
                                            </span>
                                          )}
                                          {assignment.hasPendingSwap && (
                                            <span className="cal-member-badge st-swap" title={swapTooltip(assignment)}>
                                              🔁
                                            </span>
                                          )}
                                          <span className={`cal-member-badge ${status.cls}`}>{status.label}</span>
                                        </span>
                                      );
                                    })
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                        {(fixedPendingByDay.get(cell.key) ?? []).map((item) => {
                          const itemKey = `${item.massScheduleId}-${item.date}`;
                          const label = FIXED_TYPE_LABELS[item.type] ?? item.type;
                          return (
                            <button
                              key={itemKey}
                              type="button"
                              className="cal-pill is-fixed-pending"
                              disabled={generatingFixedKey === itemKey}
                              onClick={() => handleGenerateFixed(item)}
                              title={`${label} das ${item.time} sem escala — ${item.pastorals
                                .map((pastoral) => pastoral.name)
                                .join(', ')} · clique para gerar a escala`}
                            >
                              <span className="cal-pill-time">{item.time}</span>
                              <span className="cal-pill-title">
                                {generatingFixedKey === itemKey ? 'Gerando…' : `${label} sem escala`}
                              </span>
                              <span className="cal-pill-count">⚠</span>
                            </button>
                          );
                        })}
                        {(eventsPendingByDay.get(cell.key) ?? []).map((eventItem) => {
                          const time = toDateTimeInput(eventItem.startDate).slice(11) || '';
                          const pastoralNames = (eventItem.eventPastorals ?? [])
                            .map((ep) => ep.communityPastoral?.globalPastoral?.name)
                            .filter(Boolean)
                            .join(', ');
                          return (
                            <button
                              key={`ev-${eventItem.id}-${cell.key}`}
                              type="button"
                              className="cal-pill is-event-pending"
                              onClick={() => openCreate(eventItem, cell.key)}
                              title={`${getEventTypeLabel(eventItem.type)} "${eventItem.title}" sem escala${
                                pastoralNames ? ` — ${pastoralNames}` : ''
                              } · clique para criar a escala`}
                            >
                              {time && time !== '00:00' && <span className="cal-pill-time">{time}</span>}
                              <span className="cal-pill-title">{eventItem.title} · sem escala</span>
                              <span className="cal-pill-count">⚠</span>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>

              {calShowMembers && !calSelected ? null : calSelected ? (
                <div className="cal-detail">
                  <div className="cal-detail-head">
                    <div>
                      <strong>{calSelected.title}</strong>
                      {calSelected.status === 'CANCELLED' && (
                        <span className="ui-badge ui-badge--error schedule-cancelled-badge">Cancelada</span>
                      )}
                      <span className="cal-detail-date">{toScheduleDate(calSelected.date, calSelected.startTime, calSelected.isStandalone)}</span>
                    </div>
                    <button aria-label="Fechar" type="button" className="cal-detail-close" onClick={() => setCalSelectedId(null)}>
                      ×
                    </button>
                  </div>
                  {calSelected.assignments.length === 0 ? (
                    <p className="overview-expand-empty">Sem atribuições nesta escala.</p>
                  ) : (
                    <div className="overview-members-grid">
                      {calSelected.assignments.map((assignment) => {
                        const status = assignment.checkedIn
                          ? { label: 'Presente', cls: 'st-present' }
                          : assignment.status === 'CONFIRMED'
                            ? { label: 'Confirmado', cls: 'st-confirmed' }
                            : assignment.status === 'DECLINED'
                              ? { label: 'Recusado', cls: 'st-declined' }
                              : { label: 'Pendente', cls: 'st-pending' };
                        return (
                          <div className="overview-member-pill" key={assignment.id}>
                            <strong>{assignment.memberName}</strong>
                            <em>{assignment.role}</em>
                            <span className={`overview-member-status ${status.cls}`}>{status.label}</span>
                            {assignment.hasPendingSwap && (
                              <span className="overview-member-status st-swap" title={swapTooltip(assignment)}>
                                🔁 Troca
                              </span>
                            )}
                            {(() => {
                              const coupleName = coupleIn(
                                assignment.spouseId,
                                calSelected.assignments,
                                (a) => a.memberId,
                                (a) => a.memberName,
                              );
                              return coupleName ? (
                                <span className="overview-member-status st-couple" title={`Casal escalado junto: ${assignment.memberName} e ${coupleName}`}>
                                  💍
                                </span>
                              ) : null;
                            })()}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <p className="cal-hint">Clique numa escala do calendário para abrir a gestão completa.</p>
              )}
            </div>
          ) : overviewView === 'list' ? (
            <div className="coordinator-table-wrap">
              <table className="coordinator-schedule-table">
                <thead>
                  <tr>
                    <th>Escala</th>
                    <th>Data</th>
                    <th className="num">Pendentes</th>
                    <th className="num">Confirmados</th>
                    <th className="num">Recusados</th>
                    <th className="num">Presentes</th>
                    <th className="num">Presença</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.map((item) => {
                    const isOpen = expandedOverviewId === item.scheduleId;
                    const assignmentStatusLabel = (assignment: OverviewAssignment) => {
                      if (assignment.checkedIn) return { label: 'Presente', cls: 'st-present' };
                      if (assignment.status === 'CONFIRMED') return { label: 'Confirmado', cls: 'st-confirmed' };
                      if (assignment.status === 'DECLINED') return { label: 'Recusado', cls: 'st-declined' };
                      return { label: 'Pendente', cls: 'st-pending' };
                    };
                    return (
                      <React.Fragment key={item.scheduleId}>
                        <tr
                          className={`overview-row ${isOpen ? 'is-open' : ''}${item.status === 'CANCELLED' ? ' is-cancelled' : ''}`}
                          onClick={() => setExpandedOverviewId(isOpen ? null : item.scheduleId)}
                          title={isOpen ? 'Ocultar membros escalados' : 'Ver membros escalados'}
                        >
                          <td>
                            <span className="overview-row-title">
                              <span className="overview-caret" aria-hidden="true">
                                ▸
                              </span>
                              <span>
                                <span className="overview-title-line">
                                  <strong>
                                    <button
                                      type="button"
                                      className="ui-link-button"
                                      aria-expanded={isOpen}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        setExpandedOverviewId(isOpen ? null : item.scheduleId);
                                      }}
                                    >
                                      {item.title}
                                    </button>
                                  </strong>
                                  {item.status === 'CANCELLED' && (
                                    <span className="ui-badge ui-badge--error schedule-cancelled-badge">Cancelada</span>
                                  )}
                                  {item.status !== 'CANCELLED' && item.counts.total === 0 && (
                                    <span
                                      className="overview-alert-chip"
                                      title="Nenhum membro foi atribuído a esta escala"
                                    >
                                      ⚠️ Sem atribuições
                                    </span>
                                  )}
                                  {(item.counts.swapsPending ?? 0) > 0 && (
                                    <span
                                      className="overview-swap-chip"
                                      title={`Pedido(s) de troca em aberto:\n${swapSummaryTooltip(item.assignments)}`}
                                    >
                                      🔁 {item.counts.swapsPending} troca{(item.counts.swapsPending ?? 0) > 1 ? 's' : ''}
                                    </span>
                                  )}
                                </span>
                                {item.event.title && item.event.title !== item.title && <small>{item.event.title}</small>}
                              </span>
                            </span>
                          </td>
                          <td className="nowrap">{toScheduleDate(item.date, item.startTime, item.isStandalone)}</td>
                          {/* Escala cancelada não espera resposta de ninguém */}
                          <td className="num warn">{item.status === 'CANCELLED' ? '—' : item.counts.pending}</td>
                          <td className="num ok">{item.counts.confirmed}</td>
                          <td className="num danger">{item.counts.declined}</td>
                          <td className="num ok">{item.counts.checkedIn}</td>
                          <td className="num">
                            <span className="status-chip status-rate">{item.attendanceRate}%</span>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="overview-expand-row">
                            <td colSpan={7}>
                              {item.assignments.length === 0 ? (
                                <p className="overview-expand-empty">Sem atribuições nesta escala.</p>
                              ) : (
                                <div className="overview-members-grid">
                                  {item.assignments.map((assignment) => {
                                    const status = assignmentStatusLabel(assignment);
                                    return (
                                      <div className="overview-member-pill" key={assignment.id}>
                                        <strong>{assignment.memberName}</strong>
                                        <em>{assignment.role}</em>
                                        <span className={`overview-member-status ${status.cls}`}>{status.label}</span>
                                        {assignment.hasPendingSwap && (
                                          <span className="overview-member-status st-swap" title={swapTooltip(assignment)}>
                                            🔁 Troca
                                          </span>
                                        )}
                                        {(() => {
                                          const coupleName = coupleIn(
                                            assignment.spouseId,
                                            item.assignments,
                                            (a) => a.memberId,
                                            (a) => a.memberName,
                                          );
                                          return coupleName ? (
                                            <span className="overview-member-status st-couple" title={`Casal escalado junto: ${assignment.memberName} e ${coupleName}`}>
                                              💍
                                            </span>
                                          ) : null;
                                        })()}
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="coordinator-schedule-grid">
              {overview.map((item) => (
                <div
                  key={item.scheduleId}
                  className={`coordinator-schedule-card${item.status === 'CANCELLED' ? ' is-cancelled' : ''}`}
                >
                  <div className="coordinator-schedule-header">
                    <div>
                      <h3>{item.title}</h3>
                      <p className="coordinator-schedule-date">{toScheduleDate(item.date, item.startTime, item.isStandalone)}</p>
                      {item.event.title && item.event.title !== item.title && <p>{item.event.title}</p>}
                    </div>
                    <div className="coordinator-schedule-badges">
                      {item.status === 'CANCELLED' && (
                        <span className="ui-badge ui-badge--error schedule-cancelled-badge">Cancelada</span>
                      )}
                      <span className="status-chip status-rate">{item.attendanceRate}% presentes</span>
                      {item.status !== 'CANCELLED' && item.counts.total === 0 && (
                        <span className="overview-alert-chip" title="Nenhum membro foi atribuído a esta escala">
                          ⚠️ Sem atribuições
                        </span>
                      )}
                      {(item.counts.swapsPending ?? 0) > 0 && (
                        <span
                          className="overview-swap-chip"
                          title={`Pedido(s) de troca em aberto:\n${swapSummaryTooltip(item.assignments)}`}
                        >
                          🔁 {item.counts.swapsPending} troca{(item.counts.swapsPending ?? 0) > 1 ? 's' : ''}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="assignment-status-summary">
                    {item.status !== 'CANCELLED' && (
                      <span className="status-pill status-pending">Pendentes: {item.counts.pending}</span>
                    )}
                    <span className="status-pill status-confirmed">Confirmados: {item.counts.confirmed}</span>
                    <span className="status-pill status-declined">Recusados: {item.counts.declined}</span>
                    <span className="status-pill status-ok">Presentes: {item.counts.checkedIn}</span>
                  </div>
                  <div className="coordinator-members-list">
                    {item.assignments.slice(0, 2).map((assignment) => (
                      <div className="coordinator-member-item" key={assignment.id}>
                        <span className="coordinator-member-name">
                          {assignment.memberName}
                          <br />
                          <em>{assignment.role}</em>
                        </span>
                        <span>{assignment.checkedIn ? 'Presente' : statusLabel[assignment.status]}</span>
                      </div>
                    ))}
                    {item.assignments.length > 2 && (
                      <p className="coordinator-more-members">+ {item.assignments.length - 2} membros</p>
                    )}
                    {item.assignments.length === 0 && <p className="coordinator-no-members">Sem atribuições</p>}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="schedule-print-view">
            <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="escala" />Escala de serviço</h1>
            <p className="schedule-print-period">
              {overviewView === 'calendar' ? (
                <>Mês de {calMonth.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}</>
              ) : (
                <>
                  Período de {overviewFrom ? new Date(`${overviewFrom}T12:00:00`).toLocaleDateString('pt-BR') : '—'} até{' '}
                  {overviewTo ? new Date(`${overviewTo}T12:00:00`).toLocaleDateString('pt-BR') : '—'}
                </>
              )}
            </p>
            {printOverview.map((item) => (
              <div key={`print-${item.scheduleId}`} className="print-schedule">
                <h2>
                  {toScheduleDate(item.date, item.startTime, item.isStandalone)} — {item.event.title}
                </h2>
                {item.event.community?.name && <p>{item.event.community.name}</p>}
                <table>
                  <thead>
                    <tr>
                      <th>Função</th>
                      <th>Membro</th>
                      <th>Situação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.assignments.map((assignment) => (
                      <tr key={`print-${assignment.id}`}>
                        <td>{assignment.role}</td>
                        <td>{assignment.memberName}</td>
                        <td>{assignment.checkedIn ? 'Presente' : statusLabel[assignment.status]}</td>
                      </tr>
                    ))}
                    {item.assignments.length === 0 && (
                      <tr>
                        <td colSpan={3}>Sem atribuições</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="schedules-toolbar-panel schedule-surface">
        <div className="section-card-header">
          <div>
            <span className="section-kicker">Filtro rápido</span>
            <h2>Refinar escalas</h2>
            <p className="section-description">
              Busque por evento, comunidade ou status para localizar a escala certa mais rápido.
            </p>
          </div>
          {(searchText || statusFilter !== 'all' || eventFilter) && (
            <button
              className="btn-clear-filters btn-clear-filters-inline"
              onClick={() => {
                setSearchText('');
                setStatusFilter('all');
                setEventFilter('');
              }}
            >
              Limpar filtros
            </button>
          )}
        </div>

        <div className="filter-row filter-row-panel">
          <input
            className="search-input"
            placeholder="Buscar por título, evento ou comunidade"
            aria-label="Buscar escala por título, evento ou comunidade"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
          />
          <select
            className="filter-select"
            aria-label="Filtrar por situação"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as 'all' | ScheduleStatus)}
          >
            <option value="all">Todas as situações</option>
            <option value="OPEN">Aberta</option>
            <option value="CLOSED">Fechada</option>
            <option value="COMPLETED">Concluída</option>
            <option value="CANCELLED">Cancelada</option>
          </select>
          <select
            className="filter-select"
            aria-label="Filtrar por evento"
            value={eventFilter}
            onChange={(event) => setEventFilter(event.target.value)}
          >
            <option value="">Todos os eventos</option>
            {events.map((eventItem) => (
              <option key={eventItem.id} value={eventItem.id}>
                {eventItem.title}
              </option>
            ))}
          </select>
        </div>
      </section>

      {(searchText || statusFilter !== 'all' || eventFilter) && (
        <div className="active-filters-banner">
          <div className="active-filters-info">
            <span className="filter-count">{getFilteredSchedules.length} escalas</span>
            <div className="active-filter-tags">
              {statusFilter !== 'all' && <span className="filter-tag">Situação: {scheduleStatusMap[statusFilter].label}</span>}
              {eventFilter && <span className="filter-tag">Evento filtrado</span>}
              {searchText && <span className="filter-tag">Busca: {searchText}</span>}
            </div>
          </div>
          <button
            className="btn-clear-filters"
            onClick={() => {
              setSearchText('');
              setStatusFilter('all');
              setEventFilter('');
            }}
          >
            Limpar filtros
          </button>
        </div>
      )}

      {managerRole && (
        <section className="events-without-schedule schedule-surface">
          <div className="section-card-header">
            <div>
              <span className="section-kicker">Pendências</span>
              <h3>Agenda fixa sem escala</h3>
              <p className="section-description">
                {visibleFixedPending.length > 0
                  ? 'Horários fixos dos próximos 30 dias que ainda não receberam escala.'
                  : 'Todos os horários fixos dos próximos 30 dias já possuem escala.'}
              </p>
            </div>
            <div className="fixed-pending-header-actions">
              {visibleFixedPending.length > 0 && (
                <button
                  className="btn-small btn-create"
                  disabled={generatingAllFixed}
                  onClick={() =>
                    handleGenerateAllFixed(
                      visibleFixedPending,
                      {
                        from: todayIsoDate(),
                        to: toDateTimeInput(addDays(new Date(), 30).toISOString()).slice(0, 10),
                      },
                      'próximos 30 dias',
                    )
                  }
                >
                  {generatingAllFixed ? 'Gerando…' : `⚡ Gerar todas (${visibleFixedPending.length})`}
                </button>
              )}
              {myPastoralIds.size > 0 && (
                <label className="fixed-pending-toggle">
                  <input
                    type="checkbox"
                    checked={fixedOnlyMine}
                    onChange={(event) => setFixedOnlyMine(event.target.checked)}
                  />
                  Somente minhas pastorais
                </label>
              )}
              <span className="section-count-pill">{visibleFixedPending.length}</span>
            </div>
          </div>
          <div className="events-list">
            {visibleFixedPending.length === 0 ? (
              <p className="no-events">Nenhuma pendência da agenda fixa no período.</p>
            ) : (
              visibleFixedPending.slice(0, 10).map((item) => {
                const itemKey = `${item.massScheduleId}-${item.date}`;
                return (
                  <div className="event-item" key={itemKey}>
                    <div className="event-info">
                      <span className="event-type-badge">
                        {FIXED_TYPE_LABELS[item.type] ?? item.type}
                      </span>
                      <div className="event-copy">
                        <div className="event-title-row">
                          <strong>
                            {fixedPendingDateLabel(item.date)} às {item.time}
                          </strong>
                          {item.notes ? <span className="event-date-chip">{item.notes}</span> : null}
                        </div>
                        <div className="event-meta-row">
                          {item.community?.name ? (
                            <span className="event-community">{item.community.name}</span>
                          ) : null}
                        </div>
                        <div className="fixed-pending-pastorals">
                          {item.pastorals.map((pastoral) => (
                            <span
                              key={pastoral.id}
                              className={`fixed-pending-chip${
                                myPastoralIds.has(pastoral.id) ? ' is-mine' : ''
                              }`}
                              title={
                                myPastoralIds.has(pastoral.id)
                                  ? 'Sua pastoral serve neste horário'
                                  : undefined
                              }
                            >
                              {pastoral.name}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div className="event-item-actions">
                      <button
                        className="btn-small btn-create"
                        disabled={generatingFixedKey === itemKey}
                        onClick={() => handleGenerateFixed(item)}
                      >
                        {generatingFixedKey === itemKey ? 'Gerando…' : 'Gerar escala'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
            {visibleFixedPending.length > 10 && (
              <p className="no-events">
                + {visibleFixedPending.length - 10} pendência(s) além das listadas acima.
              </p>
            )}
          </div>
        </section>
      )}

      <section className="events-without-schedule schedule-surface">
        <div className="section-card-header">
          <div>
            <span className="section-kicker">Pendências</span>
            <h3>Eventos sem escala</h3>
            <p className="section-description">
              {eventsWithoutSchedule.length > 0
                ? `Mostrando os ${pendingEventsPreview.length} próximos eventos que ainda não receberam escala.`
                : 'Todos os eventos com pastoral vinculada já possuem escala.'}
            </p>
          </div>
          <span className="section-count-pill">{eventsWithoutSchedule.length}</span>
        </div>
        <div className="events-list">
          {eventsWithoutSchedule.length === 0 ? (
            <p className="no-events">Não existem eventos sem escala no recorte atual.</p>
          ) : (
            pendingEventsPreview.map((eventItem) => (
              <div className="event-item" key={eventItem.id}>
                <div className="event-info">
                  <span className="event-type-badge">{getEventTypeLabel(eventItem.type)}</span>
                  <div className="event-copy">
                    <div className="event-title-row">
                      <strong>{eventItem.title}</strong>
                      <span className="event-date-chip">{toDateTag(eventItem.startDate, false)}</span>
                      {eventDayKeys(eventItem).length > 1 && (
                        <span className="event-date-chip" title="Evento de vários dias — uma escala por dia">
                          {scheduledDaysByEvent.get(eventItem.id)?.size ?? 0} de {eventDayKeys(eventItem).length} dias com escala
                        </span>
                      )}
                    </div>
                    <div className="event-meta-row">
                      <span className="event-community">{eventItem.community.name}</span>
                      {eventItem.community.parish?.name ? (
                        <span className="event-community subdued">{eventItem.community.parish.name}</span>
                      ) : null}
                    </div>
                    <small className="event-pastoral-summary">{eventPastoralText(eventItem)}</small>
                  </div>
                </div>
                <div className="event-item-actions">
                  <button className="btn-small btn-create" onClick={() => openCreate(eventItem)}>
                    Criar escala
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="schedules-list">
        <div className="schedules-past-toggle">
          {pastSchedulesCount > 0 && (
            <button
              type="button"
              className="overview-action-button is-secondary"
              aria-pressed={showPastSchedules}
              onClick={() => setShowPastSchedules((prev) => !prev)}
            >
              {showPastSchedules
                ? 'Ocultar escalas anteriores'
                : `Ver escalas anteriores (${pastSchedulesCount}, desde ${pastWindowLabel})`}
            </button>
          )}
          {/* O histórico fora da janela fica a um clique, mesmo sem nenhuma escala recente */}
          <button type="button" className="overview-action-button is-secondary" onClick={loadOlderSchedules}>
            Ver escalas mais antigas (antes de {pastWindowLabel})
          </button>
        </div>
        {visibleScheduleGroups.length === 0 ? (
          <div className="no-results">
            {pastSchedulesCount > 0
              ? 'Nenhuma escala de hoje em diante'
              : `Nenhuma escala encontrada de ${pastWindowLabel} em diante`}
          </div>
        ) : (
          visibleScheduleGroups.map((group) => (
            <div className="schedule-group" key={group.date}>
              <div className="schedule-group-header">
                <h3 className="group-date">{toDateTag(group.list[0]?.date || group.date, group.list[0]?.isStandalone)}</h3>
                <span className="schedule-group-count">
                  {group.list.length} {group.list.length === 1 ? 'escala' : 'escalas'}
                </span>
              </div>
              <div className="schedules-grid">
                {group.list.map((schedule) => {
                  const statusInfo = scheduleStatusMap[schedule.status];
                  const progressItems = getPastoralProgress(schedule);
                  return (
                    <article className="schedule-card" key={schedule.id}>
                      <div className="schedule-card-main" onClick={() => openDetail(schedule)}>
                        <div className="schedule-card-heading">
                          <div className="schedule-card-title-block">
                            <div className="schedule-card-title-row">
                              <h4>{schedule.title}</h4>
                              <span
                                className="schedule-status-badge"
                                style={{
                                  background: `${statusInfo.color}15`,
                                  color: statusInfo.color,
                                  borderColor: `${statusInfo.color}33`,
                                }}
                              >
                                {statusInfo.label}
                              </span>
                            </div>
                            <p className="event-badge">
                              {schedule.isStandalone ? '🔁 Serviço contínuo' : schedule.event.title}
                              {schedule.isStandalone && schedule.startTime ? ` · ${schedule.startTime}${schedule.endTime ? `–${schedule.endTime}` : ''}` : ''}
                            </p>
                          </div>
                          <div className="schedule-card-count-block">
                            <strong>{schedule._count.assignments}</strong>
                            <span>membros</span>
                          </div>
                        </div>
                        <div className="schedule-card-meta-grid">
                          <div className="schedule-card-meta-item">
                            <span>Quando</span>
                            <strong>{toScheduleDate(schedule.date, schedule.startTime, schedule.isStandalone)}</strong>
                          </div>
                          <div className="schedule-card-meta-item">
                            <span>Comunidade</span>
                            <strong>{schedule.event.community?.name || 'Não informada'}</strong>
                          </div>
                          <div className="schedule-card-meta-item">
                            <span>Paróquia</span>
                            <strong>{schedule.event.community?.parish?.name || 'Não informada'}</strong>
                          </div>
                        </div>
                        <p className="schedule-desc">{eventPastoralText(schedule.event)}</p>
                        <div className="schedule-progress-list">
                          {progressItems.length > 0 ? (
                            progressItems.map((item) => (
                              <span key={item.communityPastoralId} className="schedule-progress-pill">
                                {item.name}: {item.requiredPeople > 0 ? `${item.assignedCount}/${item.requiredPeople}` : `${item.assignedCount}`}
                              </span>
                            ))
                          ) : (
                            <span className="schedule-progress-pill neutral">Sem pastoral vinculada</span>
                          )}
                        </div>
                        <div className="assignments-preview">
                          {schedule.assignments.slice(0, 4).map((assignment) => (
                            <span
                              key={assignment.id}
                              className={`member-chip ${assignment.status === 'CONFIRMED' ? 'status-confirmed' : assignment.status === 'DECLINED' ? 'status-declined' : 'status-pending'}`}
                              title={assignment.role ? `${assignment.member.fullName} - ${assignment.role}` : assignment.member.fullName}
                            >
                              <span className="member-chip-name">
                                {assignment.member.fullName}
                                {coupleIn(
                                  assignment.member.spouseId,
                                  schedule.assignments,
                                  (a) => a.member.id,
                                  (a) => a.member.fullName,
                                ) && ' 💍'}
                              </span>
                              {assignment.role ? <span className="member-chip-role">{assignment.role}</span> : null}
                            </span>
                          ))}
                          {schedule._count.assignments > 4 && <span className="more-members">+ {schedule._count.assignments - 4}</span>}
                        </div>
                      </div>
                      <div className="card-actions schedule-card-actions">
                        <button className="btn-small btn-surface" onClick={() => openDetail(schedule)}>
                          Detalhes
                        </button>
                        <button
                          className="btn-small btn-add"
                          disabled={!!teamLockedReason(schedule)}
                          title={teamLockedReason(schedule) ?? undefined}
                          onClick={() => void openAssign(schedule)}
                        >
                          Preencher vagas
                        </button>
                        {canManageWholeSchedule(schedule) && (
                          <button className="btn-small btn-delete" onClick={() => void handleDeleteSchedule(schedule)}>
                            Excluir
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </section>
      {showCreateModal && (
        <div className="modal-overlay" {...createDialog.overlayProps}>
          <div className="modal-content modal-large" {...createDialog.dialogProps}>
            <button type="button" aria-label="Fechar" className="modal-close" onClick={closeCreateModal}>
              ×
            </button>
            <h2 {...createDialog.titleProps}>Nova escala</h2>
            <form onSubmit={handleSubmitSchedule}>
              <div className="form-group">
                <label htmlFor="escala-evento">Evento</label>
                <select
                  id="escala-evento"
                  required
                  value={createForm.eventId}
                  onChange={(event) => handleCreateEventChange(event.target.value)}
                >
                  <option value="">Selecione</option>
                  {selectableEvents.map((eventItem) => (
                    <option key={eventItem.id} value={eventItem.id}>
                      {eventItem.title} ({eventItem.community.name})
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="escala-titulo">Título</label>
                <input
                  id="escala-titulo"
                  type="text"
                  required
                  value={createForm.title}
                  onChange={(event) => setCreateForm({ ...createForm, title: event.target.value })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="escala-descricao">Descrição</label>
                <textarea
                  id="escala-descricao"
                  rows={3}
                  value={createForm.description}
                  onChange={(event) => setCreateForm({ ...createForm, description: event.target.value })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="escala-data">Data e hora</label>
                <DateTimeInput
                  id="escala-data"
                  timeLabel="Hora da escala"
                  required
                  value={createForm.date}
                  onChange={(value) => setCreateForm({ ...createForm, date: value })}
                />
              </div>

              {(() => {
                const selectedEvent = events.find((item) => item.id === createForm.eventId);
                if (!selectedEvent) return null;
                const days = eventDayKeys(selectedEvent);
                if (days.length <= 1) return null;
                const done = scheduledDaysByEvent.get(selectedEvent.id);
                const pending = days.filter((day) => !done?.has(day));
                const fmt = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
                return (
                  <div
                    className="form-group"
                    style={{
                      background: '#eaf4ff',
                      border: '1px solid #b6d4fe',
                      borderRadius: 10,
                      padding: '10px 12px',
                    }}
                  >
                    <strong style={{ fontSize: '0.9rem', color: '#075aa9' }}>
                      Evento de vários dias ({days.length} celebrações)
                    </strong>
                    <p style={{ margin: '4px 0 8px', fontSize: '0.82rem', color: '#33475b' }}>
                      Cada dia tem a própria escala. Já com escala:{' '}
                      {days.length - pending.length === 0
                        ? 'nenhum'
                        : days.filter((day) => done?.has(day)).map(fmt).join(', ')}{' '}
                      · Pendentes: {pending.length === 0 ? 'nenhum' : pending.map(fmt).join(', ')}
                    </p>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, margin: 0, cursor: 'pointer', fontSize: '0.88rem' }}>
                      <input
                        type="checkbox"
                        checked={createAllDays}
                        onChange={(event) => setCreateAllDays(event.target.checked)}
                        style={{ width: 16, height: 16 }}
                      />
                      Criar uma escala para <strong>cada dia pendente</strong> ({pending.length}) usando o horário informado acima
                    </label>
                  </div>
                );
              })()}

              <div className="create-slots-panel">
                <div className="create-slots-header">
                  <strong>Vagas por pastoral</strong>
                  <span>O coordenador pode ajustar a quantidade desta escala sem alterar o evento.</span>
                </div>

                {createForm.pastoralSettings.length > 0 ? (
                  <div className="create-slots-list">
                    {createForm.pastoralSettings.map((pastoralSetting) => (
                      <div key={pastoralSetting.communityPastoralId} className="create-slot-row">
                        <div className="create-slot-copy">
                          <strong>{pastoralSetting.name}</strong>
                          <span>{pastoralSetting.role || 'Sem função padrão definida para esta pastoral'}</span>
                        </div>
                        <label className="create-slot-input">
                          <span>Vagas</span>
                          <input
                            type="number"
                            min="0"
                            aria-label={`Vagas de ${pastoralSetting.name}`}
                            value={pastoralSetting.requiredPeople}
                            onChange={(event) =>
                              handleCreatePastoralRequiredPeopleChange(
                                pastoralSetting.communityPastoralId,
                                event.target.value,
                              )
                            }
                          />
                        </label>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="create-slots-empty">
                    Sem pastorais vinculadas a este evento. A escala será criada sem controle de vagas por pastoral.
                  </div>
                )}

                <small className="create-slots-hint">Use 0 para indicar vagas sem limite.</small>
              </div>

              <div className="modal-actions ui-modal-footer">
                <button className="btn-cancel" type="button" onClick={closeCreateModal}>
                  Cancelar
                </button>
                <SubmitButton
                  className="btn-submit"
                  busy={createScheduleLock.busy}
                  busyLabel={createProgress ? `Cadastrando ${createProgress.done} de ${createProgress.total}…` : 'Cadastrando…'}
                >
                  Cadastrar
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showDetailModal && activeSchedule && (
        <div className="modal-overlay manage-overlay" {...detailDialog.overlayProps}>
          <div className="modal-content modal-manage" {...detailDialog.dialogProps}>
            <div className="manage-topbar">
              <div className="manage-title-block">
                <span className="manage-kicker">Gestão da escala</span>
                {/* Foco inicial no título, e não no seletor de situação (setas mudariam a situação) */}
                <h2 {...detailDialog.titleProps} tabIndex={-1} data-autofocus>
                  {activeSchedule.title}
                </h2>
                <div className="manage-meta">
                  <span>📅 {toScheduleDate(activeSchedule.date, activeSchedule.startTime, activeSchedule.isStandalone)}</span>
                  {activeSchedule.isStandalone ? (
                    <span>⛪ Serviço contínuo</span>
                  ) : (
                    activeSchedule.event.title &&
                    activeSchedule.event.title !== activeSchedule.title && <span>⛪ {activeSchedule.event.title}</span>
                  )}
                  {activeSchedule.event.community?.name && <span>📍 {activeSchedule.event.community.name}</span>}
                  {activeSchedule.event.location && <span>🗺 {activeSchedule.event.location}</span>}
                </div>
              </div>
              <div className="manage-top-actions">
                <select
                  className="manage-status-select"
                  value={activeSchedule.status}
                  onChange={(event) => handleUpdateStatus(activeSchedule.id, event.target.value as ScheduleStatus)}
                  disabled={!canManageWholeSchedule(activeSchedule)}
                  title={
                    canManageWholeSchedule(activeSchedule)
                      ? 'Situação da escala'
                      : 'Esta escala tem outras pastorais: só a coordenação da comunidade muda a situação dela'
                  }
                  aria-label="Situação da escala"
                >
                  <option value="OPEN">Aberta</option>
                  <option value="CLOSED">Fechada</option>
                  <option value="COMPLETED">Concluída</option>
                  <option value="CANCELLED">Cancelada</option>
                </select>
                <button
                  className="manage-action highlight"
                  disabled={!!activeTeamLock}
                  onClick={() => openRotationForSchedule(activeSchedule.id)}
                  title={activeTeamLock ?? 'Sugere e escala membros para as vagas em aberto usando as regras do rodízio'}
                >
                  ⚡ Preencher automático
                </button>
                <button className="manage-action" onClick={() => handleNotifyTeam(activeSchedule.id)}>
                  📣 {isPastoralCoordinator ? 'Avisar minha equipe' : 'Avisar equipe'}
                </button>
                {canManageWholeSchedule(activeSchedule) && (
                  <button className="manage-action danger" onClick={() => void handleDeleteSchedule(activeSchedule)}>
                    🗑 Excluir
                  </button>
                )}
                <button type="button" className="manage-close" onClick={() => setShowDetailModal(false)} aria-label="Fechar">
                  ×
                </button>
              </div>
            </div>

            <div className="manage-kpis">
              <div className="manage-kpi">
                <strong>{activeSchedule.assignments.length}</strong>
                <span>Escalados</span>
              </div>
              <div className="manage-kpi is-pending">
                <strong>{activeSchedule.assignments.filter((a) => a.status === 'PENDING').length}</strong>
                <span>Pendentes</span>
              </div>
              <div className="manage-kpi is-confirmed">
                <strong>{activeSchedule.assignments.filter((a) => a.status === 'CONFIRMED').length}</strong>
                <span>Confirmados</span>
              </div>
              <div className="manage-kpi is-declined">
                <strong>{activeSchedule.assignments.filter((a) => a.status === 'DECLINED').length}</strong>
                <span>Recusados</span>
              </div>
              <div className="manage-kpi is-present">
                <strong>{activeSchedule.assignments.filter((a) => a.checkedIn).length}</strong>
                <span>Presentes</span>
              </div>
              {activeSchedule.assignments.filter((a) => (a.swapRequests?.length ?? 0) > 0).length > 0 && (
                <div className="manage-kpi is-swap">
                  <strong>
                    {activeSchedule.assignments.filter((a) => (a.swapRequests?.length ?? 0) > 0).length}
                  </strong>
                  <span>🔁 Trocas</span>
                </div>
              )}
            </div>

            <div className="manage-body">
              <aside className="manage-side">
                {detailLoading ? <p className="loading">Atualizando detalhes…</p> : null}

                <div className="manage-side-head">
                  <h3>Pastorais & vagas</h3>
                  {managerRole && detailPastoralProgress.length > 0 && (
                    <button className="btn-small btn-surface" onClick={openSlotsEdit}>
                      ✏️ Vagas
                    </button>
                  )}
                </div>
                <p className={`manage-side-hint${activeTeamLock ? ' is-locked' : ''}`}>
                  {activeTeamLock ?? 'Clique numa pastoral para preencher as vagas dela.'}
                </p>
              <div className="pastoral-progress-grid">
                {detailPastoralProgress.length > 0 ? (
                  detailPastoralProgress.map((pastoral) => {
                    const hasOpenSlots = pastoral.remainingPeople !== null && pastoral.remainingPeople > 0;
                    const isFull = pastoral.requiredPeople > 0 && pastoral.remainingPeople === 0;
                    const unit = pastoral.byGroup ? 'grupo(s)' : 'preenchidos';
                    const scheduledGroups = pastoral.byGroup
                      ? assignedGroupsFor(pastoral.communityPastoralId)
                      : [];
                    return (
                      <div key={pastoral.communityPastoralId} className="pastoral-progress-item">
                        <button
                          type="button"
                          className={`pastoral-progress-card${hasOpenSlots ? ' has-open' : ''}${isFull ? ' is-full' : ''}`}
                          disabled={!!activeTeamLock}
                          onClick={() =>
                            pastoral.byGroup
                              ? void openGroupPicker(pastoral.communityPastoralId)
                              : void openAssign(activeSchedule, pastoral.communityPastoralId)
                          }
                          title={
                            activeTeamLock
                              ? activeTeamLock
                              : pastoral.byGroup
                                ? `Escalar um grupo em ${pastoral.name}`
                                : hasOpenSlots
                                  ? `Preencher as vagas de ${pastoral.name}`
                                  : `Escalar pessoas em ${pastoral.name}`
                          }
                        >
                          <strong>
                            {pastoral.byGroup ? '🎵 ' : ''}
                            {pastoral.name}
                          </strong>
                          {pastoral.foreignCommunityName && (
                            <small
                              className="pastoral-origin-tag"
                              title={`Pastoral de ${pastoral.foreignCommunityName} servindo nesta escala`}
                            >
                              🏘 de {pastoral.foreignCommunityName}
                            </small>
                          )}
                          <span>
                            {pastoral.requiredPeople > 0
                              ? `${pastoral.assignedCount}/${pastoral.requiredPeople} ${unit}`
                              : pastoral.byGroup
                                ? `${pastoral.assignedCount} grupo(s) escalado(s)`
                                : `${pastoral.assignedCount} membro(s) escalado(s)`}
                          </span>
                          {hasOpenSlots && activeTeamLock ? (
                            <small>
                              {pastoral.remainingPeople} vaga{(pastoral.remainingPeople ?? 0) > 1 ? 's' : ''} em aberto
                            </small>
                          ) : hasOpenSlots ? (
                            <small className="pastoral-open-cta">
                              {pastoral.byGroup
                                ? `➕ Escalar grupo (${pastoral.remainingPeople} vaga${(pastoral.remainingPeople ?? 0) > 1 ? 's' : ''})`
                                : `➕ Preencher ${pastoral.remainingPeople} vaga${(pastoral.remainingPeople ?? 0) > 1 ? 's' : ''} em aberto`}
                            </small>
                          ) : isFull ? (
                            <small className="pastoral-full-tag">✓ Completa</small>
                          ) : (
                            <small>{pastoral.role || 'Sem limite de vagas definido'}</small>
                          )}
                        </button>
                        {!pastoral.byGroup && !isFull && !activeTeamLock && (
                          <button
                            type="button"
                            className="pastoral-bulk-btn"
                            title={`Convocar de uma vez todos os membros ativos de ${pastoral.name} (reunião, mutirão…)`}
                            onClick={() => {
                              setBulkRole(pastoral.role || 'Participante');
                              setBulkTarget({
                                communityPastoralId: pastoral.communityPastoralId,
                                name: pastoral.name,
                                remaining: pastoral.requiredPeople > 0 ? pastoral.remainingPeople ?? null : null,
                              });
                            }}
                          >
                            👥 Convocar toda a pastoral
                          </button>
                        )}
                        {scheduledGroups.length > 0 && (
                          <div className="side-group-chips">
                            {scheduledGroups.map((group) => (
                              <span key={group.id} className="side-group-chip">
                                🎵 {group.name} ({group.count})
                                <button
                                  type="button"
                                  className="side-group-remove"
                                  title={`Remover o grupo ${group.name} da escala`}
                                  aria-label={`Remover o grupo ${group.name} da escala`}
                                  onClick={() => void handleRemoveGroup(group.id, group.name)}
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                ) : (
                  <p className="coordinator-no-members">Sem pastoral vinculada para esta escala.</p>
                )}
              </div>

                {(detailPastoralProgress.length === 0 ||
                  detailPastoralProgress.some((pastoral) => pastoral.requiredPeople === 0)) && (
                  <button
                    className="manage-add-people"
                    type="button"
                    disabled={!!activeTeamLock}
                    title={activeTeamLock ?? undefined}
                    onClick={() => void openAssign(activeSchedule)}
                  >
                    {detailPastoralProgress.length === 0 ? '➕ Adicionar pessoas' : '➕ Adicionar mais pessoas'}
                  </button>
                )}
              </aside>

              <section className="manage-main">
              <div className="assignments-section-header">
                <h3>Membros escalados</h3>
                <div className="assignment-filters">
                  <input
                    type="text"
                    className="search-input"
                    placeholder="Buscar membro"
                    aria-label="Buscar membro escalado"
                    value={assignmentSearch}
                    onChange={(event) => setAssignmentSearch(event.target.value)}
                  />
                  <button
                    type="button"
                    className={`assignment-filter ${assignmentStatusFilter === 'all' ? 'active' : ''}`}
                    aria-pressed={assignmentStatusFilter === 'all'}
                    onClick={() => setAssignmentStatusFilter('all')}
                  >
                    Todos
                  </button>
                  <button
                    type="button"
                    className={`assignment-filter ${assignmentStatusFilter === 'PENDING' ? 'active' : ''}`}
                    aria-pressed={assignmentStatusFilter === 'PENDING'}
                    onClick={() => setAssignmentStatusFilter('PENDING')}
                  >
                    Pendente
                  </button>
                  <button
                    type="button"
                    className={`assignment-filter ${assignmentStatusFilter === 'CONFIRMED' ? 'active' : ''}`}
                    aria-pressed={assignmentStatusFilter === 'CONFIRMED'}
                    onClick={() => setAssignmentStatusFilter('CONFIRMED')}
                  >
                    Confirmado
                  </button>
                  <button
                    type="button"
                    className={`assignment-filter ${assignmentStatusFilter === 'DECLINED' ? 'active' : ''}`}
                    aria-pressed={assignmentStatusFilter === 'DECLINED'}
                    onClick={() => setAssignmentStatusFilter('DECLINED')}
                  >
                    Recusado
                  </button>
                </div>
              </div>

              <div className="assignment-status-summary">
                <span className="status-pill status-confirmed">
                  Confirmados:{' '}
                  {activeSchedule.assignments.filter((assignment) => assignment.status === 'CONFIRMED').length}
                </span>
                <span className="status-pill status-pending">
                  Pendentes:{' '}
                  {activeSchedule.assignments.filter((assignment) => assignment.status === 'PENDING').length}
                </span>
                <span className="status-pill status-declined">
                  Recusados:{' '}
                  {activeSchedule.assignments.filter((assignment) => assignment.status === 'DECLINED').length}
                </span>
                <span className="status-pill status-ok">
                  Presentes:{' '}
                  {activeSchedule.assignments.filter((assignment) => assignment.checkedIn).length}
                </span>
              </div>

              {getFilteredAssignments.length === 0 ? (
                <p className="no-assignments">Nenhuma atribuição encontrada</p>
              ) : (
                <div className="assignments-list">
                  {getFilteredAssignments.map((assignment) => (
                    <div
                      className={`assignment-item ${assignment.checkedIn ? 'checked-in' : ''}${
                        (assignment.swapRequests?.length ?? 0) > 0 ? ' has-swap' : ''
                      }`}
                      key={assignment.id}
                    >
                      <div className="assignment-info">
                        <span className="member-avatar">
                          {assignment.member.photoUrl ? (
                            <img src={assignment.member.photoUrl} alt="" />
                          ) : (
                            assignment.member.fullName.charAt(0).toUpperCase()
                          )}
                        </span>
                        <div className="member-details">
                          <strong>
                            {assignment.member.fullName}
                            {(assignment as any).coupleWith && (
                              <span
                                className="group-chip"
                                style={{ marginLeft: 6 }}
                                title={`Servindo em casal com ${(assignment as any).coupleWith}`}
                              >
                                💍 casal
                              </span>
                            )}
                          </strong>
                          <span className="member-meta-row">
                            <span className="role-badge">{assignment.role}</span>
                            <span className="member-pastoral">
                              {assignment.communityPastoral?.globalPastoral?.name || 'Pastoral'}
                            </span>
                            {assignment.pastoralGroup && (
                              <span className="group-chip" title={`Escalado com o grupo ${assignment.pastoralGroup.name}`}>
                                🎵 {assignment.pastoralGroup.name}
                              </span>
                            )}
                            {(() => {
                              const coupleName = coupleIn(
                                assignment.member.spouseId,
                                activeSchedule.assignments,
                                (a) => a.member.id,
                                (a) => a.member.fullName,
                              );
                              if (coupleName) {
                                return (
                                  <span className="couple-chip" title={`Casado(a) com ${coupleName} — escalados juntos`}>
                                    💍 casal
                                  </span>
                                );
                              }
                              // Regra da pastoral ativa + cônjuge participa da MESMA
                              // pastoral, mas está fora da escala → alerta
                              const ruleOn = activeSchedule.pastorals?.find(
                                (p) => p.communityPastoralId === assignment.communityPastoral?.id,
                              )?.communityPastoral?.scheduleCouplesTogether;
                              if (assignment.member.spouseId && ruleOn && assignment.spouseInSamePastoral && !activeTeamLock) {
                                const spouseName = assignment.member.spouse?.fullName || 'cônjuge';
                                return (
                                  <button
                                    type="button"
                                    className="couple-chip is-warn is-action"
                                    onClick={() => void quickAssignSpouse(assignment)}
                                    title={`Casado(a) com ${spouseName} — clique para escalar o cônjuge nesta escala`}
                                  >
                                    💍 Escalar cônjuge: {spouseName.split(' ')[0]}
                                  </button>
                                );
                              }
                              return null;
                            })()}
                          </span>
                          <span className="member-contacts">
                            {assignment.member.phone ? (
                              <a
                                href={whatsappUrl(assignment.member.phone)}
                                target="_blank"
                                rel="noopener noreferrer"
                                title="Conversar no WhatsApp"
                              >
                                💬 {assignment.member.phone}
                              </a>
                            ) : (
                              <span className="muted">📞 sem telefone</span>
                            )}
                            {assignment.member.email && (
                              <a href={`mailto:${assignment.member.email}`}>✉️ {assignment.member.email}</a>
                            )}
                          </span>
                          {(assignment.swapRequests?.length ?? 0) > 0 && (
                            <span className="member-swap-note">
                              🔁 <strong>Pediu troca</strong>
                              {assignment.swapRequests?.[0]?.message ? (
                                <>
                                  : <q>{assignment.swapRequests[0].message}</q>
                                </>
                              ) : (
                                <em> (sem mensagem)</em>
                              )}
                              {assignment.swapRequests?.[0]?.createdAt && (
                                <em className="swap-date"> · {toShortDate(assignment.swapRequests[0].createdAt!)}</em>
                              )}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="assignment-status">
                        <span className={`status-chip ${assignment.checkedIn ? 'status-ok' : assignment.status === 'CONFIRMED' ? 'status-confirmed' : assignment.status === 'DECLINED' ? 'status-declined' : 'status-pending'}`}>
                          {statusLabel[assignment.status]}
                        </span>
                        {assignment.checkedIn && assignment.checkedInAt && (
                          <small className="status-checked">{toHumanDate(assignment.checkedInAt)}</small>
                        )}
                      </div>

                      <div className="assignment-actions">
                        {/* Resposta assistida: muitos escalados não usam o app. Escala cancelada não pede resposta (a API recusa) */}
                        {activeSchedule.status !== 'CANCELLED' && assignment.status !== 'CONFIRMED' && (
                          <button
                            className="btn-small btn-surface"
                            type="button"
                            disabled={assignmentActionLock.busy}
                            title="Registrar que a pessoa confirmou com a coordenação"
                            onClick={() => void handleRespondFor(assignment, 'confirm')}
                          >
                            Confirmar
                          </button>
                        )}
                        {assignment.status !== 'DECLINED' && (activeSchedule.status !== 'CANCELLED' || assignment.checkedIn) && (
                          <button
                            className="btn-small btn-checkin"
                            type="button"
                            disabled={assignmentActionLock.busy}
                            title={
                              assignment.status === 'PENDING'
                                ? 'Confirma a pessoa e registra a presença'
                                : undefined
                            }
                            onClick={() => void handleCheckIn(assignment)}
                          >
                            {assignment.checkedIn
                              ? 'Desfazer presença'
                              : assignment.status === 'PENDING'
                                ? 'Confirmar e marcar presença'
                                : 'Marcar presença'}
                          </button>
                        )}
                        {activeSchedule.status !== 'CANCELLED' && assignment.status !== 'DECLINED' && !assignment.checkedIn && (
                          <button
                            className="btn-small btn-surface"
                            type="button"
                            disabled={assignmentActionLock.busy}
                            title="Registrar que a pessoa avisou que não pode servir"
                            onClick={() => void handleRespondFor(assignment, 'decline')}
                          >
                            Recusar
                          </button>
                        )}
                        <button
                          className="btn-small btn-surface"
                          type="button"
                          disabled={!!activeTeamLock}
                          title={activeTeamLock ?? 'Escolher outro membro para esta vaga (o atual será removido)'}
                          onClick={() => {
                            setReplaceTarget(assignment);
                            void openAssign(activeSchedule, assignment.communityPastoral?.id || '');
                          }}
                        >
                          🔁 Substituir
                        </button>
                        <button
                          className="btn-small btn-remove"
                          type="button"
                          onClick={() => handleRemoveAssignment(assignment)}
                        >
                          Remover
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              </section>
            </div>
          </div>
        </div>
      )}

      {showAssignModal && activeSchedule && (
        <div className="modal-overlay" {...assignDialog.overlayProps}>
          <div className="modal-content modal-assign" {...assignDialog.dialogProps}>
            <button type="button" aria-label="Fechar" className="modal-close" onClick={closeAssignModal}>×</button>

            <div className="assign-modal-header">
              <h2 {...assignDialog.titleProps}>{replaceTarget ? 'Substituir membro' : 'Preencher vaga'}</h2>
              {replaceTarget && (
                <div className="assign-replace-banner">
                  🔁 Substituindo <strong>{replaceTarget.member.fullName}</strong> — quem você escolher entra no
                  lugar dessa pessoa, com a mesma função ({replaceTarget.role}).
                  {removalWillNotify(replaceTarget) && ' A pessoa será avisada.'}
                  <button type="button" onClick={() => setReplaceTarget(null)}>
                    cancelar substituição
                  </button>
                </div>
              )}
              {!replaceTarget &&
                candidates?.pastorals.find(
                  (p) => p.communityPastoralId === assignmentForm.communityPastoralId,
                )?.scheduleByGroup && (
                  <div className="assign-replace-banner" style={{ background: '#fdf6e9', borderColor: '#f2dcae', color: '#8a6d1b' }}>
                    🎵 Esta pastoral escala por <strong>grupos</strong> — prefira “Escalar grupo” no painel de
                    pastorais. Aqui você adiciona integrantes avulsos.
                  </div>
                )}
              {candidates && (
                <p className="assign-modal-context">
                  {activeSchedule.title} • {toScheduleDate(activeSchedule.date, activeSchedule.startTime, activeSchedule.isStandalone)}
                  {activeSchedule.event.location ? ` • ${activeSchedule.event.location}` : ` • ${candidates.event.community?.name ?? ''}`}
                </p>
              )}
            </div>

            {eligibleLoading && <p className="loading">Carregando candidatos…</p>}

            {!eligibleLoading && !candidates && (
              <p className="no-members-warning">Não foi possível carregar os dados de candidatos.</p>
            )}

            {!eligibleLoading && candidates && (
              <>
                {candidates.hasPastorals && candidates.pastorals.length > 0 && (
                  <div className="assign-pastoral-tabs">
                    {candidates.pastorals.map((pastoral) => {
                      const isFull = pastoral.requiredPeople > 0 && pastoral.assignedCount >= pastoral.requiredPeople;
                      const isActive = assignmentForm.communityPastoralId === pastoral.communityPastoralId;
                      return (
                        <button
                          key={pastoral.communityPastoralId}
                          type="button"
                          className={`assign-pastoral-tab${isActive ? ' active' : ''}${isFull ? ' full' : ''}`}
                          aria-pressed={isActive}
                          onClick={() => handlePastoralSelection(pastoral.communityPastoralId)}
                        >
                          <span className="assign-pastoral-tab-name">{pastoral.name}</span>
                          <span className="assign-pastoral-tab-count">
                            {pastoral.requiredPeople > 0
                              ? `${pastoral.assignedCount}/${pastoral.requiredPeople} vagas`
                              : `${pastoral.assignedCount} escalados`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {assignedMembersForPanel.length > 0 && (
                  <div className="assign-already-strip">
                    <span className="assign-already-label">
                      Já escalados ({assignedMembersForPanel.length})
                    </span>
                    <div className="assign-already-list">
                      {assignedMembersForPanel.map((assignment) => (
                        <div key={assignment.id} className="assign-already-item">
                          <span className="assign-already-member">{assignment.member.fullName}</span>
                          {(() => {
                            if (!assignment.member.spouseId) return null;
                            const together = activeSchedule.assignments.some(
                              (a) => a.member.id === assignment.member.spouseId,
                            );
                            if (together) {
                              return (
                                <span
                                  className="couple-chip"
                                  title={`Casal escalado junto: ${assignment.member.fullName} e ${assignment.member.spouse?.fullName || 'cônjuge'}`}
                                >
                                  💍
                                </span>
                              );
                            }
                            // Alerta apenas se o cônjuge participa da MESMA pastoral
                            const spouseMember = candidates?.members.find(
                              (m) => m.id === assignment.member.spouseId,
                            );
                            const samePastoral = spouseMember?.pastorals?.some(
                              (p) => p.communityPastoralId === assignment.communityPastoral?.id,
                            );
                            if (samePastoral) {
                              const spouseName = assignment.member.spouse?.fullName || 'cônjuge';
                              return (
                                <button
                                  type="button"
                                  className="couple-chip is-warn is-action"
                                  onClick={() => void quickAssignSpouse(assignment)}
                                  title={`Casado(a) com ${spouseName} — clique para escalar o cônjuge nesta escala`}
                                >
                                  💍 Escalar cônjuge: {spouseName.split(' ')[0]}
                                </button>
                              );
                            }
                            return null;
                          })()}
                          <span className="assign-already-role">{assignment.role}</span>
                          <span
                            className={`status-chip ${
                              assignment.checkedIn
                                ? 'status-ok'
                                : assignment.status === 'CONFIRMED'
                                  ? 'status-confirmed'
                                  : assignment.status === 'DECLINED'
                                    ? 'status-declined'
                                    : 'status-pending'
                            }`}
                          >
                            {assignment.checkedIn ? 'Presente' : statusLabel[assignment.status]}
                          </span>
                          <button
                            type="button"
                            className="assignment-assigned-remove"
                            onClick={() => void handleRemoveAssignment(assignment)}
                          >
                            Remover
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="assign-search-row">
                  <input
                    type="text"
                    className="search-input assign-search-input"
                    placeholder="Buscar por nome ou e-mail"
                    aria-label="Buscar membro por nome ou e-mail"
                    value={memberSearch}
                    onChange={(event) => setMemberSearch(event.target.value)}
                  />
                  <div className="candidate-filter-group">
                    <button
                      type="button"
                      className={`assignment-filter ${candidateFilter === 'all' ? 'active' : ''}`}
                      aria-pressed={candidateFilter === 'all'}
                      onClick={() => setCandidateFilter('all')}
                    >
                      Todos ({candidateCounts.all})
                    </button>
                    <button
                      type="button"
                      className={`assignment-filter ${candidateFilter === 'recommended' ? 'active' : ''}`}
                      aria-pressed={candidateFilter === 'recommended'}
                      onClick={() => setCandidateFilter('recommended')}
                    >
                      Prontos ({candidateCounts.recommended})
                    </button>
                    <button
                      type="button"
                      className={`assignment-filter ${candidateFilter === 'attention' ? 'active' : ''}`}
                      aria-pressed={candidateFilter === 'attention'}
                      onClick={() => setCandidateFilter('attention')}
                    >
                      Atenção ({candidateCounts.attention})
                    </button>
                    <button
                      type="button"
                      className={`assignment-filter ${candidateFilter === 'conflict' ? 'active' : ''}`}
                      aria-pressed={candidateFilter === 'conflict'}
                      onClick={() => setCandidateFilter('conflict')}
                    >
                      Conflito ({candidateCounts.conflict})
                    </button>
                  </div>
                  <div className="overview-view-toggle assign-view-toggle" role="group" aria-label="Modo de visualização">
                    <button aria-label="Ver em cartões"
                      type="button"
                      className={assignView === 'cards' ? 'active' : ''}
                      aria-pressed={assignView === 'cards'}
                      onClick={() => changeAssignView('cards')}
                    >
                      ▦
                    </button>
                    <button aria-label="Ver em lista"
                      type="button"
                      className={assignView === 'list' ? 'active' : ''}
                      aria-pressed={assignView === 'list'}
                      onClick={() => changeAssignView('list')}
                    >
                      ☰
                    </button>
                  </div>
                </div>

                {assignView === 'list' ? (
                  <div className="assign-table-wrap">
                    {filteredCandidates.length === 0 ? (
                      <p className="no-assignments">Nenhum candidato encontrado com os filtros atuais.</p>
                    ) : (
                      <table className="assign-table">
                        <thead>
                          <tr>
                            <th>Membro</th>
                            <th>Pastoral</th>
                            <th className="num">Presença</th>
                            <th className="num">Faltas</th>
                            <th className="num">Próximos 30 dias</th>
                            <th className="num">Pontuação</th>
                            <th aria-label="Ação" />
                          </tr>
                        </thead>
                        <tbody>
                          {filteredCandidates.map((member) => {
                            const isExpanded = expandedCandidateId === member.id;
                            return (
                              <React.Fragment key={member.id}>
                                <tr
                                  className={`assign-row level-${member.recommendation.level.toLowerCase()}${isExpanded ? ' is-open' : ''}`}
                                  onClick={() => handleExpandMember(member.id)}
                                >
                                  <td>
                                    <div className="assign-row-member">
                                      <span className="member-avatar candidate-avatar">
                                        {member.fullName.charAt(0).toUpperCase()}
                                      </span>
                                      <span className="assign-row-member-copy">
                                        <strong>
                                          <button
                                            type="button"
                                            className="ui-link-button"
                                            aria-expanded={isExpanded}
                                            onClick={(event) => {
                                              event.stopPropagation();
                                              handleExpandMember(member.id);
                                            }}
                                          >
                                            {member.fullName}
                                          </button>
                                          {spouseInCurrentPastoral(member) && (
                                            <span
                                              title={`Cônjuge: ${member.spouse?.fullName || 'membro'} — também participa desta pastoral`}
                                            >
                                              {' '}
                                              💍
                                            </span>
                                          )}
                                        </strong>
                                        <small>{member.email || member.phone || 'Sem contato'}</small>
                                      </span>
                                    </div>
                                  </td>
                                  <td className="assign-row-pastoral">
                                    {member.pastorals[0]?.name || '—'}
                                    {member.pastorals.length > 1 ? ` +${member.pastorals.length - 1}` : ''}
                                  </td>
                                  <td className="num">{member.history.attendanceRate}%</td>
                                  <td className={`num${member.history.noShowCount > 0 ? ' danger' : ''}`}>
                                    {member.history.noShowCount}
                                  </td>
                                  <td className="num">{member.load.upcoming30DaysCount}</td>
                                  <td className="num">
                                    <span
                                      className={`candidate-level candidate-level-${member.recommendation.level.toLowerCase()}`}
                                    >
                                      {recommendationLabelMap[member.recommendation.level]}
                                    </span>{' '}
                                    <strong>{member.recommendation.score}</strong>
                                  </td>
                                  <td className="assign-row-action">
                                    <button
                                      type="button"
                                      className="btn-small btn-submit"
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        openAssignTarget(member);
                                      }}
                                    >
                                      Selecionar
                                    </button>
                                  </td>
                                </tr>
                                {isExpanded && (
                                  <tr className="assign-row-expand">
                                    <td colSpan={7}>
                                      <p className="candidate-inline-summary">
                                        {member.recommendation.reasons[0] || 'Sem alertas para esta vaga'} •{' '}
                                        {member.availability.summary[0] || 'Disponibilidade não informada'}
                                      </p>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                ) : (
                <div className="candidate-list assign-candidate-list">
                  {filteredCandidates.length === 0 ? (
                    <p className="no-assignments">Nenhum candidato encontrado com os filtros atuais.</p>
                  ) : (
                    filteredCandidates.map((member) => {
                      const isExpanded = expandedCandidateId === member.id;
                      const primaryReason = member.recommendation.reasons[0] || 'Sem alertas para esta vaga';
                      const availabilitySummary = member.availability.summary[0] || 'Disponibilidade não informada';

                      return (
                        <article
                          key={member.id}
                          className={`candidate-card ${isExpanded ? 'selected' : ''} level-${member.recommendation.level.toLowerCase()}`}
                        >
                          <div className="candidate-card-main" onClick={() => handleExpandMember(member.id)}>
                            <span className="member-avatar candidate-avatar">
                              {member.fullName.charAt(0).toUpperCase()}
                            </span>
                            <div className="candidate-content">
                              <div className="candidate-header">
                                <div>
                                  <h4>
                                    <button
                                      type="button"
                                      className="ui-link-button"
                                      aria-expanded={isExpanded}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        handleExpandMember(member.id);
                                      }}
                                    >
                                      {member.fullName}
                                    </button>
                                  </h4>
                                  <p>{member.email || member.phone || 'Sem contato informado'}</p>
                                </div>
                                <div className="candidate-score-block">
                                  <div className="candidate-score-tags">
                                    <span className={`candidate-level candidate-level-${member.recommendation.level.toLowerCase()}`}>
                                      {recommendationLabelMap[member.recommendation.level]}
                                    </span>
                                  </div>
                                  <strong>{member.recommendation.score}</strong>
                                </div>
                              </div>

                              <div className="pastoral-badges candidate-badges">
                                {member.pastorals.length > 0 ? (
                                  member.pastorals.slice(0, isExpanded ? undefined : 2).map((pastoral) => (
                                    <span key={`${member.id}-${pastoral.communityPastoralId}`} className="pastoral-badge candidate-badge">
                                      {pastoral.name}
                                      {pastoral.role ? ` • ${pastoral.role}` : ''}
                                    </span>
                                  ))
                                ) : (
                                  <span className="schedule-progress-pill neutral">Sem pastoral vinculada</span>
                                )}
                                {!isExpanded && member.pastorals.length > 2 && (
                                  <span className="schedule-progress-pill neutral">+{member.pastorals.length - 2}</span>
                                )}
                              </div>

                              <div className="candidate-metrics compact">
                                <span className="status-pill status-confirmed">Presença {member.history.attendanceRate}%</span>
                                <span className={`status-pill ${member.history.noShowCount > 0 ? 'status-declined' : 'status-ok'}`}>
                                  Faltas {member.history.noShowCount}
                                </span>
                                <span className="status-pill status-rate">Próximos 30 dias: {member.load.upcoming30DaysCount}</span>
                                {spouseInCurrentPastoral(member) && (
                                  <span
                                    className="couple-chip"
                                    title={`Cônjuge: ${member.spouse?.fullName || 'membro'} — também participa desta pastoral`}
                                  >
                                    💍 {member.spouse?.fullName?.split(' ')[0] || 'casado(a)'}
                                  </span>
                                )}
                              </div>

                              <p className="candidate-inline-summary">{primaryReason} • {availabilitySummary}</p>

                              {isExpanded && (
                                <div className="candidate-expanded-details">
                                  <div className="candidate-metrics">
                                    <span className="status-pill status-confirmed">Resposta: {member.history.responseRate}%</span>
                                    <span className="status-pill status-rate">Presenças: {member.history.checkedInCount}</span>
                                    <span className="status-pill status-rate">Recusas: {member.history.declinedCount}</span>
                                  </div>

                                  <ul className="candidate-reasons">
                                    {member.recommendation.reasons.slice(0, 3).map((reason) => (
                                      <li key={`${member.id}-${reason}`}>{reason}</li>
                                    ))}
                                  </ul>

                                  {(member.conflicts.overlappingAssignments.length > 0 ||
                                    member.conflicts.sameDayAssignments.length > 0) && (
                                    <div className="candidate-conflicts">
                                      {member.conflicts.overlappingAssignments.slice(0, 2).map((conflict) => (
                                        <div key={conflict.assignmentId} className="candidate-conflict-line">
                                          Conflito de horário: {toShortDate(conflict.date)} • {conflict.title}
                                        </div>
                                      ))}
                                      {member.conflicts.overlappingAssignments.length === 0 &&
                                        member.conflicts.sameDayAssignments.slice(0, 2).map((conflict) => (
                                          <div key={conflict.assignmentId} className="candidate-conflict-line">
                                            Mesmo dia: {toShortDate(conflict.date)} • {conflict.title}
                                          </div>
                                        ))}
                                    </div>
                                  )}

                                  <div className="candidate-history-strip">
                                    {member.history.recent.slice(0, 3).map((item) => (
                                      <span
                                        key={item.assignmentId}
                                        className={`status-pill ${item.outcome === 'CHECKED_IN' ? 'status-ok' : item.outcome === 'DECLINED' ? 'status-pending' : 'status-declined'}`}
                                      >
                                        {historyOutcomeLabelMap[item.outcome]} • {toShortDate(item.date)}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="candidate-card-actions">
                            <button
                              type="button"
                              className="btn-small btn-submit"
                              onClick={(event) => {
                                event.stopPropagation();
                                openAssignTarget(member);
                              }}
                            >
                              Selecionar
                            </button>
                          </div>
                        </article>
                      );
                    })
                  )}
                </div>
                )}

                <div className="assign-modal-footer">
                  <button className="overview-action-button is-secondary" type="button" onClick={closeAssignModal}>
                    Fechar
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {showStandaloneModal && (
        <div className="modal-overlay" {...standaloneDialog.overlayProps}>
          <div className="modal-content" {...standaloneDialog.dialogProps}>
            <ModalCloseButton onClick={closeStandaloneModal} />
            <h2 {...standaloneDialog.titleProps}>Nova escala avulsa (serviço contínuo)</h2>
            <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.9rem', marginTop: '-0.5rem' }}>
              Para serviços sem evento: limpeza, secretaria, plantão do dízimo, adoração…
            </p>
            <form onSubmit={handleCreateStandalone}>
              <div className="form-group">
                <label htmlFor="avulsa-titulo">Título *</label>
                <input
                  id="avulsa-titulo"
                  type="text"
                  required
                  placeholder="Ex.: Limpeza da Igreja"
                  value={standaloneForm.title}
                  onChange={(event) => setStandaloneForm({ ...standaloneForm, title: event.target.value })}
                />
              </div>
              <div className="form-group">
                <label>Comunidade *</label>
                <CommunitySearchSelect
                  value={standaloneForm.communityId}
                  onChange={(id) => setStandaloneForm({ ...standaloneForm, communityId: id })}
                  placeholder="Escolha a comunidade"
                  searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                />
              </div>
              <div className="form-group">
                <label htmlFor="avulsa-data">Dia *</label>
                <DateInput
                  id="avulsa-data"
                  required
                  min={todayIsoDate()}
                  value={standaloneForm.date}
                  onChange={(value) => setStandaloneForm({ ...standaloneForm, date: value })}
                />
              </div>
              <div className="form-row" style={{ display: 'flex', gap: '0.75rem' }}>
                <div className="form-group" style={{ flex: 1 }}>
                  <label htmlFor="avulsa-inicio">Início (HH:MM)</label>
                  <TimeInput
                    id="avulsa-inicio"
                    value={standaloneForm.startTime}
                    onChange={(value) => setStandaloneForm({ ...standaloneForm, startTime: value })}
                  />
                </div>
                <div className="form-group" style={{ flex: 1 }}>
                  <label htmlFor="avulsa-fim">Fim (HH:MM)</label>
                  <TimeInput
                    id="avulsa-fim"
                    value={standaloneForm.endTime}
                    onChange={(value) => setStandaloneForm({ ...standaloneForm, endTime: value })}
                  />
                </div>
              </div>
              {standaloneForm.communityId && (
                <div className="create-slots-panel">
                  <div className="create-slots-header">
                    <strong>Pastorais e vagas</strong>
                    <span>Marque as pastorais que servem nesta escala; o rodízio e o “Preencher vagas” usam essas vagas.</span>
                  </div>
                  {standalonePastoralsLoading ? (
                    <div className="create-slots-empty">Carregando as pastorais da comunidade…</div>
                  ) : standalonePastorals.length > 0 ? (
                    <div className="create-slots-list">
                      {standalonePastorals.map((pastoral) => {
                        const checked = pastoral.id in standaloneSlots;
                        return (
                          <div key={pastoral.id} className="create-slot-row">
                            <label className="create-slot-copy" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(event) => toggleStandalonePastoral(pastoral.id, event.target.checked)}
                                style={{ width: 16, height: 16 }}
                              />
                              <strong>{pastoral.name}</strong>
                            </label>
                            {checked && (
                              <label className="create-slot-input">
                                <span>Vagas</span>
                                <input
                                  type="number"
                                  min="0"
                                  aria-label={`Vagas de ${pastoral.name}`}
                                  value={standaloneSlots[pastoral.id]}
                                  onChange={(event) =>
                                    setStandaloneSlots((prev) => ({
                                      ...prev,
                                      [pastoral.id]: Math.max(0, Number(event.target.value) || 0),
                                    }))
                                  }
                                />
                              </label>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="create-slots-empty">
                      Nenhuma pastoral desta comunidade para escolher. A escala pode ser criada assim mesmo: as pessoas
                      são escaladas pela gestão da escala.
                    </div>
                  )}
                  <small className="create-slots-hint">Use 0 para indicar vagas sem limite.</small>
                </div>
              )}
              <div className="form-group">
                <label htmlFor="avulsa-local">Local</label>
                <RoomSelect
                  id="avulsa-local"
                  communityId={standaloneForm.communityId || undefined}
                  value={standaloneForm.location}
                  onChange={(location) => setStandaloneForm({ ...standaloneForm, location })}
                />
              </div>
              <div className="form-group">
                <label htmlFor="avulsa-descricao">Descrição</label>
                <textarea
                  id="avulsa-descricao"
                  rows={3}
                  value={standaloneForm.description}
                  onChange={(event) => setStandaloneForm({ ...standaloneForm, description: event.target.value })}
                />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeStandaloneModal}>
                  Cancelar
                </button>
                <button type="submit" className="btn-submit" disabled={standaloneSubmitting}>
                  {standaloneSubmitting ? 'Cadastrando…' : 'Cadastrar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {groupPickerPastoralId && activeSchedule && (
        <div className="modal-overlay assign-target-overlay" {...groupPickerDialog.overlayProps}>
          <div className="modal-content assign-target-modal" {...groupPickerDialog.dialogProps}>
            <button type="button" aria-label="Fechar" className="modal-close" onClick={() => setGroupPickerPastoralId(null)}>
              ×
            </button>
            <h2 {...groupPickerDialog.titleProps}>🎵 Escalar grupo</h2>
            <p className="assign-modal-context">
              {candidates?.pastorals.find((p) => p.communityPastoralId === groupPickerPastoralId)?.name ||
                'Pastoral'}{' '}
              • {activeSchedule.title}
            </p>
            {!candidates ? (
              <p className="loading">Carregando grupos…</p>
            ) : (
              (() => {
                const pastoralGroups = (candidates.groups ?? []).filter(
                  (group) => group.communityPastoralId === groupPickerPastoralId,
                );
                if (pastoralGroups.length === 0) {
                  return (
                    <p className="coordinator-no-members">
                      Nenhum grupo cadastrado nesta pastoral. Cadastre os grupos no detalhe da pastoral
                      (aba Pastorais).
                    </p>
                  );
                }
                const progress = detailPastoralProgress.find(
                  (pastoral) => pastoral.communityPastoralId === groupPickerPastoralId,
                );
                const assignedGroups = assignedGroupsFor(groupPickerPastoralId);
                const isFull =
                  !!progress && progress.requiredPeople > 0 && progress.remainingPeople === 0;
                const swapSource = isFull && assignedGroups.length === 1 ? assignedGroups[0] : null;
                return (
                  <>
                    {progress && progress.requiredPeople > 0 && (
                      <p className="group-picker-capacity">
                        {progress.byGroup
                          ? `${assignedGroups.length}/${progress.requiredPeople} vaga(s) de grupo ocupada(s)`
                          : `${progress.assignedCount}/${progress.requiredPeople} vaga(s) ocupada(s)`}
                        {swapSource
                          ? ' — use 🔁 Trocar para substituir o grupo escalado.'
                          : ''}
                      </p>
                    )}
                    <div className="group-picker-list">
                      {pastoralGroups.map((group) => (
                        <div key={group.id} className={`group-picker-row${group.alreadyAssigned ? ' is-assigned' : ''}`}>
                          <div className="group-picker-info">
                            <strong>🎵 {group.name}</strong>
                            <small>
                              {group.membersCount} integrante(s)
                              {group.leaderName ? ` • Líder: ${group.leaderName}` : ''}
                            </small>
                          </div>
                          {group.alreadyAssigned ? (
                            <span className="group-picker-actions">
                              <span className="pastoral-full-tag">✓ Escalado</span>
                              <button
                                type="button"
                                className="btn-small btn-remove"
                                onClick={() => void handleRemoveGroup(group.id, group.name)}
                                title={`Remover o grupo ${group.name} desta escala`}
                              >
                                Remover
                              </button>
                            </span>
                          ) : swapSource ? (
                            <button
                              type="button"
                              className="btn-small btn-submit"
                              disabled={assigningGroupId === group.id || group.membersCount === 0}
                              onClick={() => void handleSwapGroup(group, swapSource)}
                              title={`Substituir ${swapSource.name} por ${group.name}`}
                            >
                              {assigningGroupId === group.id ? 'Trocando…' : '🔁 Trocar'}
                            </button>
                          ) : isFull ? (
                            <button
                              type="button"
                              className="btn-small btn-surface"
                              disabled
                              title="Vagas completas — remova um dos grupos escalados para liberar"
                            >
                              Sem vaga
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn-small btn-submit"
                              disabled={assigningGroupId === group.id || group.membersCount === 0}
                              onClick={() => void handleAssignGroup(group)}
                            >
                              {assigningGroupId === group.id ? 'Escalando…' : 'Escalar grupo'}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                );
              })()
            )}
          </div>
        </div>
      )}

      {assignTarget && activeSchedule && (
        <div className="modal-overlay assign-target-overlay" {...assignTargetDialog.overlayProps}>
          <div className="modal-content assign-target-modal" {...assignTargetDialog.dialogProps}>
            <button type="button" aria-label="Fechar" className="modal-close" onClick={() => setAssignTarget(null)}>
              ×
            </button>
            <h2 {...assignTargetDialog.titleProps}>{replaceTarget ? 'Colocar no lugar' : 'Escalar membro'}</h2>
            <div className="assign-target-member">
              <span className="member-avatar candidate-avatar">
                {assignTarget.fullName.charAt(0).toUpperCase()}
              </span>
              <div>
                <strong>{assignTarget.fullName}</strong>
                <small>{assignTarget.email || assignTarget.phone || 'Sem contato'}</small>
                <small>
                  {candidates?.pastorals.find((p) => p.communityPastoralId === assignmentForm.communityPastoralId)
                    ?.name || 'Pastoral'}{' '}
                  · {activeSchedule.title}
                </small>
              </div>
            </div>

            {(() => {
              const spouse = spouseInCurrentPastoral(assignTarget);
              if (!spouse || replaceTarget) return null;
              const spouseAssigned = activeSchedule.assignments.some((a) => a.member.id === spouse.id);
              const remaining = currentPastoralRemaining();
              if (spouseAssigned) {
                return (
                  <div className="assign-target-note is-ok">
                    💍 Cônjuge de <strong>{spouse.fullName}</strong>, que já está escalado(a) — servirão juntos.
                  </div>
                );
              }
              if (remaining !== null && remaining < 2) {
                return (
                  <div className="assign-target-note is-warn">
                    💍 Cônjuge de <strong>{spouse.fullName}</strong> — só resta {remaining === 1 ? '1 vaga' : 'vaga insuficiente'},
                    então o cônjuge ficará de fora desta escala.
                  </div>
                );
              }
              return (
                <label className="assign-target-note is-choice">
                  <input
                    type="checkbox"
                    checked={assignWithSpouse}
                    onChange={(event) => setAssignWithSpouse(event.target.checked)}
                  />
                  💍 Escalar também o cônjuge (<strong>{spouse.fullName}</strong>) na mesma função — há vagas para os dois
                </label>
              );
            })()}

            <p className="candidate-inline-summary">
              {assignTarget.recommendation.reasons[0] || 'Sem alertas para esta vaga'} •{' '}
              {assignTarget.availability.summary[0] || 'Disponibilidade não informada'}
            </p>

            <div className="form-group">
              <label htmlFor="assign-target-role">Função para esta vaga</label>
              <input
                id="assign-target-role"
                type="text"
                list="assign-target-roles"
                value={assignTargetRole}
                onChange={(event) => setAssignTargetRole(event.target.value)}
                placeholder="Ex.: Leitor, Cantor, Projeção"
                readOnly={Boolean(replaceTarget)}
                aria-describedby={replaceTarget ? 'assign-target-role-hint' : undefined}
                autoFocus
              />
              {replaceTarget && (
                <small id="assign-target-role-hint" className="create-slots-hint">
                  Na substituição a função de quem sai é mantida.
                </small>
              )}
              <datalist id="assign-target-roles">
                {roleSuggestions.map((role) => (
                  <option key={role} value={role} />
                ))}
              </datalist>
            </div>

            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={() => setAssignTarget(null)}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn-submit"
                disabled={assignSubmitting || !assignTargetRole.trim()}
                onClick={() => void confirmAssignTarget()}
              >
                {assignSubmitting
                  ? 'Salvando…'
                  : replaceTarget
                    ? '🔁 Substituir'
                    : assignWithSpouse && spouseInCurrentPastoral(assignTarget)
                      ? '💍 Escalar casal (2)'
                      : 'Escalar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {bulkTarget && activeSchedule && (
        <div className="modal-overlay assign-target-overlay" {...bulkDialog.overlayProps}>
          <div className="modal-content assign-target-modal" {...bulkDialog.dialogProps}>
            <button type="button" aria-label="Fechar" className="modal-close" onClick={() => setBulkTarget(null)} disabled={bulkSubmitting}>
              ×
            </button>
            <h2 {...bulkDialog.titleProps}>Convocar toda a pastoral</h2>
            <p className="candidate-inline-summary">
              Todos os membros ativos de <strong>{bulkTarget.name}</strong> entram em <strong>{activeSchedule.title}</strong>{' '}
              e recebem o aviso para confirmar.
              {bulkTarget.remaining !== null
                ? ` Restam ${bulkTarget.remaining} vaga(s): quem não couber fica de fora.`
                : ' A escala não tem limite de vagas.'}{' '}
              Quem já está escalado, está inativo ou tem conflito de horário é pulado e listado no aviso.
            </p>
            <div className="form-group">
              <label htmlFor="bulk-role">Função de todos nesta escala</label>
              <input
                id="bulk-role"
                type="text"
                list="bulk-roles"
                value={bulkRole}
                onChange={(event) => setBulkRole(event.target.value)}
                placeholder="Ex.: Participante, Catequista"
                autoFocus
              />
              <datalist id="bulk-roles">
                {Array.from(new Set(['Participante', ...roleSuggestions])).map((role) => (
                  <option key={role} value={role} />
                ))}
              </datalist>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={() => setBulkTarget(null)} disabled={bulkSubmitting}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn-submit"
                disabled={bulkSubmitting || !bulkRole.trim()}
                onClick={() => void confirmBulkAssign()}
              >
                {bulkSubmitting ? 'Convocando…' : '👥 Convocar todos'}
              </button>
            </div>
          </div>
        </div>
      )}

      {slotsEdit && (
        <div className="modal-overlay" {...slotsDialog.overlayProps}>
          <div className="modal-content" {...slotsDialog.dialogProps} style={{ maxWidth: 480 }}>
            <button type="button" aria-label="Fechar" className="modal-close" onClick={() => setSlotsEdit(null)}>
              ×
            </button>
            <h2 {...slotsDialog.titleProps}>Editar vagas por pastoral</h2>
            <p style={{ color: '#52606d', fontSize: '0.9rem', margin: '0.25rem 0 1rem' }}>
              As vagas valem só para esta escala. O gerador de rodízio usa esses números para sugerir membros.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
              {slotsEdit.items.map((item, index) => (
                <label
                  key={item.communityPastoralId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    border: '1px solid #e2e8f0',
                    borderRadius: 10,
                    padding: '0.55rem 0.8rem',
                    margin: 0,
                  }}
                >
                  <span style={{ fontWeight: 600, color: '#17324d' }}>{item.name}</span>
                  <input
                    type="number"
                    min={0}
                    aria-label={`Vagas de ${item.name}`}
                    value={item.requiredPeople}
                    onChange={(event) =>
                      setSlotsEdit((prev) =>
                        prev
                          ? {
                              ...prev,
                              items: prev.items.map((entry, entryIndex) =>
                                entryIndex === index
                                  ? { ...entry, requiredPeople: Math.max(0, Number(event.target.value || 0)) }
                                  : entry,
                              ),
                            }
                          : prev,
                      )
                    }
                    style={{ width: 80, padding: '6px 8px', textAlign: 'center' }}
                  />
                </label>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={() => setSlotsEdit(null)}>
                Cancelar
              </button>
              <button type="button" className="btn-submit" disabled={slotsSaving} onClick={handleSaveSlots}>
                {slotsSaving ? 'Salvando…' : 'Salvar vagas'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showRotationModal && (
        <div className="modal-overlay" {...rotationDialog.overlayProps}>
          <div className="modal-content modal-large" {...rotationDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowRotationModal(false)} />
            <h2 {...rotationDialog.titleProps}>Gerador de rodízio</h2>
            <p style={{ color: '#666', fontSize: '0.9rem', marginTop: '-0.5rem' }}>
              Sugere automaticamente os membros para as escalas abertas, equilibrando a carga entre eles.
              Gere a prévia, revise e publique — as atribuições entram como pendentes de confirmação.
            </p>

            <div style={{ maxHeight: 180, overflowY: 'auto', border: '1px solid #eee', borderRadius: 8, padding: '0.6rem', marginBottom: '1rem' }}>
              {schedules.filter((schedule) => isRotationEligible(schedule) || rotationSelection.includes(schedule.id)).length === 0 && (
                <p style={{ color: 'var(--parish-text-muted)' }}>Nenhuma escala aberta futura para gerar rodízio.</p>
              )}
              {schedules
                // Elegíveis + a escala focada (ex.: aberta via "Preencher automático")
                .filter((schedule) => isRotationEligible(schedule) || rotationSelection.includes(schedule.id))
                .map((schedule) => (
                  <label key={schedule.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.25rem 0' }}>
                    <input
                      type="checkbox"
                      checked={rotationSelection.includes(schedule.id)}
                      onChange={() => toggleRotationSchedule(schedule.id)}
                    />
                    <span>
                      <strong>{schedule.title}</strong> — {toScheduleDate(schedule.date, schedule.startTime, schedule.isStandalone)}
                      {schedule.isStandalone ? ' · serviço contínuo' : ''}
                    </span>
                  </label>
                ))}
            </div>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                margin: '0 0 1rem',
                cursor: 'pointer',
                fontSize: '0.9rem',
                fontWeight: 600,
                color: '#33475b',
              }}
            >
              <input
                type="checkbox"
                checked={rotationCouples}
                onChange={(event) => {
                  setRotationCouples(event.target.checked);
                  setRotationPreview(null);
                }}
                style={{ width: 16, height: 16 }}
              />
              💍 Escalar casais juntos (nas pastorais com a regra ativa)
            </label>

            {rotationPreview && (
              <div style={{ marginBottom: '1rem' }}>
                <h3 style={{ margin: '0 0 0.5rem 0', fontSize: '1.05rem', color: '#2c3e50' }}>Prévia do rodízio</h3>
                {rotationPreview.preview.map((item) => (
                  <div key={item.scheduleId} style={{ border: '1px solid #eee', borderRadius: 8, padding: '0.6rem 0.8rem', marginBottom: '0.5rem' }}>
                    <strong>{item.title}</strong> —{' '}
                    {(() => {
                      // A prévia não diz a origem da escala; a lista já carregada diz
                      const source = schedules.find((schedule) => schedule.id === item.scheduleId);
                      return toScheduleDate(item.date, source?.startTime, source?.isStandalone);
                    })()}
                    {(item.pastorals?.length ?? 0) > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', margin: '0.45rem 0 0.2rem' }}>
                        {item.pastorals!.map((pastoral) => (
                          <label
                            key={pastoral.communityPastoralId}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              fontSize: '0.82rem',
                              color: '#52606d',
                              background: '#f5f7fa',
                              border: '1px solid #e2e8f0',
                              borderRadius: 8,
                              padding: '0.28rem 0.55rem',
                              margin: 0,
                            }}
                          >
                            {pastoral.name} · vagas
                            <input
                              type="number"
                              min={0}
                              aria-label={`Vagas de ${pastoral.name} em ${item.title}`}
                              value={
                                rotationSlots[item.scheduleId]?.[pastoral.communityPastoralId] ??
                                pastoral.requiredPeople
                              }
                              onChange={(event) =>
                                setRotationSlot(
                                  item.scheduleId,
                                  pastoral.communityPastoralId,
                                  Number(event.target.value || 0),
                                )
                              }
                              style={{ width: 58, padding: '2px 6px', textAlign: 'center' }}
                            />
                          </label>
                        ))}
                        <span style={{ fontSize: '0.75rem', color: 'var(--parish-text-muted)', alignSelf: 'center' }}>
                          Ajustou? Clique em “Gerar prévia” de novo — ao publicar, as vagas são salvas na escala.
                        </span>
                      </div>
                    )}
                    {item.suggestions.length > 0 ? (
                      <ul style={{ margin: '0.35rem 0 0 1rem', padding: 0 }}>
                        {item.suggestions.map((suggestion, index) => {
                          const coupleName = coupleIn(
                            suggestion.spouseId,
                            item.suggestions,
                            (s2) => s2.memberId,
                            (s2) => s2.memberName,
                          );
                          return (
                            <li key={index} style={{ fontSize: '0.9rem', color: '#444' }}>
                              {suggestion.memberName} — {suggestion.role}
                              {coupleName && (
                                <span className="couple-chip" title={`Casal escalado junto: ${suggestion.memberName} e ${coupleName}`}>
                                  💍 casal
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    ) : item.allFilled ? (
                      <p style={{ margin: '0.35rem 0 0 0', color: '#2e9d62', fontSize: '0.9rem' }}>
                        ✓ Todas as vagas desta escala já estão preenchidas — nada a completar.
                      </p>
                    ) : item.noPastorals ? (
                      <p style={{ margin: '0.35rem 0 0 0', color: '#b26a00', fontSize: '0.9rem' }}>
                        ⚠️ Sem pastorais vinculadas a esta escala.
                      </p>
                    ) : item.noSlots ? (
                      <p style={{ margin: '0.35rem 0 0 0', color: '#b26a00', fontSize: '0.9rem' }}>
                        ⚠️ As pastorais desta escala estão com <strong>0 vagas</strong> — o rodízio não tem o que
                        preencher. Defina as vagas acima e clique em “Gerar prévia” de novo.
                      </p>
                    ) : (
                      <p style={{ margin: '0.35rem 0 0 0', color: 'var(--parish-text-muted)', fontSize: '0.9rem' }}>
                        Sem candidatos elegíveis para as vagas desta escala.
                      </p>
                    )}
                    {item.gaps.length > 0 && (
                      <p style={{ margin: '0.35rem 0 0 0', color: '#b26a00', fontSize: '0.88rem' }}>
                        ⚠️ Vagas sem candidato: {item.gaps.map((gap) => `${gap.role} (${gap.missing})`).join(', ')}
                      </p>
                    )}
                    {(item.coupleWarnings?.length ?? 0) > 0 &&
                      item.coupleWarnings!.map((warning, warningIndex) => (
                        <p
                          key={warningIndex}
                          style={{ margin: '0.35rem 0 0 0', color: '#a96a0d', fontSize: '0.88rem' }}
                        >
                          💍 {warning} — abra a gestão para escalar o cônjuge (ou aumente as vagas).
                        </p>
                      ))}
                    {(item.groupWarnings?.length ?? 0) > 0 &&
                      item.groupWarnings!.map((warning, warningIndex) => (
                        <p
                          key={`g-${warningIndex}`}
                          style={{ margin: '0.35rem 0 0 0', color: '#a96a0d', fontSize: '0.88rem' }}
                        >
                          🎵 {warning}.
                        </p>
                      ))}
                  </div>
                ))}
              </div>
            )}

            {rotationPreview && rotationPreviewStale && (
              <p role="status" style={{ margin: '0 0 0.75rem', color: 'var(--parish-warning-ink)', fontSize: '0.88rem', fontWeight: 600 }}>
                As vagas mudaram depois da prévia. Clique em “Gerar prévia” de novo para conferir os nomes antes de
                publicar.
              </p>
            )}
            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={() => setShowRotationModal(false)}>
                Fechar
              </button>
              <button
                type="button"
                className="overview-action-button is-secondary"
                disabled={rotationLoading || rotationSelection.length === 0}
                onClick={() => void handleGenerateRotation(true)}
              >
                {rotationLoading ? 'Gerando…' : 'Gerar prévia'}
              </button>
              <button
                type="button"
                className="btn-submit"
                disabled={
                  rotationLoading ||
                  !rotationPreview ||
                  rotationPreviewStale ||
                  rotationPreview.preview.every((item) => item.suggestions.length === 0)
                }
                onClick={() => void handleGenerateRotation(false)}
              >
                Publicar atribuições
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SchedulesPage;

