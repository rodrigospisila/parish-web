import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import TitleIcon from '../../components/TitleIcon';
import RoomSelect from '../../components/RoomSelect';
import { DateInput, TimeInput } from '../../components/DateInput';
import MemberPickerSelect from '../../components/team/MemberPickerSelect';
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
} from '../../components/ui';
import { planFeaturePath } from '../../services/planErrors';
import api, { getErrorMessage } from '../../services/api';
import { notify } from '../../services/notification.service';
import { useAuth, type User } from '../../contexts/AuthContext';
import { scopeCommunityIdOf } from '../../utils/userScope';
import './ModulePages.css';
import './CatechesisPage.css';

/**
 * Pastoral da Catequese: campo `isCatechesis` da pastoral global (mesma regra
 * do backend). Servidor antigo sem o campo: o nome contém "catequ".
 */
type CatechesisPastoralLike = {
  name?: string | null;
  isCatechesis?: boolean | null;
  globalPastoral?: { name?: string | null; isCatechesis?: boolean | null } | null;
};
const isCatechesisPastoral = (pastoral: CatechesisPastoralLike | null | undefined): boolean => {
  if (!pastoral) return false;
  const flag = pastoral.globalPastoral?.isCatechesis ?? pastoral.isCatechesis;
  if (typeof flag === 'boolean') return flag;
  return /catequ/i.test(pastoral.globalPastoral?.name ?? pastoral.name ?? '');
};
/** Vínculo de coordenação (servidor antigo, sem coordinatedPastoralIds) */
const COORDINATOR_MEMBERSHIP_ROLE = /^(coordinator|coordenador)$/i;

/**
 * Comunidades em que o COORDENADOR DE PASTORAL coordena a Catequese, pelo que
 * a sessão já sabe (coordinatedPastoralIds do backend novo; no antigo, o papel
 * do vínculo). Coordenar outra pastoral não dá gestão da catequese.
 */
function sessionCatechesisCoordCommunities(user: User | null | undefined): Set<string> {
  const ids = new Set<string>();
  if (user?.role !== 'PASTORAL_COORDINATOR') return ids;
  const coordinated = Array.isArray(user.coordinatedPastoralIds) ? new Set(user.coordinatedPastoralIds) : null;
  for (const pastoral of user.pastorals ?? []) {
    const isCoordination = coordinated ? coordinated.has(pastoral.id) : COORDINATOR_MEMBERSHIP_ROLE.test(pastoral.role ?? '');
    if (isCoordination && isCatechesisPastoral(pastoral as CatechesisPastoralLike) && pastoral.communityId) {
      ids.add(pastoral.communityId);
    }
  }
  return ids;
}

interface Stage {
  id: string;
  name: string;
  description?: string | null;
  ordering: number;
  sacramentType?: string | null;
  /** Cor do "tempo" (hex), exibida em cards e listas */
  color?: string | null;
}

/** Paleta sugerida para as etapas (a planilha da paróquia usa cores por tempo) */
const STAGE_COLORS = ['#eab308', '#3b82f6', '#10b981', '#8b5cf6', '#f97316', '#0ea5e9', '#dc2626', '#64748b'];
/** Nome de cada cor da paleta (lido pelo leitor de tela no lugar do código) */
const STAGE_COLOR_NAMES: Record<string, string> = {
  '#eab308': 'Amarelo',
  '#3b82f6': 'Azul',
  '#10b981': 'Verde',
  '#8b5cf6': 'Roxo',
  '#f97316': 'Laranja',
  '#0ea5e9': 'Azul-claro',
  '#dc2626': 'Vermelho',
  '#64748b': 'Cinza',
};

/** Dia civil de Brasília (aaaa-mm-dd) de um instante ISO — as janelas de
 * inscrição são gravadas ancoradas em -03:00 (o fim é 23:59 de Brasília, que
 * em UTC já é o dia seguinte). */
const brasiliaDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

/** Mensagem de chamada salva: diz quantas famílias receberam o aviso de falta (só encontro de hoje avisa). */
const absenceNoticeMessage = (saved: string, notified: number) =>
  notified > 0
    ? `${saved} ${notified === 1 ? '1 família foi avisada' : `${notified} famílias foram avisadas`} da falta.`
    : saved;

/** Formas de pagamento oferecidas no registro da taxa */
const PAYMENT_METHODS = ['Dinheiro', 'Pix', 'Cartão', 'Transferência', 'Outro'];

interface CatechesisClass {
  id: string;
  name: string;
  year: number;
  weekday?: number | null;
  time?: string | null;
  room?: string | null;
  status?: string;
  stage: { name: string; sacramentType?: string | null; color?: string | null };
  communityId?: string;
  community: { name: string };
  _count: { enrollments: number; sessions: number };
  /** Limite de vagas (null = sem limite) */
  capacity?: number | null;
  /** Ocupação = matriculados ativos + inscrições aguardando aprovação */
  occupied?: number;
  openSpots?: number | null;
  isFull?: boolean;
  /** Matrículas concluídas — 0 efetivos + N concluídos = turma "Concluída" */
  completedCount?: number;
  /** Inscrições online: chave geral + janela opcional */
  enrollmentOpen?: boolean;
  enrollmentOpensAt?: string | null;
  enrollmentClosesAt?: string | null;
  /** Turma cheia: fila de espera ou bloqueio */
  fullBehavior?: 'WAITLIST' | 'BLOCK';
  /** Pendências acionáveis: inscrições aguardando/fila e docs para conferir */
  pendingApprovalCount?: number;
  docsToReviewCount?: number;
  /** Comunidade sem o plano (PLAN_ENFORCEMENT=on): a turma aparece com o
   * cadeado e o detalhe responde 403 PLAN_REQUIRED */
  planLocked?: boolean;
}

/** Padrão da janela de inscrições por ano (comunidade, opcionalmente etapa). */
interface EnrollmentPreset {
  id: string;
  year: number;
  communityId: string;
  stageId?: string | null;
  scopeKey: string;
  stage?: { id: string; name: string } | null;
  enrollmentOpen?: boolean | null;
  enrollmentOpensAt?: string | null;
  enrollmentClosesAt?: string | null;
  fullBehavior?: 'WAITLIST' | 'BLOCK' | null;
  capacity?: number | null;
}

const presetSummary = (preset: EnrollmentPreset): string => {
  const parts: string[] = [];
  if (preset.enrollmentOpen === true) parts.push('inscrições abertas');
  if (preset.enrollmentOpen === false) parts.push('inscrições fechadas');
  const fmt = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  if (preset.enrollmentOpensAt && preset.enrollmentClosesAt) parts.push(`de ${fmt(preset.enrollmentOpensAt)} a ${fmt(preset.enrollmentClosesAt)}`);
  else if (preset.enrollmentOpensAt) parts.push(`abrem em ${fmt(preset.enrollmentOpensAt)}`);
  else if (preset.enrollmentClosesAt) parts.push(`encerram em ${fmt(preset.enrollmentClosesAt)}`);
  if (preset.fullBehavior === 'WAITLIST') parts.push('turma cheia: fila de espera');
  if (preset.fullBehavior === 'BLOCK') parts.push('turma cheia: bloqueio');
  if (preset.capacity) parts.push(`${preset.capacity} vagas`);
  return parts.length ? parts.join(' · ') : 'sem campos definidos';
};

/** Total de pendências acionáveis da turma (badge/filtro da lista). */
const classAttention = (klass: CatechesisClass): number =>
  (klass.pendingApprovalCount ?? 0) + (klass.docsToReviewCount ?? 0);

/** Inscrições online desta turma estão abertas agora? (espelha o backend) */
const enrollmentWindowOpen = (klass: CatechesisClass): boolean => {
  if (klass.enrollmentOpen === false) return false;
  const now = Date.now();
  if (klass.enrollmentOpensAt && now < new Date(klass.enrollmentOpensAt).getTime()) return false;
  if (klass.enrollmentClosesAt && now > new Date(klass.enrollmentClosesAt).getTime()) return false;
  return true;
};

/** Badge do estado das inscrições na lista/cards — nada em turma concluída
 * (ruído histórico) e "abrem em DD/MM" quando a janela é futura. */
const enrollmentBadge = (klass: CatechesisClass): { label: string; title: string } | null => {
  const concluded = (klass.occupied ?? klass._count.enrollments) === 0 && (klass.completedCount ?? 0) > 0;
  if (concluded || enrollmentWindowOpen(klass)) return null;
  if (klass.enrollmentOpen !== false && klass.enrollmentOpensAt && Date.now() < new Date(klass.enrollmentOpensAt).getTime()) {
    const opens = new Date(klass.enrollmentOpensAt).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      timeZone: 'America/Sao_Paulo',
    });
    return { label: `inscrições abrem ${opens}`, title: 'A turma aparece na inscrição do app a partir dessa data' };
  }
  return { label: 'inscrições fechadas', title: 'A turma não aparece na inscrição do app — reabra em Editar turma' };
};

interface ClassReport {
  catechists: Array<{ memberId: string; fullName: string; role: string }>;
  total: number;
  active: number;
  dropouts: number;
  completed: number;
  pending: number;
  /** Fila de espera (turma cheia) — aceite abre +1 vaga */
  waitlisted?: number;
  students: Array<{
    enrollmentId: string;
    member: { id: string; fullName: string };
    status: string;
    /** DROPPED_OUT que nunca foi matrícula (cancelada ainda pendente/na fila); fora de total e dropouts */
    cancelledBeforeApproval?: boolean;
    pendingDocuments?: string | null;
    rejectionReason?: string | null;
    /** Fila de espera: posição por ordem de entrada (1 = próximo) */
    waitlistPosition?: number | null;
    /** Catecumenato: ainda não batizado — 1 ano de catequese antes do Batismo */
    unbaptized?: boolean;
    baptismSince?: string | null;
    baptismReady?: boolean;
    contact?: { name: string | null; phone: string | null } | null;
    submittedDocs: number;
    docsCount: number;
    attendanceRate: number | null;
    sessions: number;
    /** Mensagens da família ainda não lidas pela equipe (Onda 4) */
    unreadMessages?: number;
    /** Uso de imagem: true autorizado, false negado, null/ausente = não respondido */
    imageConsent?: boolean | null;
    /** Termo LGPD do responsável: null = pendente; canal APP (aceite no app) ou PAPER */
    guardianConsentAt?: string | null;
    guardianConsentChannel?: 'APP' | 'PAPER' | string | null;
  }>;
}

interface ChatMessage {
  id: string;
  body: string;
  fromTeam: boolean;
  authorName: string;
  mine: boolean;
  createdAt: string;
  readAt?: string | null;
  /** Notificação criada para o outro lado (tick duplo; azul quando readAt) */
  deliveredAt?: string | null;
}

interface ChatThread {
  enrollmentId: string;
  isTeam: boolean;
  student: string;
  className: string;
  canWrite: boolean;
  messages: ChatMessage[];
}

interface AttendanceGridMark {
  sessionId: string;
  enrollmentId: string;
  present: boolean;
  late: boolean;
  justified: boolean;
  hasCertificate: boolean;
}

interface AttendanceGridData {
  classId: string;
  sessions: Array<{ id: string; date: string; topic?: string | null }>;
  students: Array<{ enrollmentId: string; status: string; member: { id: string; fullName: string } }>;
  marks: AttendanceGridMark[];
}

/** Estado de uma célula da folha ('empty' = sem chamada). */
type GridCellState = 'present' | 'late' | 'absent' | 'justified' | 'empty';

interface EnrollmentDocument {
  id: string;
  kind: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: 'SUBMITTED' | 'VERIFIED' | 'REJECTED';
  /** Declaração sem arquivo: não tem o documento / batismo de outra denominação */
  declaration?: 'NOT_HAVE' | 'OTHER_DENOMINATION' | null;
  denomination?: string | null;
  /** Conferência automática (IA) — apoio, a decisão é da equipe */
  autoCheckStatus?: 'MATCH' | 'MISMATCH' | 'UNREADABLE' | 'SKIPPED' | null;
  autoCheckNotes?: string | null;
  /** O que foi LIDO do documento — base do "corrigir cadastro" */
  extractedName?: string | null;
  extractedBirthDate?: string | null;
  /** O binário ainda está armazenado? (aceitos ficam; recusados/antigos não) */
  hasFile?: boolean;
  reviewNotes?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
}

interface DocRequirement {
  id?: string | null;
  kind: string;
  required: boolean;
  allowNotHave: boolean;
  allowOtherDenomination: boolean;
  isDefault?: boolean;
}

interface RenewalTargetClass {
  id: string;
  name: string;
  year: number;
  weekday?: number | null;
  time?: string | null;
  room?: string | null;
  capacity: number | null;
  /** Vagas reais: ativos + aguardando aprovação (mesmo número que a matrícula confere) */
  occupied: number;
  openSpots: number | null;
  isFull: boolean;
}

interface RenewalPreview {
  classId: string;
  stage: { id: string; name: string; color?: string | null };
  nextStage: { id: string; name: string; sacramentType?: string | null; color?: string | null } | null;
  targetClasses: RenewalTargetClass[];
  students: Array<{
    enrollmentId: string;
    member: { id: string; fullName: string };
    eligible: boolean;
    /** Catecúmeno em preparação para o Batismo (sem certidão a cobrar) */
    unbaptized?: boolean;
    missingDocuments: string | null;
    /** Já realocado: matrícula efetiva em outra turma (progresso da virada);
     * de outra paróquia vem sem nome (LGPD) — só outsideParish */
    alreadyEnrolledIn?: { classId?: string; className?: string; year?: number; status: string; outsideParish?: boolean } | null;
  }>;
}

interface YearEndRow {
  classId: string;
  name: string;
  year: number;
  stage: { id: string; name: string; color?: string | null; ordering: number; sacramentType?: string | null };
  active: number;
  completed: number;
  relocated: number;
  toRelocate: number;
  /** A sucessora (mesma etapa, ano seguinte) já foi criada? */
  hasNextYearClass?: boolean;
}

interface Community {
  id: string;
  name: string;
}

interface Assessment {
  id: string;
  period: string;
  rating?: string | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

interface ClassFee {
  id: string;
  description: string;
  amount: number;
  dueDate?: string | null;
  collected: number;
  othersCollected: number;
  othersCount: number;
  paidCount: number;
  waivedCount: number;
  pendingCount: number;
  students: Array<{
    enrollmentId: string;
    fullName: string;
    status: 'PAID' | 'WAIVED' | 'PENDING';
    amount: number | null;
    method: string | null;
    paidAt: string | null;
    paymentId: string | null;
  }>;
}

interface CommunityOverviewRow {
  classId: string;
  name: string;
  stage: string;
  active: number;
  pendingApproval: number;
  documentsToReview: number;
  /** Mensagens da familia ainda nao lidas pela equipe */
  unreadFamilyMessages?: number;
  pendingDocumentsCount: number;
  pastSessionsWithoutAttendance: number;
  feesPendingCount: number;
}

interface SentNotice {
  title: string;
  body: string;
  sentAt: string;
  kind: string;
}

interface DioceseOverview {
  dioceseId: string;
  parishes: Array<{
    parishId: string;
    parishName: string;
    stages: Array<{
      stageId: string;
      stageName: string;
      ordering: number;
      sacramentType?: string | null;
      classes: number;
      active: number;
      pending: number;
      completed: number;
    }>;
    totals: { classes: number; active: number; pending: number; completed: number };
  }>;
  totals: { parishes: number; classes: number; active: number; pending: number; completed: number };
}

const RATING_LABELS: Record<string, string> = {
  EXCELLENT: 'Ótimo',
  GOOD: 'Bom',
  REGULAR: 'Regular',
  NEEDS_ATTENTION: 'Precisa de atenção',
};

const money = (value: number) => `R$ ${value.toFixed(2).replace('.', ',')}`;

/** Com responseType 'blob' o erro do backend também vem como Blob — recupera a mensagem real. */
const blobErrorMessage = async (error: any, fallback: string): Promise<string> => {
  try {
    if (error?.response?.data instanceof Blob) {
      const parsed = JSON.parse(await error.response.data.text());
      if (parsed?.message) {
        return Array.isArray(parsed.message) ? parsed.message.join(', ') : parsed.message;
      }
    }
  } catch {
    // corpo não-JSON — segue para o genérico
  }
  return getErrorMessage(error, fallback);
};

/** Domingo de Páscoa (algoritmo de Meeus/Butcher), em UTC. */
const easterSunday = (year: number): Date => {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
};

const holidayCache = new Map<number, Map<string, string>>();

/** Feriados nacionais do Brasil + datas litúrgicas móveis do ano. */
const nationalHolidays = (year: number): Map<string, string> => {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const map = new Map<string, string>();
  const fixed = (month: number, day: number, label: string) =>
    map.set(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, label);
  fixed(1, 1, 'Confraternização Universal');
  fixed(4, 21, 'Tiradentes');
  fixed(5, 1, 'Dia do Trabalho');
  fixed(9, 7, 'Independência do Brasil');
  fixed(10, 12, 'Nossa Senhora Aparecida');
  fixed(11, 2, 'Finados');
  fixed(11, 15, 'Proclamação da República');
  fixed(11, 20, 'Consciência Negra');
  fixed(12, 25, 'Natal');
  const easter = easterSunday(year);
  const offset = (days: number) => {
    const date = new Date(easter);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  map.set(offset(-48), 'Carnaval (segunda)');
  map.set(offset(-47), 'Carnaval (terça)');
  map.set(offset(-2), 'Sexta-feira Santa');
  map.set(offset(0), 'Páscoa');
  map.set(offset(60), 'Corpus Christi');
  holidayCache.set(year, map);
  return map;
};

const holidayLabel = (isoDate: string): string | null =>
  nationalHolidays(Number(isoDate.slice(0, 4))).get(isoDate) ?? null;

interface Member {
  id: string;
  fullName: string;
}

interface SessionSummary {
  id: string;
  date: string;
  topic?: string | null;
  marked: number;
  present: number;
  late: number;
}

const STATUS_BADGE: Record<string, string> = {
  ACTIVE: 'cate-badge--active',
  COMPLETED: 'cate-badge--done',
  PENDING_APPROVAL: 'cate-badge--waiting',
  WAITLISTED: 'cate-badge--waiting',
  DROPPED_OUT: 'cate-badge--out',
  REJECTED: 'cate-badge--out',
  TRANSFERRED: 'cate-badge--moved',
};

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

const SACRAMENT_LABELS: Record<string, string> = {
  BAPTISM: 'Batismo',
  FIRST_COMMUNION: 'Primeira Eucaristia',
  CONFIRMATION: 'Crisma',
  MARRIAGE: 'Matrimônio',
  HOLY_ORDERS: 'Ordem',
  ANOINTING_OF_THE_SICK: 'Unção dos Enfermos',
};

const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

const ENROLLMENT_STATUS: Record<string, { label: string; color: string }> = {
  ACTIVE: { label: 'Ativo', color: 'blue' },
  COMPLETED: { label: 'Concluído', color: 'green' },
  DROPPED_OUT: { label: 'Desistente', color: 'red' },
  TRANSFERRED: { label: 'Transferido', color: 'gray' },
  PENDING_APPROVAL: { label: 'Aguardando aprovação', color: 'yellow' },
  WAITLISTED: { label: 'Fila de espera', color: 'yellow' },
  REJECTED: { label: 'Inscrição recusada', color: 'red' },
};

// Visão padrão da tabela de catequizandos: quem está NA turma hoje — ativos,
// concluídos e inscrições aguardando aprovação (estas pedem ação da equipe).
// Transferidos/não aprovados/desistentes só em "Todas".
const CURRENT_ENROLLMENT_STATUSES = ['ACTIVE', 'COMPLETED', 'PENDING_APPROVAL', 'WAITLISTED'];

// Mensagem nova só conta onde há o botão "Conversa" (as mesmas situações acima);
// recusada, desistente ou transferida não abre a conversa e prenderia o aviso.
const hasUnreadChat = (s: { status: string; unreadMessages?: number }) =>
  (s.unreadMessages ?? 0) > 0 && CURRENT_ENROLLMENT_STATUSES.includes(s.status);

/**
 * Opção da paróquia "Conferência de documentos por IA" (padrão desligada).
 * Ligada, a IA só lê os documentos das famílias que autorizarem no app. Quem
 * tem escopo amplo (diocese/plataforma) escolhe a paróquia por uma comunidade dela.
 */
const AiDocCheckSetting: React.FC<{ wideScope: boolean; hasOwnParish: boolean }> = ({ wideScope, hasOwnParish }) => {
  const [otherParish, setOtherParish] = useState<{ id: string; name: string; communityId: string } | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const saveLock = useSubmitLock();
  const latestLoad = useLatestRequest();
  const parishId = otherParish?.id;
  const canLoad = !wideScope || hasOwnParish || !!parishId;

  useEffect(() => {
    const isLatest = latestLoad();
    setEnabled(null);
    setLoadError(null);
    if (!canLoad) return;
    api
      .get('/catechesis/settings/ai-doc-check', { params: parishId ? { parishId } : undefined })
      .then(({ data }) => {
        if (isLatest()) setEnabled(!!data?.enabled);
      })
      .catch((error) => {
        if (isLatest()) setLoadError(getErrorMessage(error, 'Não foi possível carregar a opção da paróquia'));
      });
  }, [parishId, canLoad, reloadKey, latestLoad]);

  const toggle = async () => {
    if (enabled === null) return;
    const next = !enabled;
    if (next) {
      const ok = await confirmAction({
        title: 'Ligar a conferência de documentos por IA?',
        text:
          'Os documentos enviados pelas famílias que autorizarem passam a ser lidos por inteligência artificial ' +
          '(Anthropic, Estados Unidos) só para conferir nome e data. A decisão continua sendo da equipe. ' +
          'Dá para desligar a qualquer momento.',
        confirmLabel: 'Ligar',
      });
      if (!ok) return;
    }
    await saveLock.run(async () => {
      try {
        const { data } = await api.patch('/catechesis/settings/ai-doc-check', {
          enabled: next,
          ...(parishId ? { parishId } : {}),
        });
        setEnabled(!!data?.enabled);
        notify.success(
          data?.enabled
            ? 'Conferência por IA ligada nesta paróquia.'
            : 'Conferência por IA desligada — os documentos passam a ser conferidos só pela equipe.',
        );
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar a opção'));
      }
    });
  };

  return (
    <section className="cate-ai-setting" aria-labelledby="cate-ai-setting-titulo">
      <h3 id="cate-ai-setting-titulo" className="cate-ai-setting__title">Conferência de documentos por IA</h3>
      <p className="cate-ai-setting__text">
        Quando ligada, os documentos enviados pelas famílias que <strong>autorizarem</strong> são lidos por inteligência
        artificial (Anthropic, Estados Unidos) só para conferir nome e data. A decisão continua sendo da equipe. Sem a
        opção ligada (ou sem a autorização da família), a equipe confere os documentos manualmente.
      </p>
      {wideScope && (
        <div className="cate-ai-setting__picker">
          <label htmlFor="ia-paroquia-comunidade">
            Paróquia (busque uma comunidade dela){hasOwnParish ? ' — sem escolha, vale a sua paróquia' : ''}
          </label>
          <CommunitySearchSelect
            id="ia-paroquia-comunidade"
            value={otherParish?.communityId ?? ''}
            placeholder="Escolha a comunidade"
            searchPlaceholder="Buscar comunidade pelo nome ou cidade"
            onChange={(id, community) =>
              setOtherParish(
                id && community?.parish ? { id: community.parish.id, name: community.parish.name, communityId: id } : null,
              )
            }
          />
        </div>
      )}
      {!canLoad ? (
        <p className="cate-ai-setting__text">Escolha uma comunidade para ver a opção da paróquia dela.</p>
      ) : loadError ? (
        <ErrorState compact message={loadError} onRetry={() => setReloadKey((key) => key + 1)} />
      ) : enabled === null ? (
        <LoadingState compact label="Carregando a opção da paróquia…" />
      ) : (
        <div className="cate-ai-setting__row">
          <span className={`ui-badge${enabled ? ' ui-badge--success' : ''}`}>{enabled ? 'Ligada' : 'Desligada'}</span>
          {otherParish && <span>{otherParish.name}</span>}
          <button type="button" className="btn-small" disabled={saveLock.busy} onClick={() => void toggle()}>
            {saveLock.busy ? 'Salvando…' : enabled ? 'Desligar' : 'Ligar'}
          </button>
        </div>
      )}
    </section>
  );
};

type CatechesisTab = 'classes' | 'stages' | 'diocese' | 'panorama' | 'encerramento';
/** Aba ↔ parâmetro `aba` da URL (a aba Turmas é o padrão, sem parâmetro) */
const TAB_PARAM: Record<CatechesisTab, string | null> = {
  classes: null,
  stages: 'etapas',
  panorama: 'panorama',
  encerramento: 'encerramento',
  diocese: 'diocese',
};

const CatechesisPage: React.FC = () => {
  const { user } = useAuth();
  const isDiocesan = user?.role === 'DIOCESAN_ADMIN' || user?.role === 'SYSTEM_ADMIN';
  // Etapas (estrutura) são da administração paroquial — mesma regra da API
  const canManageStages = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN'].includes(user?.role ?? '');
  // Escopo de muitas comunidades (diocese/país): comunidade se escolhe com
  // busca no servidor em vez de baixar a lista inteira
  const wideCommunityScope = user?.role === 'SYSTEM_ADMIN' || user?.role === 'DIOCESAN_ADMIN';
  const [tab, setTab] = useState<CatechesisTab>('classes');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stages, setStages] = useState<Stage[]>([]);
  const [classes, setClasses] = useState<CatechesisClass[]>([]);
  const [communities, setCommunities] = useState<Community[]>([]);
  // Turmas encerradas ficam fora da lista por padrão (a API esconde)
  const [showClosedClasses, setShowClosedClasses] = useState(false);
  const showClosedRef = useRef(false);
  // Aba e turma aberta ficam na URL: Voltar do navegador volta para a lista
  // e atualizar a página reabre a mesma turma
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const urlClassId = searchParams.get('turma');

  const [selectedClass, setSelectedClass] = useState<CatechesisClass | null>(null);
  const [report, setReport] = useState<ClassReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const [showStageModal, setShowStageModal] = useState(false);
  const [stageForm, setStageForm] = useState({ name: '', description: '', ordering: 0, sacramentType: '', color: '' });
  // Etapa em edição (o modal de criação serve para corrigir)
  const [editingStageId, setEditingStageId] = useState<string | null>(null);

  const [showClassModal, setShowClassModal] = useState(false);
  const [classForm, setClassForm] = useState({
    name: '',
    year: new Date().getFullYear(),
    stageId: '',
    communityId: '',
    weekday: '',
    time: '',
    room: '',
    capacity: '',
  });

  // Filtro da tabela de catequizandos (padrão: só quem está na turma)
  const [studentsFilter, setStudentsFilter] = useState<'current' | 'active' | 'completed' | 'all' | 'unread'>('current');

  // Turmas em cards ou lista (preferência lembrada neste navegador)
  const [classesView, setClassesView] = useState<'cards' | 'list'>(() => {
    try {
      return localStorage.getItem('cate-classes-view') === 'list' ? 'list' : 'cards';
    } catch {
      return 'cards';
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('cate-classes-view', classesView);
    } catch {
      // navegação privada: segue sem lembrar
    }
  }, [classesView]);

  // Editar turma (nome/dia/horário/sala/vagas — etapa e comunidade não mudam)
  const [showEditClassModal, setShowEditClassModal] = useState(false);
  const [savingClass, setSavingClass] = useState(false);
  const [editClassForm, setEditClassForm] = useState({
    name: '',
    year: new Date().getFullYear(),
    weekday: '',
    time: '',
    room: '',
    capacity: '',
    enrollmentOpen: true,
    enrollmentOpensAt: '',
    enrollmentClosesAt: '',
    fullBehavior: 'WAITLIST' as 'WAITLIST' | 'BLOCK',
  });
  // Formulário como abriu — só pergunta antes de descartar se algo mudou
  const [editClassSnapshot, setEditClassSnapshot] = useState('');

  // Board de distribuição (renovação multi-destino): rascunho 100% no cliente,
  // commit por coluna via POST /renew existente — nada é gravado até Confirmar
  const [renewal, setRenewal] = useState<RenewalPreview | null>(null);
  const [renewalSelection, setRenewalSelection] = useState<Record<string, boolean>>({});
  /** enrollmentId → turma destino escolhida no rascunho */
  const [renewalDraft, setRenewalDraft] = useState<Record<string, string>>({});
  /** Pilha de movimentos para o Desfazer (cada entrada = um lote movido;
   * `prev` guarda, por card, a coluna de onde ele saiu — null = origem) */
  const [draftMoves, setDraftMoves] = useState<Array<{ enrollmentIds: string[]; targetClassId: string | null; prev: Record<string, string | null> }>>([]);
  // Drag and drop nativo: os ids em voo ficam num ref (dataTransfer não é
  // legível durante o dragover) e o destaque da coluna sob o cursor em estado
  const dragIdsRef = useRef<string[]>([]);
  const dragGhostRef = useRef<HTMLElement | null>(null);
  const [draggingIds, setDraggingIds] = useState<string[]>([]);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  /** Gravados nesta sessão do board quando a prévia não recarregou (falha
   * parcial): render trata como "já realocado" para não parecer pendente */
  const [placedLocalIds, setPlacedLocalIds] = useState<Record<string, string>>({});
  const boardRef = useRef<HTMLDivElement | null>(null);
  // Board aberto: o foco entra no overlay — sem isso, Tab continuava nos
  // controles invisíveis atrás da tela cheia
  const boardOpen = renewal !== null;
  useEffect(() => {
    if (boardOpen) boardRef.current?.focus();
  }, [boardOpen]);
  /** Colunas onde a coordenação confirmou passar do limite (auditado no backend) */
  const [overrideColumns, setOverrideColumns] = useState<Record<string, boolean>>({});
  const [columnStatus, setColumnStatus] = useState<Record<string, 'saving' | 'ok' | 'error'>>({});
  const [renewing, setRenewing] = useState(false);

  // Conclusão em lote: uma data e um ministro para a turma toda
  const [showBatchComplete, setShowBatchComplete] = useState(false);
  const [batchCompleteSelection, setBatchCompleteSelection] = useState<Record<string, boolean>>({});
  const [batchCompleteForm, setBatchCompleteForm] = useState({ date: '', minister: '' });
  const [savingBatchComplete, setSavingBatchComplete] = useState(false);

  // Painel "Encerramento do ano" (concluir → distribuir, por comunidade)
  const [yearEndRows, setYearEndRows] = useState<YearEndRow[] | null>(null);
  const [yearEndLoading, setYearEndLoading] = useState(false);
  const [yearEndError, setYearEndError] = useState<string | null>(null);
  const [yearEndCommunityId, setYearEndCommunityId] = useState('');
  const yearEndSeq = useRef(0);

  // Filtros por ano: lista de turmas, painel de encerramento e destino do board
  const [classesYearFilter, setClassesYearFilter] = useState<'all' | number>('all');
  // Filtro por etapa (chave = nome da etapa; as turmas não carregam o stageId)
  const [classesStageFilter, setClassesStageFilter] = useState<'all' | string>('all');
  // Janela de inscrições em lote (todas as turmas de um ano/comunidade) +
  // padrão do ano que as turmas novas herdam
  const [showWindowModal, setShowWindowModal] = useState(false);
  const [savingWindow, setSavingWindow] = useState(false);
  const [saveAsDefault, setSaveAsDefault] = useState(true);
  const [presets, setPresets] = useState<EnrollmentPreset[]>([]);
  const [windowForm, setWindowForm] = useState({
    communityId: '',
    year: new Date().getFullYear(),
    stageId: '',
    open: 'keep' as 'keep' | 'open' | 'closed',
    opensAt: '',
    closesAt: '',
    fullBehavior: '' as '' | 'WAITLIST' | 'BLOCK',
    capacityMode: 'keep' as 'keep' | 'fixed' | 'current',
    capacity: '',
    onlyWithoutCapacity: true,
  });
  // Só turmas com pendência acionável (o Início conta, aqui mostra ONDE)
  const [classesAttentionOnly, setClassesAttentionOnly] = useState(false);
  const [yearEndYearFilter, setYearEndYearFilter] = useState<'all' | number>('all');
  const [boardYearFilter, setBoardYearFilter] = useState<'all' | number>('all');

  // Virada de ano da turma: criar a sucessora (mesma etapa, ano seguinte)
  const [rolloverSource, setRolloverSource] = useState<CatechesisClass | null>(null);
  const [rolloverForm, setRolloverForm] = useState({ year: '', name: '', weekday: '', time: '', room: '', capacity: '' });
  const [rolloverSnapshot, setRolloverSnapshot] = useState('');
  // null = carregando os catequistas atuais
  const [rolloverCatechists, setRolloverCatechists] = useState<Array<{ memberId: string; fullName: string; role: string }> | null>(null);
  const [rolloverKeep, setRolloverKeep] = useState<Record<string, boolean>>({});
  const [savingRollover, setSavingRollover] = useState(false);
  // Só a resposta do ÚLTIMO openRollover vale (modal trocado/cancelado no meio)
  const rolloverSeq = useRef(0);

  const [showEnrollModal, setShowEnrollModal] = useState(false);
  const [enrollForm, setEnrollForm] = useState({ memberId: '', waiveBaptism: false, overrideCapacity: false, unbaptized: false });

  const [showCatechistModal, setShowCatechistModal] = useState(false);
  const [catechistForm, setCatechistForm] = useState({ memberId: '', role: 'Catequista' });
  // null = carregando; [] = ninguém elegível na pastoral da Catequese
  const [eligibleCatechists, setEligibleCatechists] = useState<Member[] | null>(null);

  const [showSessionModal, setShowSessionModal] = useState(false);
  const [sessionForm, setSessionForm] = useState({ date: '', topic: '' });

  const [attendanceSessionId, setAttendanceSessionId] = useState<string | null>(null);
  // Tri-state espelhando o app: gravar só presente/ausente pela web ZERAVA os
  // atrasos registrados no celular (o backend força late=false quando omitido)
  // 'unset' = sem marcação anterior: fica FORA do salvamento (reabrir uma
  // chamada parcial e salvar não fabrica presenças retroativas)
  // 'justified' = falta justificada (pode ter atestado anexado): o modal mostra
  // e preserva — antes ela virava 'absent' e o salvar apagava o atestado
  type Mark = 'present' | 'late' | 'absent' | 'justified' | 'unset';
  const nextMark = (mark: Mark): Mark =>
    mark === 'unset'
      ? 'present'
      : mark === 'present'
        ? 'late'
        : mark === 'late'
          ? 'absent'
          : mark === 'absent'
            ? 'justified'
            : 'present';
  const MARK_LABEL: Record<Mark, string> = {
    present: '✓ Presente',
    late: 'Atrasado',
    absent: '✗ Ausente',
    justified: '✗ Falta justificada',
    unset: '· Marcar',
  };
  const [attendance, setAttendance] = useState<Record<string, Mark>>({});
  // Marcações como vieram do servidor: só as linhas alteradas são enviadas
  const [attendanceInitial, setAttendanceInitial] = useState<Record<string, Mark>>({});
  // Faltas justificadas com atestado anexado (enrollmentId → true)
  const [attendanceCertificates, setAttendanceCertificates] = useState<Record<string, boolean>>({});
  const [attendanceMeta, setAttendanceMeta] = useState<{ date: string; topic?: string | null } | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);

  // Pareceres por período (Fase 5)
  const [assessmentTarget, setAssessmentTarget] = useState<{ enrollmentId: string; fullName: string } | null>(null);
  const [docTarget, setDocTarget] = useState<{ enrollmentId: string; fullName: string } | null>(null);
  const [docList, setDocList] = useState<EnrollmentDocument[] | null>(null);
  const [reviewingDoc, setReviewingDoc] = useState<string | null>(null);
  // Requisitos de documentos da turma (no modal da matrícula e na configuração)
  const [docReqs, setDocReqs] = useState<DocRequirement[] | null>(null);
  const [docReqsError, setDocReqsError] = useState(false);
  const [showDocReqModal, setShowDocReqModal] = useState(false);
  const [docReqItems, setDocReqItems] = useState<DocRequirement[]>([]);
  const [loadingDocReq, setLoadingDocReq] = useState(false);
  const [savingDocReq, setSavingDocReq] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const docFileInputRef = useRef<HTMLInputElement | null>(null);
  const docUploadKindRef = useRef<string>('');

  const [showBatchAssessment, setShowBatchAssessment] = useState(false);
  const [batchSelection, setBatchSelection] = useState<Record<string, boolean>>({});
  const [batchForm, setBatchForm] = useState({ period: '', rating: '', notes: '' });
  const [savingBatch, setSavingBatch] = useState(false);
  const [assessments, setAssessments] = useState<Assessment[]>([]);
  const [assessmentForm, setAssessmentForm] = useState({ period: '', rating: '', notes: '' });
  const [savingAssessment, setSavingAssessment] = useState(false);

  // Taxa de material (Fase 5)
  const [showFees, setShowFees] = useState(false);
  // null = carregando (não mostrar "Nenhuma taxa" antes da resposta)
  const [classFees, setClassFees] = useState<ClassFee[] | null>(null);
  const [feesLoadError, setFeesLoadError] = useState<string | null>(null);
  const [feeForm, setFeeForm] = useState({ description: '', amount: '', dueDate: '' });
  // Taxa em correção (o formulário de cima passa a corrigir em vez de criar)
  const [editingFeeId, setEditingFeeId] = useState<string | null>(null);

  // Visão diocesana (Fase 5)
  const [dioceseOverview, setDioceseOverview] = useState<DioceseOverview | null>(null);
  const [dioceseLoading, setDioceseLoading] = useState(false);
  const [dioceses, setDioceses] = useState<Array<{ id: string; name: string }>>([]);
  const [dioceseId, setDioceseId] = useState('');
  const isSystemAdmin = user?.role === 'SYSTEM_ADMIN';

  // Coordenação DA CATEQUESE (regra do backend): administração com escopo,
  // coordenação da comunidade, ou quem coordena a pastoral da Catequese
  // daquela comunidade. Ser PASTORAL_COORDINATOR de outra pastoral não basta —
  // o catequista continua vendo (e dando aula em) a própria turma.
  const isScopeManager = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR'].includes(user?.role ?? '');
  const [catechesisCoordCommunityIds, setCatechesisCoordCommunityIds] = useState<Set<string>>(() =>
    sessionCatechesisCoordCommunities(user),
  );
  useEffect(() => {
    const fromSession = sessionCatechesisCoordCommunities(user);
    setCatechesisCoordCommunityIds(fromSession);
    if (user?.role !== 'PASTORAL_COORDINATOR') return;
    // Coordenação vigente no banco (cobre quem virou coordenador depois do login)
    let alive = true;
    api
      .get('/pastorals/community/coordinated-by-me')
      .then(({ data }) => {
        if (!alive) return;
        const ids = new Set(fromSession);
        for (const item of Array.isArray(data) ? data : []) {
          const pastoral = item?.communityPastoral ?? item;
          if (pastoral?.communityId && isCatechesisPastoral(pastoral)) {
            ids.add(pastoral.communityId);
          }
        }
        setCatechesisCoordCommunityIds(ids);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [user]);
  const isCoordinator = isScopeManager || catechesisCoordCommunityIds.size > 0;
  /** Gestão da turma (equipe, matrícula, conclusão, edição, taxas...) */
  const canManageClass = (klass?: { communityId?: string } | null) =>
    isScopeManager || (!!klass?.communityId && catechesisCoordCommunityIds.has(klass.communityId));
  const canManageSelected = canManageClass(selectedClass);
  // Comunidades onde a pessoa coordena a catequese (Panorama, Encerramento, Janela, Nova turma)
  const coordCommunities = isScopeManager
    ? communities
    : communities.filter((community) => catechesisCoordCommunityIds.has(community.id));
  const scopeCommunityId = scopeCommunityIdOf(user);
  const defaultCoordCommunityId = wideCommunityScope
    ? // Sem a lista de comunidades: a do perfil ou a da primeira turma
      (scopeCommunityId || classes.find((klass) => klass.communityId)?.communityId) ?? ''
    : (scopeCommunityId && coordCommunities.some((community) => community.id === scopeCommunityId)
        ? scopeCommunityId
        : coordCommunities[0]?.id) ?? '';
  /** Nome de uma comunidade já escolhida, pelo que as turmas trazem */
  const communityNameOf = (communityId: string) =>
    classes.find((klass) => klass.communityId === communityId)?.community.name;

  // Panorama da comunidade (Onda 3): pendências consolidadas entre turmas
  const [overviewRows, setOverviewRows] = useState<CommunityOverviewRow[] | null>(null);
  // Trocar a comunidade rápido: só a resposta da ÚLTIMA requisição vale
  const overviewSeq = useRef(0);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [overviewCommunityId, setOverviewCommunityId] = useState('');

  // Planejamento de temas em lote (Onda 3)
  const [showTopicsModal, setShowTopicsModal] = useState(false);
  const [topicsDraft, setTopicsDraft] = useState<Record<string, string>>({});
  // Temas como estavam ao abrir — só o que mudou é enviado (não sobrescreve
  // o que outro catequista salvou enquanto o modal estava aberto)
  const [topicsBaseline, setTopicsBaseline] = useState<Record<string, string>>({});
  const [savingTopics, setSavingTopics] = useState(false);

  // Histórico de avisos enviados às famílias (Onda 3)
  const [sentNotices, setSentNotices] = useState<SentNotice[] | null>(null);
  const [showSentNotices, setShowSentNotices] = useState(false);

  // Conversa família ↔ equipe por matrícula (Onda 4)
  // Seção Encontros recolhível: minimizada mostra só o resumo — preferência lembrada
  const [sessionsCollapsed, setSessionsCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('cate:sessionsCollapsed') !== 'no';
    } catch {
      return true;
    }
  });
  const [sessionsFilter, setSessionsFilter] = useState<'all' | 'open' | 'done'>('all');
  // Quantos cards cabem numa linha do grid (medido do layout real; 6 é chute
  // inicial até a primeira medição) — recolhido renderiza SÓ a 1ª linha
  const sessionsGridRef = useRef<HTMLDivElement | null>(null);
  const [sessionsPerRow, setSessionsPerRow] = useState(6);
  useEffect(() => {
    const el = sessionsGridRef.current;
    if (!el) return;
    const measure = () => {
      const cols = getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length;
      if (cols > 0) setSessionsPerRow(cols);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [selectedClass?.id, sessions.length]);
  const toggleSessionsCollapsed = () => {
    setSessionsCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem('cate:sessionsCollapsed', next ? 'yes' : 'no');
      } catch {
        // sem storage (modo privado etc.) a preferência só não persiste
      }
      return next;
    });
  };
  // Folha de presença (grade alunos × encontros). Os toques ficam em RASCUNHO
  // (gridDraft) e só o "Salvar chamada" grava — clique passando pelo F não
  // pode disparar aviso de falta à família
  const [gridData, setGridData] = useState<AttendanceGridData | null>(null);
  const [gridDraft, setGridDraft] = useState<Record<string, GridCellState>>({});
  const [gridSaving, setGridSaving] = useState(false);
  const gridCertInputRef = useRef<HTMLInputElement | null>(null);
  const gridCertTargetRef = useRef<{ sessionId: string; enrollmentId: string } | null>(null);
  // Confirmação de transferência (modal no lugar do window.confirm)
  const [transferConfirm, setTransferConfirm] = useState<{
    enrollmentId: string;
    fullName: string;
    target: CatechesisClass;
  } | null>(null);
  const [transferring, setTransferring] = useState(false);
  const [chatTarget, setChatTarget] = useState<{ enrollmentId: string; fullName: string } | null>(null);
  const [chatThread, setChatThread] = useState<ChatThread | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatMessageCount = chatThread?.messages.length ?? 0;
  // Conversa aberta/nova mensagem: rola para o fim (as recentes ficam embaixo)
  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chatMessageCount]);
  const [chatText, setChatText] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  // Conversa aberta: busca a cada 20 s as mensagens novas da família (só com a aba visível)
  const chatEnrollmentId = chatTarget?.enrollmentId ?? null;
  const chatLoaded = chatThread !== null;
  useEffect(() => {
    if (!chatEnrollmentId || !chatLoaded) return;
    let active = true;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      api
        .get(`/catechesis/enrollments/${chatEnrollmentId}/messages`)
        .then((res) => {
          if (!active) return;
          // Resposta que saiu antes de um envio não apaga a mensagem recém-enviada.
          // Compara pela última mensagem, não pela quantidade: a API devolve só as
          // 200 mais recentes, e a contagem travaria a atualização nas conversas longas
          setChatThread((current) => {
            if (!current) return current;
            const lastTime = (thread: ChatThread) => {
              const last = thread.messages[thread.messages.length - 1];
              return last ? new Date(last.createdAt).getTime() : 0;
            };
            return lastTime(res.data) >= lastTime(current) ? res.data : current;
          });
        })
        .catch(() => undefined);
    }, 20_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [chatEnrollmentId, chatLoaded]);

  // Quem fez a última chamada (auditoria leve visível na própria tela)
  const [lastMarked, setLastMarked] = useState<{ byName: string | null; at: string } | null>(null);

  const [showAgendaModal, setShowAgendaModal] = useState(false);
  const [agendaRange, setAgendaRange] = useState({ from: '', to: '' });
  const [agendaDates, setAgendaDates] = useState<Record<string, boolean>>({});
  const [generatingAgenda, setGeneratingAgenda] = useState(false);

  // Pergunta com um campo (motivo, aviso, denominação, forma de pagamento) —
  // no lugar do window.prompt, que não tem contador nem botão claro
  const [textPrompt, setTextPrompt] = useState<{
    title: string;
    description?: string;
    label: string;
    kind: 'textarea' | 'text' | 'select';
    options?: string[];
    maxLength?: number;
    required?: boolean;
    confirmLabel: string;
    busyLabel?: string;
    danger?: boolean;
    /** Grava; devolve true para fechar (false mantém o texto para tentar de novo) */
    onConfirm: (value: string) => Promise<boolean>;
  } | null>(null);
  const [textPromptValue, setTextPromptValue] = useState('');
  const [textPromptInitial, setTextPromptInitial] = useState('');
  const textPromptLock = useSubmitLock();
  const openTextPrompt = (prompt: NonNullable<typeof textPrompt>, initial = '') => {
    setTextPromptValue(initial);
    setTextPromptInitial(initial);
    setTextPrompt(prompt);
  };

  // Termo LGPD assinado em papel: data + resposta sobre uso de imagem
  const [paperConsentTarget, setPaperConsentTarget] = useState<{ enrollmentId: string; fullName: string } | null>(null);
  const [paperConsentForm, setPaperConsentForm] = useState({ date: '', image: '' as '' | 'yes' | 'no' });
  const paperConsentLock = useSubmitLock();

  // Editar encontro (data e tema)
  const [editSessionTarget, setEditSessionTarget] = useState<SessionSummary | null>(null);
  const [editSessionForm, setEditSessionForm] = useState({ date: '', topic: '' });
  const editSessionLock = useSubmitLock();

  // Trava de duplo clique dos formulários de criação
  const stageLock = useSubmitLock();
  const classLock = useSubmitLock();
  const enrollLock = useSubmitLock();
  const catechistLock = useSubmitLock();
  const sessionLock = useSubmitLock();
  const feeLock = useSubmitLock();
  const attendanceLock = useSubmitLock();
  const classStatusLock = useSubmitLock();
  // Cliques que esperam o servidor (PDF, abrir chamada/folha/pareceres): o
  // botão mostra "Gerando…"/"Abrindo…" e não dispara de novo enquanto isso
  const busyKeysRef = useRef(new Set<string>());
  const [busyKeys, setBusyKeys] = useState<Record<string, true>>({});
  const runBusy = async (key: string, task: () => Promise<unknown>): Promise<void> => {
    if (busyKeysRef.current.has(key)) return;
    busyKeysRef.current.add(key);
    setBusyKeys((prev) => ({ ...prev, [key]: true }));
    try {
      await task();
    } finally {
      busyKeysRef.current.delete(key);
      setBusyKeys((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };
  const isBusy = (key: string) => !!busyKeys[key];
  // Aprovar inscrição: um pedido por vez (o segundo clique dava "não está aguardando aprovação")
  const approveLock = useSubmitLock();
  const [approvingId, setApprovingId] = useState<string | null>(null);
  // Só a resposta da ÚLTIMA carga de turma vale (trocar de turma rápido)
  const latestClassLoad = useLatestRequest();
  // Documentos pedidos pela turma como abriram (o Esc só pergunta se mudou)
  const [docReqSnapshot, setDocReqSnapshot] = useState('');

  const fetchData = useCallback(async () => {
    setLoadError(null);
    try {
      // Os membros não vêm mais aqui: o "Matricular" busca no servidor só o
      // que a pessoa digitou (antes vinha o cadastro inteiro do escopo). As
      // comunidades vêm à parte: a falha delas não esvazia a lista de turmas
      const [stagesRes, classesRes] = await Promise.all([
        api.get('/catechesis/stages'),
        api.get('/catechesis/classes', { params: showClosedRef.current ? { includeClosed: true } : undefined }),
      ]);
      setStages(stagesRes.data);
      setClasses(classesRes.data);
    } catch (error) {
      setLoadError(getErrorMessage(error, 'Não foi possível carregar a catequese'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Comunidades dos seletores (Nova turma, Panorama, Encerramento, Janela).
  // Escopo amplo não baixa a lista: escolhe com busca no servidor
  const [communitiesReady, setCommunitiesReady] = useState(wideCommunityScope);
  const [communitiesFailed, setCommunitiesFailed] = useState(false);
  const loadCommunities = useCallback(async () => {
    if (wideCommunityScope) return;
    setCommunitiesFailed(false);
    try {
      const res = await api.get('/communities');
      setCommunities(Array.isArray(res.data) ? res.data : []);
    } catch {
      setCommunitiesFailed(true);
    } finally {
      setCommunitiesReady(true);
    }
  }, [wideCommunityScope]);
  useEffect(() => {
    void loadCommunities();
  }, [loadCommunities]);

  // Cabeçalho do detalhe sempre com os dados frescos da lista (vagas/ocupação
  // mudam a cada matrícula/edição — o objeto guardado no clique ficaria velho)
  useEffect(() => {
    setSelectedClass((prev) => (prev ? classes.find((klass) => klass.id === prev.id) ?? prev : prev));
  }, [classes]);

  // Fecha os modais e zera o que eles guardam da turma aberta. Sair da turma
  // (Voltar do navegador) ou trocar de turma sem isso deixava o modal oculto
  // e ele reaparecia na turma seguinte com os dados da anterior
  const resetClassModals = () => {
    setShowFees(false);
    setClassFees(null);
    setEditingFeeId(null);
    setGridData(null);
    setGridDraft({});
    setShowEnrollModal(false);
    setShowEditClassModal(false);
    setShowCatechistModal(false);
    setShowSessionModal(false);
    setShowDocReqModal(false);
    setShowBatchAssessment(false);
    setShowAgendaModal(false);
    setShowTopicsModal(false);
    setShowSentNotices(false);
    setShowBatchComplete(false);
    setTransferConfirm(null);
    setRenewal(null);
    setAttendanceSessionId(null);
    setDocTarget(null);
    setAssessmentTarget(null);
    setTextPrompt(null);
    setChatTarget(null);
    setPaperConsentTarget(null);
    setEditSessionTarget(null);
  };

  const openClassDetail = async (klass: CatechesisClass): Promise<ClassReport | null> => {
    // Comunidade sem o plano: o detalhe responde 403 — leva à página do recurso
    if (klass.planLocked) {
      notify.info('A catequese não está ativa no plano desta comunidade.');
      navigate(planFeaturePath('catechesis'));
      return null;
    }
    const isLatest = latestClassLoad();
    if (klass.id !== selectedClass?.id) resetClassModals();
    setSelectedClass(klass);
    // Turma aberta entra no histórico: Voltar do navegador volta à lista.
    // Parte da URL do navegador (não do searchParams desta renderização): a
    // troca de aba no mesmo clique ainda não chegou ao router
    const current = new URLSearchParams(window.location.search);
    if (current.get('turma') !== klass.id) {
      current.set('turma', klass.id);
      current.delete('aba');
      setSearchParams(current);
    }
    setStudentsFilter('current');
    // Limpa o report da turma ANTERIOR já — handlers que leem `report` durante
    // o carregamento não podem operar com a equipe/lista de outra turma
    setReport(null);
    setReportError(null);
    setSessions([]);
    setReportLoading(true);
    try {
      const [reportRes, sessionsRes] = await Promise.all([
        api.get(`/catechesis/classes/${klass.id}/report`),
        api.get(`/catechesis/classes/${klass.id}/sessions`),
      ]);
      if (!isLatest()) return null;
      setReport(reportRes.data);
      setSessions(sessionsRes.data ?? []);
      return reportRes.data as ClassReport;
    } catch (error) {
      if (!isLatest()) return null;
      setReportError(getErrorMessage(error, 'Não foi possível abrir a turma'));
      setReport(null);
      setSessions([]);
      return null;
    } finally {
      if (isLatest()) setReportLoading(false);
    }
  };

  const closeClassDetail = () => {
    resetClassModals();
    setSelectedClass(null);
    setReportError(null);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('turma');
      return next;
    });
  };

  // Turma da URL: Voltar/Avançar do navegador e o recarregar da página
  useEffect(() => {
    if (loading) return;
    if (!urlClassId) {
      if (selectedClass) {
        resetClassModals();
        setSelectedClass(null);
        setReportError(null);
      }
      return;
    }
    if (selectedClass?.id === urlClassId) return;
    const klass = classes.find((item) => item.id === urlClassId);
    if (klass) {
      setTab('classes');
      void openClassDetail(klass);
      return;
    }
    // Turma que não está na lista (encerrada, excluída ou fora do acesso)
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('turma');
        return next;
      },
      { replace: true },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlClassId, loading]);

  // Reabre a chamada de um encontro existente (antes só dava na criação)
  const openSessionAttendance = (session: SessionSummary) =>
    runBusy(`session:${session.id}`, () => loadSessionAttendance(session));
  const loadSessionAttendance = async (session: SessionSummary) => {
    try {
      const res = await api.get(`/catechesis/sessions/${session.id}/attendance`);
      const initial: Record<string, Mark> = {};
      const certificates: Record<string, boolean> = {};
      (res.data?.students ?? []).forEach(
        (student: { enrollmentId: string; present: boolean | null; late?: boolean; justified?: boolean; hasCertificate?: boolean }) => {
          initial[student.enrollmentId] =
            student.present === null
              ? 'unset'
              : student.late
                ? 'late'
                : student.present
                  ? 'present'
                  : student.justified
                    ? 'justified'
                    : 'absent';
          if (student.hasCertificate) certificates[student.enrollmentId] = true;
        },
      );
      setAttendance(initial);
      setAttendanceInitial(initial);
      setAttendanceCertificates(certificates);
      setAttendanceMeta({ date: session.date, topic: session.topic });
      setLastMarked(res.data?.lastMarked ?? null);
      setAttendanceSessionId(session.id);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível abrir a chamada'));
    }
  };

  // Refresh CIRÚRGICO: só a lista de turmas (ocupação/vagas), sem rebaixar a
  // tela inteira — o fetchData completo refazia GET /members (a comunidade
  // toda, 400+) a cada ação em série na turma
  const refreshClassesOnly = useCallback(async (): Promise<CatechesisClass[] | null> => {
    try {
      const res = await api.get('/catechesis/classes', { params: showClosedRef.current ? { includeClosed: true } : undefined });
      setClasses(res.data);
      return res.data as CatechesisClass[];
    } catch {
      // silencioso — a lista atual continua na tela
      return null;
    }
  }, []);

  // Atualiza a turma aberta depois de uma ação SEM esvaziar a tela: a lista,
  // a rolagem e o filtro escolhido ficam; os dados novos entram quando chegam
  const refreshDetail = async () => {
    void refreshClassesOnly();
    if (!selectedClass) return;
    const isLatest = latestClassLoad();
    const classId = selectedClass.id;
    try {
      const [reportRes, sessionsRes] = await Promise.all([
        api.get(`/catechesis/classes/${classId}/report`),
        api.get(`/catechesis/classes/${classId}/sessions`),
      ]);
      if (!isLatest()) return;
      setReport(reportRes.data);
      setSessions(sessionsRes.data ?? []);
    } catch (error) {
      if (!isLatest()) return;
      notify.error(getErrorMessage(error, 'Não foi possível atualizar a turma — os dados na tela podem estar desatualizados'));
    }
  };

  // Cor da etapa direto na tabela (um clique por bolinha — PATCH imediato)
  const handleStageColor = async (stageId: string, color: string | null) => {
    try {
      await api.patch(`/catechesis/stages/${stageId}`, { color });
      setStages((prev) => prev.map((s) => (s.id === stageId ? { ...s, color } : s)));
      // recarrega as turmas para os cards/lista refletirem a cor nova
      void refreshClassesOnly();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível salvar a cor da etapa'));
    }
  };

  const openNewStage = () => {
    setEditingStageId(null);
    setStageForm({ name: '', description: '', ordering: 0, sacramentType: '', color: '' });
    setShowStageModal(true);
  };

  const openEditStage = (stage: Stage) => {
    setEditingStageId(stage.id);
    setStageForm({
      name: stage.name,
      description: stage.description ?? '',
      ordering: stage.ordering,
      sacramentType: stage.sacramentType ?? '',
      color: stage.color ?? '',
    });
    setShowStageModal(true);
  };

  const closeStageModal = () => {
    setShowStageModal(false);
    setEditingStageId(null);
    setStageForm({ name: '', description: '', ordering: 0, sacramentType: '', color: '' });
  };

  const handleCreateStage = async (e: React.FormEvent) => {
    e.preventDefault();
    await stageLock.run(async () => {
      try {
        if (editingStageId) {
          await api.patch(`/catechesis/stages/${editingStageId}`, {
            name: stageForm.name,
            description: stageForm.description || null,
            ordering: Number(stageForm.ordering) || 0,
            sacramentType: stageForm.sacramentType || null,
            color: stageForm.color || null,
          });
          notify.success('Etapa atualizada!');
        } else {
          await api.post('/catechesis/stages', {
            name: stageForm.name,
            description: stageForm.description || undefined,
            ordering: Number(stageForm.ordering) || 0,
            sacramentType: stageForm.sacramentType || undefined,
            color: stageForm.color || undefined,
          });
          notify.success('Etapa criada com sucesso!');
        }
        closeStageModal();
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, editingStageId ? 'Não foi possível salvar a etapa' : 'Não foi possível criar etapa'));
      }
    });
  };

  const handleCreateClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!classForm.communityId) {
      notify.warning('Escolha a comunidade da turma');
      return;
    }
    await classLock.run(async () => {
      try {
        await api.post('/catechesis/classes', {
          name: classForm.name,
          year: Number(classForm.year),
          stageId: classForm.stageId,
          communityId: classForm.communityId,
          weekday: classForm.weekday === '' ? undefined : Number(classForm.weekday),
          time: classForm.time || undefined,
          room: classForm.room || undefined,
          capacity: classForm.capacity === '' ? undefined : Number(classForm.capacity),
        });
        notify.success('Turma criada com sucesso!');
        setShowClassModal(false);
        setClassForm({ name: '', year: new Date().getFullYear(), stageId: '', communityId: '', weekday: '', time: '', room: '', capacity: '' });
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível criar turma'));
      }
    });
  };

  const openEditClass = () => {
    if (!selectedClass) return;
    const form = {
      name: selectedClass.name,
      year: selectedClass.year,
      weekday: selectedClass.weekday === null || selectedClass.weekday === undefined ? '' : String(selectedClass.weekday),
      time: selectedClass.time ?? '',
      room: selectedClass.room ?? '',
      capacity: selectedClass.capacity == null ? '' : String(selectedClass.capacity),
      enrollmentOpen: selectedClass.enrollmentOpen !== false,
      // Dia civil de Brasília: o slice do ISO em UTC mostrava (e regravava) o dia seguinte
      enrollmentOpensAt: selectedClass.enrollmentOpensAt ? brasiliaDay(selectedClass.enrollmentOpensAt) : '',
      enrollmentClosesAt: selectedClass.enrollmentClosesAt ? brasiliaDay(selectedClass.enrollmentClosesAt) : '',
      fullBehavior: (selectedClass.fullBehavior === 'BLOCK' ? 'BLOCK' : 'WAITLIST') as 'WAITLIST' | 'BLOCK',
    };
    setEditClassForm(form);
    setEditClassSnapshot(JSON.stringify(form));
    setShowEditClassModal(true);
  };

  const handleUpdateClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClass) return;
    setSavingClass(true);
    try {
      const { data } = await api.patch<{ capacityWarning?: string | null }>(`/catechesis/classes/${selectedClass.id}`, {
        name: editClassForm.name,
        year: Number(editClassForm.year),
        weekday: editClassForm.weekday === '' ? null : Number(editClassForm.weekday),
        time: editClassForm.time || null,
        room: editClassForm.room || null,
        capacity: editClassForm.capacity === '' ? null : Number(editClassForm.capacity),
        enrollmentOpen: editClassForm.enrollmentOpen,
        enrollmentOpensAt: editClassForm.enrollmentOpensAt || null,
        enrollmentClosesAt: editClassForm.enrollmentClosesAt || null,
        fullBehavior: editClassForm.fullBehavior,
      });
      notify.success('Turma atualizada!');
      if (data?.capacityWarning) notify.warning(data.capacityWarning);
      setShowEditClassModal(false);
      // A lista recarregada reidrata o detalhe (occupied/openSpots/isFull inclusos)
      await fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível atualizar a turma'));
    } finally {
      setSavingClass(false);
    }
  };

  // Encerrar / reabrir / excluir turma (a API explica quando não pode)
  const handleCloseClass = async () => {
    if (!selectedClass) return;
    const klass = selectedClass;
    const ok = await confirmAction({
      title: `Encerrar a turma ${klass.name} (${klass.year})?`,
      text:
        'A turma sai da lista e da inscrição online. O histórico, os certificados, as taxas e as conversas continuam guardados — dá para reabrir depois em "Ver encerradas".',
      confirmLabel: 'Encerrar turma',
    });
    if (!ok) return;
    await classStatusLock.run(async () => {
      try {
        await api.patch(`/catechesis/classes/${klass.id}/close`, {});
        notify.success('Turma encerrada.');
        setSelectedClass((prev) => (prev && prev.id === klass.id ? { ...prev, status: 'INACTIVE', enrollmentOpen: false } : prev));
        void refreshClassesOnly();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível encerrar a turma'));
      }
    });
  };

  const handleReopenClass = async () => {
    if (!selectedClass) return;
    const klass = selectedClass;
    await classStatusLock.run(async () => {
      try {
        await api.patch(`/catechesis/classes/${klass.id}/reopen`, {});
        notify.success('Turma reaberta. As inscrições online continuam fechadas — abra em "Editar" se quiser.');
        setSelectedClass((prev) => (prev && prev.id === klass.id ? { ...prev, status: 'ACTIVE' } : prev));
        void refreshClassesOnly();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível reabrir a turma'));
      }
    });
  };

  const handleDeleteClass = async () => {
    if (!selectedClass) return;
    const klass = selectedClass;
    const ok = await confirmAction({
      title: `Excluir a turma ${klass.name} (${klass.year})?`,
      text: 'Use só para turma criada por engano: os encontros e as taxas dela também somem.',
      confirmLabel: 'Excluir turma',
      danger: true,
    });
    if (!ok) return;
    await classStatusLock.run(async () => {
      try {
        await api.delete(`/catechesis/classes/${klass.id}`);
        notify.success('Turma excluída.');
        closeClassDetail();
        void refreshClassesOnly();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível excluir a turma'));
      }
    });
  };

  const toggleShowClosedClasses = () => {
    const next = !showClosedRef.current;
    showClosedRef.current = next;
    setShowClosedClasses(next);
    void refreshClassesOnly();
  };

  const enrollSelected = async (confirmAdult: boolean): Promise<void> => {
    if (!selectedClass) return;
    try {
      await api.post('/catechesis/enrollments', {
        classId: selectedClass.id,
        memberId: enrollForm.memberId,
        ...(enrollForm.waiveBaptism ? { requireBaptism: false } : {}),
        ...(enrollForm.overrideCapacity ? { overrideCapacity: true } : {}),
        ...(enrollForm.unbaptized ? { unbaptized: true } : {}),
        ...(confirmAdult ? { confirmAdult: true } : {}),
      });
      notify.success('Catequizando matriculado!');
      setShowEnrollModal(false);
      setEnrollForm({ memberId: '', waiveBaptism: false, overrideCapacity: false, unbaptized: false });
      refreshDetail();
    } catch (error) {
      const message = getErrorMessage(error, 'Não foi possível matricular');
      // Nascimento sem o ano (ou sem data) e sem responsável: idade
      // desconhecida — a equipe confirma a maioridade conscientemente (auditado)
      if (!confirmAdult && /sem o ano/.test(message)) {
        const ok = await confirmAction({
          title: 'Confirmar que é maior de idade?',
          text:
            'O cadastro está sem a data de nascimento (ou sem o ano) e não há responsável vinculado. ' +
            'Se for MENOR de idade, cancele, vincule o pai ou a mãe no cadastro (ou informe a data) e matricule de novo.',
          confirmLabel: 'É maior de idade — matricular',
        });
        if (ok) await enrollSelected(true);
        return;
      }
      notify.error(message);
    }
  };

  const handleEnroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollForm.memberId) {
      notify.warning('Escolha o catequizando');
      return;
    }
    await enrollLock.run(() => enrollSelected(false));
  };

  const openCatechistModal = async () => {
    if (!selectedClass) return;
    setEligibleCatechists(null);
    setCatechistForm({ memberId: '', role: 'Catequista' });
    setShowCatechistModal(true);
    try {
      const res = await api.get(`/catechesis/classes/${selectedClass.id}/eligible-catechists`);
      setEligibleCatechists(res.data ?? []);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível carregar os membros da pastoral'));
      setEligibleCatechists([]);
    }
  };

  const handleAddCatechist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClass) return;
    await catechistLock.run(async () => {
      try {
        await api.post(`/catechesis/classes/${selectedClass.id}/catechists`, {
          memberId: catechistForm.memberId,
          role: catechistForm.role || undefined,
        });
        notify.success('Catequista adicionado à turma!');
        setShowCatechistModal(false);
        setCatechistForm({ memberId: '', role: 'Catequista' });
        refreshDetail();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível adicionar catequista'));
      }
    });
  };

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClass) return;
    await sessionLock.run(async () => {
      try {
        const res = await api.post(`/catechesis/classes/${selectedClass.id}/sessions`, {
          // Date-only (00:00Z), como o app — toISOString() de datetime-local
          // deslocava encontros noturnos para o dia seguinte
          date: sessionForm.date,
          topic: sessionForm.topic || undefined,
        });
        setShowSessionModal(false);
        setSessionForm({ date: '', topic: '' });
        // A lista de encontros ganha o novo já — fechar a chamada sem salvar
        // não pode esconder o encontro criado
        void refreshDetail();
        // Encontro futuro só fica agendado: abrir a chamada com todos
        // presentes gravaria presença num encontro que não aconteceu
        if (sessionForm.date > brasiliaDay(new Date().toISOString())) {
          notify.success('Encontro agendado! A chamada fica disponível no dia.');
          return;
        }
        notify.success('Encontro registrado! Agora faça a chamada.');
        // Abre a chamada com todos presentes por padrão
        const initial: Record<string, Mark> = {};
        (report?.students ?? [])
          .filter((s) => s.status === 'ACTIVE')
          .forEach((s) => {
            initial[s.enrollmentId] = 'present';
          });
        setAttendance(initial);
        setAttendanceInitial({});
        setAttendanceCertificates({});
        setAttendanceMeta({ date: sessionForm.date, topic: sessionForm.topic || null });
        setLastMarked(null);
        setAttendanceSessionId(res.data.id);
      } catch (error) {
        // Data já agendada (agenda do ano gerada): abre a chamada desse
        // encontro em vez de parar num erro
        const response = (error as { response?: { status?: number; data?: { code?: string; sessionId?: string } } })?.response;
        const existingId = response?.status === 409 && response.data?.code === 'SESSION_EXISTS' ? response.data.sessionId : undefined;
        if (existingId) {
          const existing = sessions.find((s) => s.id === existingId) ?? {
            id: existingId,
            date: sessionForm.date,
            topic: null,
            marked: 0,
            present: 0,
            late: 0,
          };
          notify.info('Já existe um encontro nesta data — abrimos a chamada dele.');
          setShowSessionModal(false);
          setSessionForm({ date: '', topic: '' });
          await openSessionAttendance(existing);
          return;
        }
        notify.error(getErrorMessage(error, 'Não foi possível registrar encontro'));
      }
    });
  };

  const closeAttendance = () => {
    setAttendanceSessionId(null);
    setAttendanceMeta(null);
    setLastMarked(null);
  };

  const handleSaveAttendance = async () => {
    if (!attendanceSessionId) return;
    // Só o que mudou desde que a chamada abriu: reenviar a linha inteira
    // apagava a justificativa e o atestado de quem nem foi tocado
    const changed = Object.entries(attendance).filter(
      ([enrollmentId, mark]) => mark !== 'unset' && mark !== (attendanceInitial[enrollmentId] ?? 'unset'),
    );
    if (changed.length === 0) {
      notify.info('Nenhuma alteração na chamada.');
      closeAttendance();
      return;
    }
    const losesCertificate = changed.some(
      ([enrollmentId, mark]) => attendanceCertificates[enrollmentId] && attendanceInitial[enrollmentId] === 'justified' && mark !== 'justified',
    );
    if (
      losesCertificate &&
      !(await confirmAction({
        title: 'Remover o atestado?',
        text: 'Alguma falta com atestado anexado deixou de ser "falta justificada". Ao salvar, o atestado é apagado.',
        confirmLabel: 'Salvar e remover',
        danger: true,
      }))
    ) {
      return;
    }
    await attendanceLock.run(async () => {
      try {
        const res = await api.post(`/catechesis/sessions/${attendanceSessionId}/attendance`, {
          entries: changed.map(([enrollmentId, mark]) => ({
            enrollmentId,
            present: mark === 'present' || mark === 'late',
            late: mark === 'late',
            justified: mark === 'justified',
          })),
        });
        notify.success(absenceNoticeMessage('Chamada registrada!', Number(res.data?.absenceNotified) || 0));
        closeAttendance();
        refreshDetail();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar a chamada'));
      }
    });
  };

  // O select executava no primeiro clique, sem volta — o modal nomeando aluno,
  // origem e destino evita a transferência acidental
  const handleTransfer = (enrollmentId: string, targetClassId: string, fullName: string) => {
    if (!targetClassId) return;
    const target = classes.find((c) => c.id === targetClassId);
    if (!target) return;
    setTransferConfirm({ enrollmentId, fullName, target });
  };

  const confirmTransfer = async () => {
    if (!transferConfirm || transferring) return;
    setTransferring(true);
    try {
      await api.patch(`/catechesis/enrollments/${transferConfirm.enrollmentId}/transfer`, {
        targetClassId: transferConfirm.target.id,
      });
      notify.success('Matrícula transferida!');
      setTransferConfirm(null);
      refreshDetail();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível transferir matrícula'));
    } finally {
      setTransferring(false);
    }
  };

  /** Concluídos aplicados na tela SEM refetch: status/contadores do report e a
   * ocupação da turma na lista (concluído libera vaga — occupied conta só
   * ativos + aguardando). */
  const applyCompletionLocally = (enrollmentIds: string[]) => {
    const idSet = new Set(enrollmentIds);
    // Contado a partir do estado ATUAL (fora do updater — o updater só roda no
    // próximo render, e o setClasses abaixo precisa do número agora)
    const freed = (report?.students ?? []).filter((s) => idSet.has(s.enrollmentId) && s.status === 'ACTIVE').length;
    setReport((current) => {
      if (!current) return current;
      const students = current.students.map((s) =>
        idSet.has(s.enrollmentId) && s.status === 'ACTIVE' ? { ...s, status: 'COMPLETED' } : s,
      );
      return {
        ...current,
        students,
        active: students.filter((s) => s.status === 'ACTIVE').length,
        completed: students.filter((s) => s.status === 'COMPLETED').length,
      };
    });
    if (selectedClass) {
      const classId = selectedClass.id;
      setClasses((prev) =>
        prev.map((klass) => {
          if (klass.id !== classId || klass.occupied === undefined) return klass;
          const occupied = Math.max(0, klass.occupied - freed);
          return {
            ...klass,
            occupied,
            openSpots: klass.capacity == null ? null : Math.max(0, klass.capacity - occupied),
            isFull: klass.capacity != null && occupied >= klass.capacity,
            _count: { ...klass._count, enrollments: Math.max(0, klass._count.enrollments - freed) },
          };
        }),
      );
    }
  };

  const handleComplete = async (enrollmentId: string, fullName: string) => {
    const generatesSacrament = selectedClass?.stage.sacramentType
      ? SACRAMENT_LABELS[selectedClass.stage.sacramentType] ?? selectedClass.stage.sacramentType
      : null;
    // Um clique criava sacramento permanente sem confirmação (e não há
    // exclusão no módulo) — confirmar explicitando o efeito
    const ok = await confirmAction({
      title: `Concluir a etapa para ${fullName}?`,
      text: generatesSacrament
        ? `O sacramento ${generatesSacrament} será registrado na ficha (data de hoje — para outra data, use "Concluir turma").`
        : undefined,
      confirmLabel: 'Concluir',
    });
    if (!ok) return;
    try {
      await api.patch(`/catechesis/enrollments/${enrollmentId}/complete`, {});
      notify.success(
        generatesSacrament ? `Etapa concluída. Sacramento registrado na ficha: ${generatesSacrament}.` : 'Etapa concluída.',
      );
      applyCompletionLocally([enrollmentId]);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível concluir matrícula'));
    }
  };

  /** Desistência (ou matrícula feita por engano): sai da turma, da chamada e
   * dos avisos; presenças, pagamentos e documentos ficam no histórico. Uma
   * nova matrícula na turma reativa o registro. */
  const handleDropOut = (enrollmentId: string, fullName: string, status: string) => {
    openTextPrompt({
      title: `Registrar desistência de ${fullName}`,
      description:
        (status === 'ACTIVE'
          ? 'O catequizando sai da turma: deixa de aparecer na chamada e de receber os avisos da turma. '
          : 'A inscrição deixa de aguardar e sai da fila desta turma. ') +
        'Presenças, pagamentos e documentos continuam no histórico ("Todas"). A família não é avisada. ' +
        'Se foi engano, basta matricular de novo.',
      label: 'Motivo (opcional — fica no histórico da matrícula)',
      kind: 'textarea',
      maxLength: 300,
      confirmLabel: 'Registrar desistência',
      busyLabel: 'Registrando…',
      danger: true,
      onConfirm: async (reason) => {
        try {
          await api.patch(`/catechesis/enrollments/${enrollmentId}/drop-out`, { reason: reason.trim() || undefined });
          notify.success(`Desistência de ${fullName} registrada.`);
          refreshDetail();
          return true;
        } catch (error) {
          notify.error(getErrorMessage(error, 'Não foi possível registrar a desistência'));
          return false;
        }
      },
    });
  };

  /** Desfaz uma conclusão feita por engano: a matrícula volta a ativa e o
   * sacramento "informado" que a conclusão criou é apagado (o assento lavrado
   * pela secretaria nunca é tocado). */
  const handleReopenCompletion = async (enrollmentId: string, fullName: string) => {
    const ok = await confirmAction({
      title: `Desfazer a conclusão de ${fullName}?`,
      text:
        'O catequizando volta a ficar ativo na turma (chamada e avisos). Se a conclusão registrou um sacramento ' +
        'na ficha, esse registro é apagado — o assento lavrado pela secretaria não é alterado.',
      confirmLabel: 'Desfazer conclusão',
      danger: true,
    });
    if (!ok) return;
    await runBusy(`reopen:${enrollmentId}`, async () => {
      try {
        const res = await api.patch(`/catechesis/enrollments/${enrollmentId}/reopen`, {});
        const removedSacramentId = (res.data as { removedSacramentId?: string | null })?.removedSacramentId ?? null;
        notify.success(`Conclusão de ${fullName} desfeita — voltou a ficar ativo na turma.`);
        if (!removedSacramentId && selectedClass?.stage.sacramentType) {
          notify.info(
            'Nenhum sacramento foi apagado da ficha: o assento já foi lavrado pela secretaria ou o registro é anterior à conclusão. Se precisar corrigir, fale com a secretaria.',
          );
        }
        refreshDetail();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível desfazer a conclusão'));
      }
    });
  };

  const openBatchComplete = (reportArg?: ClassReport | null) => {
    // null EXPLÍCITO = o report da turma-alvo falhou ao carregar; cair no
    // report do closure abriria o lote com a seleção da turma ANTERIOR
    const source = reportArg !== undefined ? reportArg : report;
    if (!source) return;
    const selection: Record<string, boolean> = {};
    source.students
      .filter((student) => student.status === 'ACTIVE')
      .forEach((student) => {
        selection[student.enrollmentId] = true;
      });
    setBatchCompleteSelection(selection);
    // Data de hoje (dia civil local) como padrão — editável para lançamentos retroativos
    const now = new Date();
    const todayIso = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString().slice(0, 10);
    setBatchCompleteForm({ date: todayIso, minister: '' });
    setShowBatchComplete(true);
  };

  const handleBatchComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClass) return;
    const enrollmentIds = Object.entries(batchCompleteSelection)
      .filter(([, checked]) => checked)
      .map(([id]) => id);
    if (!enrollmentIds.length) {
      notify.error('Selecione ao menos um catequizando');
      return;
    }
    setSavingBatchComplete(true);
    try {
      const res = await api.post(`/catechesis/classes/${selectedClass.id}/complete-batch`, {
        enrollmentIds,
        date: batchCompleteForm.date || undefined,
        minister: batchCompleteForm.minister.trim() || undefined,
      });
      const { completed, sacraments, skipped, aborted, remaining } = res.data as {
        completed: number;
        sacraments: number;
        skipped: Array<{ enrollmentId: string; member: string | null; reason: string }>;
        aborted?: boolean;
        remaining?: string[];
      };
      notify.success(
        `${completed} conclusão(ões) registrada(s)${sacraments ? ` · ${sacraments} sacramento(s)` : ''}${skipped.length ? ` · ${skipped.length} pulada(s)` : ''}.`,
      );
      if (skipped.length) {
        notify.warning(
          skipped
            .slice(0, 4)
            .map((s) => `${s.member ?? s.enrollmentId}: ${s.reason}`)
            .join(' · ') + (skipped.length > 4 ? ` · +${skipped.length - 4}` : ''),
        );
      }
      if (aborted && remaining?.length) {
        // Falha temporária no meio do lote: o modal fica aberto só com os
        // restantes marcados — repetir é seguro (concluídos são pulados)
        notify.error(`Falha temporária no meio do lote — ${remaining.length} restante(s) já marcados. Clique de novo para concluí-los.`);
        setBatchCompleteSelection(Object.fromEntries(remaining.map((id) => [id, true])));
        await refreshDetail();
        return;
      }
      setShowBatchComplete(false);
      // Lote grande: recarrega o report (datas/certificados) mas sem o
      // fetchData completo — a ocupação vem do refreshClassesOnly
      await refreshDetail();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível concluir a turma'));
    } finally {
      setSavingBatchComplete(false);
    }
  };

  const openAssessments = (enrollmentId: string, fullName: string) =>
    runBusy(`assess:${enrollmentId}`, () => loadAssessments(enrollmentId, fullName));
  const loadAssessments = async (enrollmentId: string, fullName: string) => {
    try {
      const res = await api.get(`/catechesis/enrollments/${enrollmentId}/assessments`);
      setAssessments(res.data ?? []);
      setAssessmentForm({ period: '', rating: '', notes: '' });
      setAssessmentTarget({ enrollmentId, fullName });
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível carregar os pareceres'));
    }
  };

  const handleSaveAssessment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assessmentTarget) return;
    setSavingAssessment(true);
    try {
      await api.post(`/catechesis/enrollments/${assessmentTarget.enrollmentId}/assessments`, {
        period: assessmentForm.period,
        rating: assessmentForm.rating || undefined,
        notes: assessmentForm.notes,
      });
      notify.success('Parecer registrado — a família foi avisada!');
      const res = await api.get(`/catechesis/enrollments/${assessmentTarget.enrollmentId}/assessments`);
      setAssessments(res.data ?? []);
      setAssessmentForm({ period: '', rating: '', notes: '' });
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível salvar o parecer'));
    } finally {
      setSavingAssessment(false);
    }
  };

  const refreshDocList = async (enrollmentId: string) => {
    try {
      const res = await api.get(`/catechesis/enrollments/${enrollmentId}/documents`);
      setDocList(res.data ?? []);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível carregar os documentos'));
      setDocList([]);
    }
  };

  const refreshDocReqs = (classId: string) => {
    setDocReqsError(false);
    api
      .get(`/catechesis/classes/${classId}/doc-requirements`)
      .then((res) => setDocReqs(res.data ?? []))
      .catch(() => {
        // Sem os requisitos, as ações de balcão somem — avisa em vez de fingir
        // que a turma não pede nada
        setDocReqs(null);
        setDocReqsError(true);
      });
  };

  const openDocuments = async (enrollmentId: string, fullName: string) => {
    setDocList(null);
    setDocReqs(null);
    setDocReqsError(false);
    setDocTarget({ enrollmentId, fullName });
    void refreshDocList(enrollmentId);
    if (selectedClass) refreshDocReqs(selectedClass.id);
  };

  /** Divergência lida do documento → corrige o cadastro do membro (auditado;
   * a conferência automática reexecuta e o badge deve virar "confere"). */
  const handleApplyCorrection = async (doc: EnrollmentDocument) => {
    if (!docTarget) return;
    const parts: string[] = [];
    if (doc.extractedName) parts.push(`Nome: "${docTarget.fullName}" → "${doc.extractedName}"`);
    if (doc.extractedBirthDate) {
      parts.push(`Nascimento: ${new Date(doc.extractedBirthDate).toLocaleDateString('pt-BR', { timeZone: 'UTC' })} (conforme o documento)`);
    }
    const ok = await confirmAction({
      title: 'Corrigir o cadastro conforme o documento?',
      text: `${parts.join(' · ')}. A alteração fica registrada em auditoria e o documento é conferido de novo.`,
      confirmLabel: 'Corrigir cadastro',
    });
    if (!ok) return;
    try {
      await api.post(`/catechesis/documents/${doc.id}/apply-correction`, {});
      notify.success('Cadastro corrigido — o documento será conferido de novo em instantes (↻).');
      void refreshDocList(docTarget.enrollmentId);
      void refreshDetail();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível corrigir o cadastro'));
    }
  };

  /** Balcão: a secretaria registra a declaração em nome da família. */
  const handleDeclare = async (kind: string, declaration: 'NOT_HAVE' | 'OTHER_DENOMINATION') => {
    if (!docTarget) return;
    const target = docTarget;
    const send = async (denomination?: string): Promise<boolean> => {
      try {
        await api.post(`/catechesis/enrollments/${target.enrollmentId}/documents/declaration`, {
          kind,
          declaration,
          ...(denomination ? { denomination } : {}),
        });
        notify.success('Declaração registrada — aceite ou recuse na lista abaixo.');
        void refreshDocList(target.enrollmentId);
        return true;
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível registrar a declaração'));
        return false;
      }
    };
    if (declaration === 'OTHER_DENOMINATION') {
      openTextPrompt({
        title: `${kind}: batismo em outra denominação`,
        label: 'Em qual denominação foi o Batismo? (ex.: Assembleia de Deus)',
        kind: 'text',
        maxLength: 120,
        required: true,
        confirmLabel: 'Registrar declaração',
        onConfirm: async (typed) => {
          const denomination = typed.trim();
          if (denomination.length < 2) {
            notify.warning('Informe a denominação');
            return false;
          }
          return send(denomination);
        },
      });
      return;
    }
    const ok = await confirmAction({
      title: `Registrar que ${target.fullName} não tem "${kind}"?`,
      text: 'A equipe ainda precisa aceitar a declaração.',
      confirmLabel: 'Registrar',
    });
    if (ok) await send();
  };

  /** Balcão: upload de arquivo pela equipe para um requisito da turma. */
  const startDocUpload = (kind: string) => {
    docUploadKindRef.current = kind;
    docFileInputRef.current?.click();
  };

  const handleDocFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !docTarget || !docUploadKindRef.current) return;
    if (file.size > 8 * 1024 * 1024) {
      notify.error('Arquivo muito grande — máximo de 8 MB');
      return;
    }
    setUploadingDoc(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('kind', docUploadKindRef.current);
      // Envio de arquivo pode passar do prazo padrão de 30 s em conexão lenta
      await api.post(`/catechesis/enrollments/${docTarget.enrollmentId}/documents`, form, { timeout: 120_000 });
      notify.success('Documento enviado — a conferência automática roda em segundos (use ↻ para atualizar).');
      void refreshDocList(docTarget.enrollmentId);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível enviar o documento'));
    } finally {
      setUploadingDoc(false);
    }
  };

  /** Configuração dos documentos pedidos pela turma. */
  const openDocReqModal = async () => {
    if (!selectedClass) return;
    setDocReqItems([]);
    setDocReqSnapshot('[]');
    setLoadingDocReq(true);
    setShowDocReqModal(true);
    try {
      const res = await api.get(`/catechesis/classes/${selectedClass.id}/doc-requirements`);
      const items: DocRequirement[] = (res.data ?? []).map((r: DocRequirement) => ({
        kind: r.kind,
        required: !!r.required,
        allowNotHave: !!r.allowNotHave,
        allowOtherDenomination: !!r.allowOtherDenomination,
      }));
      setDocReqItems(items);
      setDocReqSnapshot(JSON.stringify(items));
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível carregar os documentos da turma'));
      setShowDocReqModal(false);
    } finally {
      setLoadingDocReq(false);
    }
  };

  const handleSaveDocReq = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClass) return;
    setSavingDocReq(true);
    try {
      const res = await api.put(`/catechesis/classes/${selectedClass.id}/doc-requirements`, { items: docReqItems });
      notify.success('Documentos da inscrição atualizados!');
      setDocReqs(res.data ?? null);
      setShowDocReqModal(false);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível salvar os documentos da turma'));
    } finally {
      setSavingDocReq(false);
    }
  };

  const openDocumentFile = async (documentId: string) => {
    // A aba abre SINCRONAMENTE no clique (popup blocker); o conteúdo chega depois
    const win = window.open('', '_blank');
    try {
      const res = await api.get(`/catechesis/documents/${documentId}/file`, { responseType: 'blob', timeout: 120_000 });
      const url = URL.createObjectURL(res.data);
      if (win) {
        win.location.href = url;
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'documento';
        link.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error: any) {
      win?.close();
      try {
        if (error?.response?.data instanceof Blob) {
          const parsed = JSON.parse(await error.response.data.text());
          if (parsed?.message) {
            notify.error(Array.isArray(parsed.message) ? parsed.message.join(', ') : parsed.message);
            return;
          }
        }
      } catch {
        // segue para o genérico
      }
      notify.error(getErrorMessage(error, 'Não foi possível abrir o arquivo'));
    }
  };

  const reviewDocument = async (documentId: string, approve: boolean, notes?: string): Promise<boolean> => {
    setReviewingDoc(documentId);
    try {
      await api.patch(`/catechesis/documents/${documentId}/review`, { approve, notes });
      notify.success(
        approve
          ? 'Documento conferido — pendência baixada. O arquivo fica guardado na matrícula.'
          : 'Documento recusado — arquivo apagado e família avisada.',
      );
      if (docTarget) {
        const res = await api.get(`/catechesis/enrollments/${docTarget.enrollmentId}/documents`);
        setDocList(res.data ?? []);
      }
      refreshDetail();
      return true;
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível conferir o documento'));
      return false;
    } finally {
      setReviewingDoc(null);
    }
  };

  const handleReviewDocument = (documentId: string, approve: boolean) => {
    if (approve) {
      void reviewDocument(documentId, true);
      return;
    }
    openTextPrompt({
      title: 'Recusar documento',
      description: 'A família será avisada e poderá enviar de novo.',
      label: 'Motivo da recusa (opcional)',
      kind: 'textarea',
      maxLength: 300,
      confirmLabel: 'Recusar documento',
      busyLabel: 'Recusando…',
      danger: true,
      onConfirm: (typed) => reviewDocument(documentId, false, typed.trim() || undefined),
    });
  };

  const handleEditSession = (session: SessionSummary) => {
    setEditSessionForm({ date: new Date(session.date).toISOString().slice(0, 10), topic: session.topic ?? '' });
    setEditSessionTarget(session);
  };

  const closeEditSession = () => setEditSessionTarget(null);

  const submitEditSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editSessionTarget) return;
    if (!editSessionForm.date) {
      notify.warning('Informe a data do encontro');
      return;
    }
    const session = editSessionTarget;
    await editSessionLock.run(async () => {
      try {
        await api.patch(`/catechesis/sessions/${session.id}`, {
          date: editSessionForm.date,
          topic: editSessionForm.topic,
        });
        notify.success('Encontro atualizado!');
        setEditSessionTarget(null);
        refreshDetail();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível atualizar o encontro'));
      }
    });
  };

  const handleDeleteSession = async (session: SessionSummary) => {
    const when = new Date(session.date).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
    const ok = await confirmAction({
      title: `Excluir o encontro de ${when}?`,
      text: 'A chamada dele será apagada junto.',
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/catechesis/sessions/${session.id}`);
      notify.success('Encontro excluído.');
      refreshDetail();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir o encontro'));
    }
  };

  /** Lança o termo LGPD assinado em papel (e o uso de imagem que veio nele). */
  const handlePaperConsent = (enrollmentId: string, fullName: string) => {
    setPaperConsentForm({ date: brasiliaDay(new Date().toISOString()), image: '' });
    setPaperConsentTarget({ enrollmentId, fullName });
  };

  const closePaperConsent = () => setPaperConsentTarget(null);

  const submitPaperConsent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paperConsentTarget) return;
    if (!paperConsentForm.date) {
      notify.warning('Informe a data em que o responsável assinou');
      return;
    }
    const target = paperConsentTarget;
    await paperConsentLock.run(async () => {
      try {
        await api.patch(`/catechesis/enrollments/${target.enrollmentId}/consent`, {
          paperSignedAt: paperConsentForm.date,
          ...(paperConsentForm.image ? { imageConsent: paperConsentForm.image === 'yes' } : {}),
        });
        notify.success('Termo registrado!');
        setPaperConsentTarget(null);
        refreshDetail();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível registrar o termo'));
      }
    });
  };

  const handleNotifyFamily = (enrollmentId: string, fullName: string) => {
    openTextPrompt({
      title: `Avisar a família de ${fullName}`,
      description: 'O aviso vai só para as contas desta família no app.',
      label: 'Aviso',
      kind: 'textarea',
      maxLength: 500,
      required: true,
      confirmLabel: 'Enviar aviso',
      busyLabel: 'Enviando…',
      onConfirm: async (message) => {
        try {
          const res = await api.post(`/catechesis/enrollments/${enrollmentId}/notify`, { message: message.trim() });
          if (res.data.notified > 0) {
            notify.success(`Aviso enviado para ${res.data.notified} conta(s) da família.`);
          } else {
            notify.warning('O aviso não foi enviado: a família não tem conta no app. Fale com ela por telefone.');
          }
          return true;
        } catch (error) {
          notify.error(getErrorMessage(error, 'Não foi possível enviar o aviso'));
          return false;
        }
      },
    });
  };

  const openBatchAssessment = () => {
    if (!report) return;
    const selection: Record<string, boolean> = {};
    report.students
      .filter((student) => student.status === 'ACTIVE' || student.status === 'COMPLETED')
      .forEach((student) => {
        selection[student.enrollmentId] = student.status === 'ACTIVE';
      });
    setBatchSelection(selection);
    setBatchForm({ period: '', rating: '', notes: '' });
    setShowBatchAssessment(true);
  };

  const handleSaveBatchAssessment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClass) return;
    const enrollmentIds = Object.entries(batchSelection)
      .filter(([, checked]) => checked)
      .map(([id]) => id);
    if (!enrollmentIds.length) {
      notify.error('Selecione ao menos um catequizando');
      return;
    }
    setSavingBatch(true);
    try {
      const res = await api.post(`/catechesis/classes/${selectedClass.id}/assessments`, {
        period: batchForm.period,
        rating: batchForm.rating || undefined,
        notes: batchForm.notes,
        enrollmentIds,
      });
      notify.success(`Parecer registrado para ${res.data.saved} catequizando(s) — as famílias foram avisadas!`);
      setShowBatchAssessment(false);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível salvar os pareceres'));
    } finally {
      setSavingBatch(false);
    }
  };

  const loadClassFees = async () => {
    if (!selectedClass) return;
    setFeesLoadError(null);
    try {
      const res = await api.get(`/catechesis/classes/${selectedClass.id}/fees`);
      setClassFees(res.data ?? []);
    } catch (error) {
      setFeesLoadError(getErrorMessage(error, 'Não foi possível carregar as taxas'));
    }
  };

  const openFees = () => {
    // Sempre abre limpo — a matriz da turma anterior não pode receber
    // cliques (pagamento iria para a taxa errada)
    setClassFees(null);
    setEditingFeeId(null);
    setFeeForm({ description: '', amount: '', dueDate: '' });
    setShowFees(true);
    void loadClassFees();
  };

  const cancelFeeEdit = () => {
    setEditingFeeId(null);
    setFeeForm({ description: '', amount: '', dueDate: '' });
  };

  const startFeeEdit = (fee: ClassFee) => {
    setEditingFeeId(fee.id);
    setFeeForm({
      description: fee.description,
      amount: String(fee.amount),
      dueDate: fee.dueDate ? fee.dueDate.slice(0, 10) : '',
    });
  };

  const handleCreateFee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClass) return;
    const amount = Number(feeForm.amount);
    const families = report?.active ?? 0;
    const editing = editingFeeId ? classFees?.find((fee) => fee.id === editingFeeId) ?? null : null;
    // Valor errado vai por aviso para todas as famílias: confirmar com o resumo
    const ok = await confirmAction(
      editing
        ? {
            title: `Corrigir a taxa para "${feeForm.description.trim()}" de ${money(amount)}?`,
            text: 'As famílias da turma recebem o aviso com a taxa corrigida.',
            confirmLabel: 'Corrigir e avisar',
          }
        : {
            title: `Criar a taxa "${feeForm.description.trim()}" de ${money(amount)}?`,
            text:
              families > 0
                ? `As famílias de ${families} catequizando(s) ativo(s) recebem o aviso de cobrança.`
                : 'As famílias da turma recebem o aviso de cobrança.',
            confirmLabel: 'Criar e avisar',
          },
    );
    if (!ok) return;
    await feeLock.run(async () => {
      try {
        if (editing) {
          await api.patch(`/catechesis/fees/${editing.id}`, {
            description: feeForm.description,
            amount,
            dueDate: feeForm.dueDate || null,
          });
          notify.success('Taxa corrigida — as famílias da turma foram avisadas.');
        } else {
          await api.post(`/catechesis/classes/${selectedClass.id}/fees`, {
            description: feeForm.description,
            amount,
            dueDate: feeForm.dueDate || undefined,
          });
          notify.success('Taxa criada — as famílias da turma foram avisadas!');
        }
        cancelFeeEdit();
        void loadClassFees();
      } catch (error) {
        notify.error(getErrorMessage(error, editing ? 'Não foi possível corrigir a taxa' : 'Não foi possível criar a taxa'));
      }
    });
  };

  const handleDeleteFee = async (fee: ClassFee) => {
    const ok = await confirmAction({
      title: `Excluir a taxa "${fee.description}"?`,
      text: 'As famílias da turma recebem o aviso de que a taxa foi cancelada.',
      confirmLabel: 'Excluir taxa',
      danger: true,
    });
    if (!ok) return;
    await feeLock.run(async () => {
      try {
        await api.delete(`/catechesis/fees/${fee.id}`);
        notify.success('Taxa excluída — as famílias da turma foram avisadas.');
        if (editingFeeId === fee.id) cancelFeeEdit();
        void loadClassFees();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível excluir a taxa'));
      }
    });
  };

  const registerFeePayment = async (feeId: string, enrollmentId: string, waived: boolean, method?: string): Promise<boolean> => {
    try {
      await api.post(`/catechesis/fees/${feeId}/payments`, {
        enrollmentId,
        waived,
        method: method || undefined,
      });
      notify.success(waived ? 'Isenção registrada.' : 'Pagamento registrado no financeiro!');
      loadClassFees();
      return true;
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível registrar'));
      return false;
    }
  };

  /** Desfaz pagamento ou isenção lançados por engano: o catequizando volta a
   * "pendente"; o pagamento é estornado no financeiro (a receita original fica). */
  const handleUndoFeePayment = async (paymentId: string, fullName: string, waived: boolean) => {
    const ok = await confirmAction({
      title: waived ? `Desfazer a isenção de ${fullName}?` : `Desfazer o pagamento de ${fullName}?`,
      text: waived
        ? 'A taxa volta a ficar pendente para este catequizando.'
        : 'A taxa volta a ficar pendente e o valor é estornado no financeiro (entra uma saída no mesmo valor; o lançamento original continua no histórico).',
      confirmLabel: waived ? 'Desfazer isenção' : 'Desfazer pagamento',
      danger: true,
    });
    if (!ok) return;
    await runBusy(`undo-payment:${paymentId}`, async () => {
      try {
        await api.delete(`/catechesis/fees/payments/${paymentId}`);
        notify.success(waived ? 'Isenção desfeita — a taxa voltou a ficar pendente.' : 'Pagamento desfeito e estornado no financeiro.');
      } catch (error) {
        notify.error(getErrorMessage(error, waived ? 'Não foi possível desfazer a isenção' : 'Não foi possível desfazer o pagamento'));
      }
      // Recarrega mesmo no erro: o 404 do duplo clique quer dizer que já foi desfeito
      await loadClassFees();
    });
  };

  const handleFeePayment = async (feeId: string, enrollmentId: string, fullName: string, waived: boolean) => {
    if (waived) {
      const ok = await confirmAction({
        title: `Isentar ${fullName} da taxa?`,
        text: 'Para registrar pagamento desta taxa depois, será preciso desfazer a isenção.',
        confirmLabel: 'Isentar',
      });
      if (ok) await registerFeePayment(feeId, enrollmentId, true);
      return;
    }
    openTextPrompt(
      {
        title: `Registrar pagamento de ${fullName}`,
        description: 'O valor entra no financeiro da paróquia.',
        label: 'Forma de pagamento',
        kind: 'select',
        options: PAYMENT_METHODS,
        confirmLabel: 'Registrar pagamento',
        busyLabel: 'Registrando…',
        onConfirm: (method) => registerFeePayment(feeId, enrollmentId, false, method),
      },
      PAYMENT_METHODS[0],
    );
  };

  const loadDioceseOverview = async (selectedDioceseId?: string) => {
    // SYSTEM_ADMIN precisa escolher a diocese; sem escolha, mostra só o seletor
    if (isSystemAdmin && !selectedDioceseId) {
      setDioceseOverview(null);
      return;
    }
    setDioceseLoading(true);
    try {
      const res = await api.get('/catechesis/diocese-overview', {
        params: selectedDioceseId ? { dioceseId: selectedDioceseId } : undefined,
      });
      setDioceseOverview(res.data);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível carregar a visão diocesana'));
      setDioceseOverview(null);
    } finally {
      setDioceseLoading(false);
    }
  };

  const openDioceseTab = async () => {
    setTab('diocese');
    if (isSystemAdmin && dioceses.length === 0) {
      try {
        const res = await api.get('/dioceses');
        setDioceses(res.data ?? []);
      } catch {
        // seletor fica vazio; o erro aparece ao tentar carregar
      }
    }
    // Sempre recarrega ao entrar na aba — números congelados enganam
    loadDioceseOverview(isSystemAdmin ? dioceseId || undefined : undefined);
  };

  const downloadPdf = (path: string, filename: string) => runBusy(path, () => fetchPdfFile(path, filename));
  const fetchPdfFile = async (path: string, filename: string) => {
    try {
      // PDF em lote (certificados da turma) passa do prazo padrão de 30 s
      const res = await api.get(path, { responseType: 'blob', timeout: 120_000 });
      saveBlob(res.data, filename);
    } catch (error: any) {
      // Com responseType blob o corpo do erro também vira Blob — recupera a
      // mensagem real do backend antes de cair no genérico
      try {
        if (error?.response?.data instanceof Blob) {
          const parsed = JSON.parse(await error.response.data.text());
          if (parsed?.message) {
            notify.error(Array.isArray(parsed.message) ? parsed.message.join(', ') : parsed.message);
            return;
          }
        }
      } catch {
        // corpo não-JSON — segue para o genérico
      }
      notify.error(getErrorMessage(error, 'Não foi possível gerar o PDF'));
    }
  };

  // ===== Folha de presença (grade alunos × encontros, como o formulário de papel) =====
  const openAttendanceGrid = () => runBusy('grid', loadAttendanceGrid);
  const loadAttendanceGrid = async () => {
    if (!selectedClass) return;
    try {
      const res = await api.get(`/catechesis/classes/${selectedClass.id}/attendance-grid`);
      setGridData(res.data);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível abrir a folha de presença'));
    }
  };

  // Fecha de fato; com rascunho, o "Fechar" e o Esc perguntam antes (gridDialog)
  const closeAttendanceGrid = () => {
    setGridDraft({});
    setGridData(null);
    // Badges "sem chamada"/X/Y da lista de encontros mudaram com os lançamentos
    void refreshDetail();
  };

  /** Estado gravado de uma célula (o que o servidor conhece). */
  const gridStateOf = (mark: AttendanceGridMark | undefined): GridCellState => {
    if (!mark) return 'empty';
    if (mark.present) return mark.late ? 'late' : 'present';
    return mark.justified ? 'justified' : 'absent';
  };

  /** Toque na célula: só o RASCUNHO muda — presente → atraso → falta → justificada → limpar. */
  const cycleGridCell = (sessionId: string, enrollmentId: string, mark: AttendanceGridMark | undefined) => {
    if (gridSaving) return;
    const key = `${sessionId}:${enrollmentId}`;
    const nextOf: Record<GridCellState, GridCellState> = {
      empty: 'present',
      present: 'late',
      late: 'absent',
      absent: 'justified',
      justified: 'empty',
    };
    setGridDraft((prev) => {
      const current = prev[key] ?? gridStateOf(mark);
      const next = nextOf[current];
      const cleaned = { ...prev };
      // Voltou ao estado gravado: a célula sai do rascunho
      if (next === gridStateOf(mark)) delete cleaned[key];
      else cleaned[key] = next;
      return cleaned;
    });
  };

  /** Salvar chamada: agrupa o rascunho por encontro e grava — só aqui a família
   * pode ser avisada de falta (estado FINAL, não os cliques intermediários). */
  const saveGridDraft = async () => {
    if (!gridData || gridSaving) return;
    const entries = Object.entries(gridDraft);
    if (!entries.length) return;
    const markMap = new Map(gridData.marks.map((m) => [`${m.sessionId}:${m.enrollmentId}`, m]));
    const losesCertificate = entries.some(([key, state]) => {
      const mark = markMap.get(key);
      return !!mark?.hasCertificate && gridStateOf(mark) === 'justified' && state !== 'justified';
    });
    if (
      losesCertificate &&
      !(await confirmAction({
        title: 'Remover o atestado?',
        text: 'Alguma falta com atestado anexado deixou de ser "falta justificada". Ao salvar, o atestado é apagado.',
        confirmLabel: 'Salvar e remover',
        danger: true,
      }))
    ) {
      return;
    }
    const bySession = new Map<string, Array<{ enrollmentId: string; present: boolean; late: boolean; justified: boolean; clear: boolean }>>();
    entries.forEach(([key, state]) => {
      const [sessionId, enrollmentId] = key.split(':');
      const list = bySession.get(sessionId) ?? [];
      list.push({
        enrollmentId,
        present: state === 'present' || state === 'late',
        late: state === 'late',
        justified: state === 'justified',
        clear: state === 'empty',
      });
      bySession.set(sessionId, list);
    });
    setGridSaving(true);
    try {
      let absenceNotified = 0;
      for (const [sessionId, sessionEntries] of bySession) {
        const res = await api.post(`/catechesis/sessions/${sessionId}/attendance`, { entries: sessionEntries });
        absenceNotified += Number(res.data?.absenceNotified) || 0;
      }
      notify.success(absenceNoticeMessage('Chamada salva!', absenceNotified));
      setGridDraft({});
      // Recarrega do servidor (hasCertificate/estado consolidado)
      const res = await api.get(`/catechesis/classes/${gridData.classId}/attendance-grid`);
      setGridData(res.data);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível salvar a chamada — os toques continuam em rascunho'));
    } finally {
      setGridSaving(false);
    }
  };

  /** Abre o atestado numa guia (visualizar); o blob autenticado vira URL temporária. */
  const openAbsenceCertificate = async (sessionId: string, enrollmentId: string) => {
    try {
      const res = await api.get(`/catechesis/sessions/${sessionId}/attendance/${enrollmentId}/certificate`, {
        responseType: 'blob',
        timeout: 120_000,
      });
      const url = URL.createObjectURL(res.data);
      const win = window.open(url, '_blank');
      if (!win) {
        notify.error('O navegador bloqueou a nova guia — libere pop-ups para visualizar o atestado');
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error: any) {
      try {
        if (error?.response?.data instanceof Blob) {
          const parsed = JSON.parse(await error.response.data.text());
          if (parsed?.message) {
            notify.error(Array.isArray(parsed.message) ? parsed.message.join(', ') : parsed.message);
            return;
          }
        }
      } catch {
        // corpo não-JSON — segue para o genérico
      }
      notify.error(getErrorMessage(error, 'Não foi possível abrir o atestado'));
    }
  };

  const promptGridCertificate = (sessionId: string, enrollmentId: string) => {
    gridCertTargetRef.current = { sessionId, enrollmentId };
    gridCertInputRef.current?.click();
  };

  const handleGridCertificateFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const target = gridCertTargetRef.current;
    gridCertTargetRef.current = null;
    if (!file || !target) return;
    const formData = new FormData();
    formData.append('file', file);
    await runBusy('cert', () => uploadGridCertificate(target, formData));
  };

  const uploadGridCertificate = async (target: { sessionId: string; enrollmentId: string }, formData: FormData) => {
    try {
      await api.post(
        `/catechesis/sessions/${target.sessionId}/attendance/${target.enrollmentId}/certificate`,
        formData,
        { timeout: 120_000 },
      );
      notify.success('Atestado anexado — a falta ficou justificada.');
      // O anexo grava no servidor na hora: atualiza a marca e tira a célula do rascunho
      setGridData((current) =>
        current
          ? {
              ...current,
              marks: [
                ...current.marks.filter(
                  (m) => !(m.sessionId === target.sessionId && m.enrollmentId === target.enrollmentId),
                ),
                {
                  sessionId: target.sessionId,
                  enrollmentId: target.enrollmentId,
                  present: false,
                  late: false,
                  justified: true,
                  hasCertificate: true,
                },
              ],
            }
          : current,
      );
      setGridDraft((prev) => {
        const next = { ...prev };
        delete next[`${target.sessionId}:${target.enrollmentId}`];
        return next;
      });
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível anexar o atestado'));
    }
  };

  const openChat = async (enrollmentId: string, fullName: string) => {
    setChatTarget({ enrollmentId, fullName });
    setChatThread(null);
    setChatText('');
    try {
      const res = await api.get(`/catechesis/enrollments/${enrollmentId}/messages`);
      setChatThread(res.data);
      // Abrir a conversa zera o contador da linha (o backend já marcou como lida)
      setReport((current) =>
        current
          ? {
              ...current,
              students: current.students.map((s) =>
                s.enrollmentId === enrollmentId ? { ...s, unreadMessages: 0 } : s,
              ),
            }
          : current,
      );
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível abrir a conversa'));
      setChatTarget(null);
    }
  };

  const chatDayKey = (iso: string) => new Date(iso).toLocaleDateString('pt-BR');
  const chatDayLabel = (iso: string) => {
    const key = chatDayKey(iso);
    const today = new Date();
    if (key === today.toLocaleDateString('pt-BR')) return 'Hoje';
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    if (key === yesterday.toLocaleDateString('pt-BR')) return 'Ontem';
    return key;
  };
  /** Ticks estilo mensageiro: ✓ enviada, ✓✓ entregue, ✓✓ azul lida. */
  const renderChatTicks = (message: ChatMessage) => {
    const read = !!message.readAt;
    const delivered = !!message.deliveredAt;
    const label = read
      ? `Lida em ${new Date(message.readAt!).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
      : delivered
        ? 'Entregue'
        : 'Enviada';
    return (
      <span className={`cate-chat__ticks${read ? ' is-read' : ''}`} title={label} aria-label={label}>
        {read || delivered ? '✓✓' : '✓'}
      </span>
    );
  };

  const sendChat = async () => {
    // Enter repetido durante o envio em voo duplicava a mensagem
    if (!chatTarget || !chatText.trim() || sendingChat) return;
    setSendingChat(true);
    try {
      const res = await api.post(`/catechesis/enrollments/${chatTarget.enrollmentId}/messages`, { body: chatText.trim() });
      setChatThread((current) => (current ? { ...current, messages: [...current.messages, res.data] } : current));
      setChatText('');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível enviar a mensagem'));
    } finally {
      setSendingChat(false);
    }
  };

  const loadCommunityOverview = async (communityId?: string) => {
    const seq = ++overviewSeq.current;
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const res = await api.get('/catechesis/community-overview', {
        params: communityId ? { communityId } : undefined,
      });
      if (seq !== overviewSeq.current) return;
      setOverviewRows(res.data ?? []);
    } catch (error) {
      if (seq !== overviewSeq.current) return;
      setOverviewError(getErrorMessage(error, 'Não foi possível carregar o panorama'));
      setOverviewRows(null);
    } finally {
      if (seq === overviewSeq.current) setOverviewLoading(false);
    }
  };

  const openPanoramaTab = () => {
    setTab('panorama');
    // Coordenador usa a própria comunidade; admin escolhe no seletor
    const communityId = overviewCommunityId || defaultCoordCommunityId;
    if (!overviewCommunityId && communityId) setOverviewCommunityId(communityId);
    if (communityId) loadCommunityOverview(communityId);
  };

  const openTopicsModal = () => runBusy('topics', loadTopicsModal);
  const loadTopicsModal = async () => {
    if (!selectedClass) return;
    // Recarrega os encontros: o draft parte do que está gravado AGORA
    let fresh: SessionSummary[] = sessions;
    try {
      const res = await api.get(`/catechesis/classes/${selectedClass.id}/sessions`);
      fresh = res.data ?? [];
      setSessions(fresh);
    } catch {
      // segue com a lista em memória
    }
    // Só encontros de hoje em diante — tema de encontro passado é histórico.
    // 'Hoje' = dia civil local (toISOString puro viraria amanhã depois das 21h)
    const now = new Date();
    const todayIso = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString().slice(0, 10);
    const draft: Record<string, string> = {};
    fresh
      .filter((session) => session.date.slice(0, 10) >= todayIso)
      .forEach((session) => {
        draft[session.id] = session.topic ?? '';
      });
    if (Object.keys(draft).length === 0) {
      notify.error('Nenhum encontro futuro — gere a agenda primeiro');
      return;
    }
    setTopicsBaseline(draft);
    setTopicsDraft({ ...draft });
    setShowTopicsModal(true);
  };

  const handleSaveTopics = async () => {
    if (!selectedClass) return;
    const items = Object.entries(topicsDraft)
      .filter(([sessionId, topic]) => (topicsBaseline[sessionId] ?? '') !== topic)
      .map(([sessionId, topic]) => ({ sessionId, topic }));
    if (items.length === 0) {
      notify.success('Nenhum tema alterado');
      setShowTopicsModal(false);
      return;
    }
    setSavingTopics(true);
    try {
      await api.post(`/catechesis/classes/${selectedClass.id}/sessions/topics`, { items });
      notify.success(`${items.length} tema(s) atualizado(s)!`);
      setShowTopicsModal(false);
      await refreshDetail();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível salvar os temas'));
    } finally {
      setSavingTopics(false);
    }
  };

  const openSentNotices = async () => {
    if (!selectedClass) return;
    setSentNotices(null);
    setShowSentNotices(true);
    try {
      const res = await api.get(`/catechesis/classes/${selectedClass.id}/sent-notices`);
      setSentNotices(res.data ?? []);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível carregar os avisos enviados'));
      setShowSentNotices(false);
    }
  };

  const downloadCsv = async (path: string, filename: string) => {
    try {
      const res = await api.get(path, { responseType: 'blob', timeout: 120_000 });
      saveBlob(res.data, filename);
    } catch (error) {
      notify.error(await blobErrorMessage(error, 'Não foi possível exportar'));
    }
  };

  // Prévia da agenda: todas as datas do dia-da-semana da turma no período
  const buildAgendaPreview = () => {
    if (!selectedClass) return;
    if (selectedClass.weekday === null || selectedClass.weekday === undefined) {
      notify.error('Defina o dia da semana da turma para gerar a agenda');
      return;
    }
    if (!agendaRange.from || !agendaRange.to || agendaRange.from > agendaRange.to) {
      notify.error('Informe um período válido (início e fim)');
      return;
    }
    const cursor = new Date(agendaRange.from);
    const end = new Date(agendaRange.to);
    const DAY_MS = 24 * 60 * 60 * 1000;
    if (end.getTime() - cursor.getTime() > 370 * DAY_MS) {
      notify.error('Período máximo de 12 meses — gere um ano letivo por vez');
      return;
    }
    const dates: Record<string, boolean> = {};
    while (cursor.getTime() <= end.getTime()) {
      if (cursor.getUTCDay() === selectedClass.weekday) {
        const iso = cursor.toISOString().slice(0, 10);
        // Feriado nacional já vem desmarcado (o rótulo explica; dá para remarcar)
        dates[iso] = holidayLabel(iso) === null;
      }
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    if (!Object.keys(dates).length) {
      notify.error('Nenhuma data do dia da turma dentro do período');
      return;
    }
    setAgendaDates(dates);
  };

  const handleGenerateAgenda = async () => {
    if (!selectedClass) return;
    const dates = Object.entries(agendaDates)
      .filter(([, checked]) => checked)
      .map(([date]) => date);
    if (!dates.length) {
      notify.error('Selecione ao menos uma data');
      return;
    }
    setGeneratingAgenda(true);
    try {
      const res = await api.post(`/catechesis/classes/${selectedClass.id}/generate-sessions`, { dates });
      notify.success(
        `${res.data.created} encontro(s) criado(s)${res.data.skipped ? ` (${res.data.skipped} já existiam)` : ''} — as famílias receberam um único aviso-resumo.`,
      );
      setShowAgendaModal(false);
      setAgendaDates({});
      setAgendaRange({ from: '', to: '' });
      refreshDetail();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível gerar a agenda'));
    } finally {
      setGeneratingAgenda(false);
    }
  };

  const handleApprove = (enrollmentId: string) =>
    approveLock.run(async () => {
      setApprovingId(enrollmentId);
      try {
        await api.patch(`/catechesis/enrollments/${enrollmentId}/approve`, {});
        notify.success('Matrícula aprovada — a família foi avisada!');
        refreshDetail();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível aprovar a inscrição'));
      } finally {
        setApprovingId(null);
      }
    });

  const handleReject = (enrollmentId: string, fullName: string) => {
    openTextPrompt({
      title: `Recusar a inscrição de ${fullName}`,
      description: 'A família será avisada da recusa.',
      label: 'Motivo da recusa (opcional — a família vê)',
      kind: 'textarea',
      maxLength: 300,
      confirmLabel: 'Recusar inscrição',
      busyLabel: 'Recusando…',
      danger: true,
      onConfirm: async (reason) => {
        try {
          await api.patch(`/catechesis/enrollments/${enrollmentId}/reject`, {
            reason: reason.trim() || undefined,
          });
          notify.success('Inscrição recusada — a família foi avisada.');
          refreshDetail();
          return true;
        } catch (error) {
          notify.error(getErrorMessage(error, 'Não foi possível recusar a inscrição'));
          return false;
        }
      },
    });
  };

  const handleRemoveCatechist = async (memberId: string, fullName: string) => {
    if (!selectedClass) return;
    const ok = await confirmAction({
      title: `Remover ${fullName} da equipe desta turma?`,
      text: 'O acesso dele à turma (chamada, catequizandos) é encerrado.',
      confirmLabel: 'Remover',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/catechesis/classes/${selectedClass.id}/catechists/${memberId}`);
      notify.success('Catequista removido da turma.');
      refreshDetail();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível remover o catequista'));
    }
  };

  const openRenewal = (classArg?: CatechesisClass) => runBusy('renewal', () => loadRenewal(classArg));
  const loadRenewal = async (classArg?: CatechesisClass) => {
    const klass = classArg ?? selectedClass;
    if (!klass) return;
    try {
      const res = await api.get(`/catechesis/classes/${klass.id}/renewal-preview`);
      const preview: RenewalPreview = res.data;
      const selection: Record<string, boolean> = {};
      preview.students.forEach((s) => {
        // Já realocados ficam fora da pré-seleção (o board mostra onde estão)
        selection[s.enrollmentId] = s.eligible && !s.alreadyEnrolledIn;
      });
      setRenewalSelection(selection);
      setRenewalDraft({});
      setDraftMoves([]);
      setOverrideColumns({});
      setColumnStatus({});
      setPlacedLocalIds({});
      dragIdsRef.current = [];
      setDraggingIds([]);
      setDragOverCol(null);
      // Destino padrão: o ANO SEGUINTE ao da turma de origem (2026 → 2027).
      // Sem turmas criadas nele, o board abre no aviso que guia o 📆 Criar —
      // melhor do que oferecer as turmas do ano que está encerrando
      setBoardYearFilter(klass.year + 1);
      setRenewal(preview);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível preparar a renovação'));
    }
  };

  const closeBoard = async () => {
    if (
      Object.keys(renewalDraft).length > 0 &&
      !(await confirmAction({
        title: 'Descartar a distribuição em rascunho?',
        text: 'Nada foi gravado ainda.',
        confirmLabel: 'Descartar',
        cancelLabel: 'Continuar distribuindo',
        danger: true,
      }))
    ) {
      return;
    }
    setRenewal(null);
  };

  /** Quantos cards o rascunho já coloca em cada coluna destino. */
  const draftCountFor = (targetClassId: string) =>
    Object.values(renewalDraft).filter((id) => id === targetClassId).length;

  /** Move ids para a coluna (rascunho) — serve à seleção e ao drag and drop.
   * Aceita cards vindos da origem OU de outra coluna destino (re-arrasto). */
  const moveIdsTo = async (target: RenewalTargetClass, ids: string[]) => {
    if (renewing) return;
    const moving = ids.filter((id) => renewalDraft[id] !== target.id);
    if (!moving.length) return;
    if (target.capacity != null) {
      const free = target.capacity - target.occupied - draftCountFor(target.id);
      if (moving.length > free && !overrideColumns[target.id]) {
        // Recusa explícita por padrão; a exceção é consciente e auditada
        const projected = target.occupied + draftCountFor(target.id) + moving.length;
        const proceed = await confirmAction({
          title: `Passar do limite da ${target.name}?`,
          text: `A turma ficará com ${projected}/${target.capacity} (acima do limite). A exceção fica registrada em auditoria.`,
          confirmLabel: 'Mover mesmo assim',
        });
        if (!proceed) return;
        setOverrideColumns((prev) => ({ ...prev, [target.id]: true }));
      }
    }
    const prevMap: Record<string, string | null> = {};
    moving.forEach((id) => {
      prevMap[id] = renewalDraft[id] ?? null;
    });
    const nextDraft = { ...renewalDraft };
    moving.forEach((id) => {
      nextDraft[id] = target.id;
    });
    setRenewalDraft(nextDraft);
    // Re-arrasto que esvazia a coluna de onde os cards saíram também derruba a
    // exceção de capacidade dela — a próxima leva pede confirmação de novo
    const emptied = [...new Set(Object.values(prevMap))].filter(
      (col): col is string => !!col && col !== target.id && !Object.values(nextDraft).includes(col),
    );
    if (emptied.length) {
      setOverrideColumns((prev) => {
        const cleaned = { ...prev };
        emptied.forEach((col) => delete cleaned[col]);
        return cleaned;
      });
    }
    setRenewalSelection((prev) => {
      const next = { ...prev };
      moving.forEach((id) => {
        next[id] = false;
      });
      return next;
    });
    setDraftMoves((prev) => [...prev, { enrollmentIds: moving, targetClassId: target.id, prev: prevMap }]);
    setColumnStatus({});
  };

  /** Move os selecionados (ainda na origem) para a coluna — só rascunho, nada gravado. */
  const moveSelectedTo = (target: RenewalTargetClass) => {
    const moving = Object.entries(renewalSelection)
      .filter(([id, checked]) => checked && !renewalDraft[id])
      .map(([id]) => id);
    if (!moving.length) {
      notify.error('Selecione catequizandos na coluna de origem');
      return;
    }
    void moveIdsTo(target, moving);
  };

  /** Devolve cards do destino para a origem (rascunho) — botão × ou drop na origem. */
  const returnToOrigin = (enrollmentIds: string[]) => {
    // Durante o Confirmar o snapshot já foi tirado — retratação aqui gravaria
    // a matrícula contra a ação do usuário
    if (renewing) return;
    const moving = enrollmentIds.filter((id) => renewalDraft[id]);
    if (!moving.length) return;
    const prevMap: Record<string, string | null> = {};
    moving.forEach((id) => {
      prevMap[id] = renewalDraft[id] ?? null;
    });
    const next = { ...renewalDraft };
    moving.forEach((id) => {
      delete next[id];
    });
    setRenewalDraft(next);
    // Coluna esvaziada perde a exceção de capacidade concedida — a próxima
    // leva pede confirmação de novo
    const emptied = [...new Set(Object.values(prevMap))].filter(
      (col): col is string => !!col && !Object.values(next).includes(col),
    );
    if (emptied.length) {
      setOverrideColumns((prev) => {
        const cleaned = { ...prev };
        emptied.forEach((col) => delete cleaned[col]);
        return cleaned;
      });
    }
    setDraftMoves((prev) => [...prev, { enrollmentIds: moving, targetClassId: null, prev: prevMap }]);
  };

  /** Início do arrasto: os ids em voo vão para o ref (dataTransfer não é legível
   * no dragover) e o ghost sob o cursor vira um card com badge de quantidade
   * (pilha, quando a leva tem mais de um). */
  const startDrag = (e: React.DragEvent, ids: string[], label: string) => {
    dragIdsRef.current = ids;
    setDraggingIds(ids);
    e.dataTransfer.effectAllowed = 'move';
    // Firefox só inicia o arrasto quando algum dado é posto no dataTransfer
    e.dataTransfer.setData('text/plain', String(ids.length));
    // O ghost precisa estar no DOM quando setDragImage roda; o snapshot é
    // tirado sincronamente, então o nó pode sair no próximo tick
    const ghost = document.createElement('div');
    ghost.className = `cate-drag-ghost${ids.length > 1 ? ' cate-drag-ghost--stack' : ''}`;
    const name = document.createElement('span');
    name.className = 'cate-drag-ghost__name';
    name.textContent = ids.length > 1 ? `${label} + ${ids.length - 1}` : label;
    ghost.appendChild(name);
    if (ids.length > 1) {
      const badge = document.createElement('span');
      badge.className = 'cate-drag-ghost__badge';
      badge.textContent = String(ids.length);
      ghost.appendChild(badge);
    }
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 24, 22);
    dragGhostRef.current = ghost;
    window.setTimeout(() => {
      if (dragGhostRef.current === ghost) dragGhostRef.current = null;
      ghost.remove();
    }, 0);
  };
  const endDrag = () => {
    dragIdsRef.current = [];
    setDraggingIds([]);
    setDragOverCol(null);
    dragGhostRef.current?.remove();
    dragGhostRef.current = null;
  };
  const dragOverColumn = (e: React.DragEvent, col: string) => {
    if (!dragIdsRef.current.length || renewing) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverCol((cur) => (cur === col ? cur : col));
  };
  const dragLeaveColumn = (e: React.DragEvent, col: string) => {
    // Entrar num filho da coluna também dispara dragleave — só apaga o
    // destaque quando o cursor sai da coluna de verdade
    if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget as Node)) return;
    setDragOverCol((cur) => (cur === col ? null : cur));
  };

  const undoLastMove = () => {
    const last = draftMoves[draftMoves.length - 1];
    if (!last) return;
    if (last.targetClassId === null) {
      // Desfazer um "voltar para origem": cada card retorna à coluna de onde saiu
      setRenewalDraft((prev) => {
        const next = { ...prev };
        last.enrollmentIds.forEach((id) => {
          const back = last.prev[id];
          if (back) next[id] = back;
        });
        return next;
      });
      setRenewalSelection((prev) => {
        const next = { ...prev };
        last.enrollmentIds.forEach((id) => {
          next[id] = false;
        });
        return next;
      });
      setDraftMoves((prev) => prev.slice(0, -1));
      return;
    }
    // Desfazer um "mover para a coluna": quem veio da origem volta selecionado;
    // quem veio de OUTRA coluna (re-arrasto) volta para ela
    setRenewalDraft((prev) => {
      const next = { ...prev };
      last.enrollmentIds.forEach((id) => {
        if (next[id] !== last.targetClassId) return;
        const back = last.prev[id];
        if (back) next[id] = back;
        else delete next[id];
      });
      return next;
    });
    setRenewalSelection((prev) => {
      const next = { ...prev };
      last.enrollmentIds.forEach((id) => {
        next[id] = !last.prev[id];
      });
      return next;
    });
    setDraftMoves((prev) => prev.slice(0, -1));
  };

  /** Confirmar: um POST /renew por coluna, sequencial. Falha de uma coluna
   * mantém os cards dela em rascunho (as demais já valeram — o renew é
   * idempotente: já-renovados são pulados no retry). */
  const handleConfirmBoard = async () => {
    if (!selectedClass || !renewal) return;
    const byTarget = new Map<string, string[]>();
    Object.entries(renewalDraft).forEach(([enrollmentId, targetClassId]) => {
      const list = byTarget.get(targetClassId) ?? [];
      list.push(enrollmentId);
      byTarget.set(targetClassId, list);
    });
    if (byTarget.size === 0) {
      notify.error('Distribua ao menos um catequizando');
      return;
    }
    // Rascunho em colunas OCULTAS pelo filtro de ano também será gravado —
    // confirmação explícita, o sufixo do contador é fácil de não ver
    if (boardYearFilter !== 'all') {
      const hiddenNow = Object.values(renewalDraft).filter((tgt) => {
        const target = renewal.targetClasses.find((t) => t.id === tgt);
        return target && target.year !== boardYearFilter;
      }).length;
      if (
        hiddenNow > 0 &&
        !(await confirmAction({
          title: 'Gravar também as colunas ocultas?',
          text: `${hiddenNow} catequizando(s) estão em colunas de outro ano (ocultas pelo filtro) e serão gravados juntos.`,
          confirmLabel: 'Gravar todos',
        }))
      ) {
        return;
      }
    }
    setRenewing(true);
    let renewedTotal = 0;
    let reactivatedTotal = 0;
    const skippedAll: Array<{ member: string; reason: string }> = [];
    const failedColumns: string[] = [];
    // Cópia local do rascunho: o estado muda via setState durante o laço e a
    // closure ficaria velha para a poda/estado pós-commit
    const draftLocal: Record<string, string> = { ...renewalDraft };
    const placedNow: Record<string, string> = {};
    for (const [targetClassId, enrollmentIds] of byTarget) {
      setColumnStatus((prev) => ({ ...prev, [targetClassId]: 'saving' }));
      try {
        const res = await api.post(`/catechesis/classes/${selectedClass.id}/renew`, {
          targetClassId,
          enrollmentIds,
          ...(overrideColumns[targetClassId] ? { overrideCapacity: true } : {}),
        });
        renewedTotal += res.data.renewed ?? 0;
        reactivatedTotal += res.data.reactivated ?? 0;
        (res.data.skippedDetails ?? []).forEach((s: { member: string; reason: string }) => skippedAll.push(s));
        setColumnStatus((prev) => ({ ...prev, [targetClassId]: 'ok' }));
        const targetName = renewal.targetClasses.find((t) => t.id === targetClassId)?.name ?? 'turma nova';
        enrollmentIds.forEach((id) => {
          delete draftLocal[id];
          placedNow[id] = targetName;
        });
        // Coluna gravada sai do rascunho e perde a exceção de capacidade —
        // a próxima leva acima do limite pede confirmação de novo
        setRenewalDraft((prev) => {
          const next = { ...prev };
          enrollmentIds.forEach((id) => delete next[id]);
          return next;
        });
        setOverrideColumns((prev) => {
          const next = { ...prev };
          delete next[targetClassId];
          return next;
        });
      } catch (error) {
        setColumnStatus((prev) => ({ ...prev, [targetClassId]: 'error' }));
        failedColumns.push(targetClassId);
        notify.error(getErrorMessage(error, 'Não foi possível renovar para uma das turmas'));
      }
    }
    // Coluna que falhou está oculta pelo filtro de ano? Mostra todos — o
    // badge de erro e o rascunho remanescente precisam ficar visíveis
    if (
      boardYearFilter !== 'all' &&
      failedColumns.some((id) => renewal.targetClasses.find((t) => t.id === id)?.year !== boardYearFilter)
    ) {
      setBoardYearFilter('all');
    }
    setDraftMoves([]);
    const placed = renewedTotal + reactivatedTotal;
    if (placed > 0) {
      notify.success(
        `${placed} matrícula(s) em ${byTarget.size - failedColumns.length} turma(s)${skippedAll.length ? ` · ${skippedAll.length} pulada(s)` : ''}!`,
      );
    }
    if (skippedAll.length) {
      notify.warning(
        skippedAll
          .slice(0, 4)
          .map((s) => `${s.member}: ${s.reason}`)
          .join(' · ') + (skippedAll.length > 4 ? ` · +${skippedAll.length - 4}` : ''),
      );
    }
    // Recarrega a PRÉVIA (progresso/vagas atualizados) em vez de fechar — o
    // coordenador emenda a próxima leva; falha de coluna mantém o rascunho dela
    try {
      const res = await api.get(`/catechesis/classes/${selectedClass.id}/renewal-preview`);
      const preview: RenewalPreview = res.data;
      // Poda o rascunho contra a prévia nova: uma coluna que deixou de existir
      // (turma encerrada) não pode segurar cards invisíveis e inconfirmáveis
      const validTargets = new Set(preview.targetClasses.map((t) => t.id));
      const validStudents = new Set(preview.students.map((s) => s.enrollmentId));
      const orphanedIds = Object.entries(draftLocal)
        .filter(([id, tgt]) => !validTargets.has(tgt) || !validStudents.has(id))
        .map(([id]) => id);
      setRenewalDraft(Object.fromEntries(Object.entries(draftLocal).filter(([id]) => !orphanedIds.includes(id))));
      if (orphanedIds.length) {
        notify.warning('Uma turma de destino deixou de estar disponível — os catequizandos voltaram à coluna de origem.');
      }
      setRenewal(preview);
      setPlacedLocalIds({});
      // Ano filtrado sumiu da prévia (última turma dele encerrada)? Mostra todos
      setBoardYearFilter((prev) => (prev !== 'all' && !preview.targetClasses.some((t) => t.year === prev) ? 'all' : prev));
      setRenewalSelection((prev) => {
        const selection: Record<string, boolean> = {};
        preview.students.forEach((s) => {
          selection[s.enrollmentId] =
            (prev[s.enrollmentId] === true || orphanedIds.includes(s.enrollmentId)) && s.eligible && !s.alreadyEnrolledIn;
        });
        return selection;
      });
    } catch {
      // prévia indisponível: fecha o board se nada falhou; senão, marca os já
      // gravados localmente para não voltarem à origem como se pendentes
      if (failedColumns.length === 0) setRenewal(null);
      else setPlacedLocalIds((prev) => ({ ...prev, ...placedNow }));
    }
    void refreshDetail();
    setRenewing(false);
  };

  // ===== Painel "Encerramento do ano" =====
  const loadYearEnd = async (communityId?: string) => {
    const seq = ++yearEndSeq.current;
    setYearEndLoading(true);
    setYearEndError(null);
    try {
      const res = await api.get('/catechesis/year-end-overview', {
        params: communityId ? { communityId } : undefined,
      });
      if (seq !== yearEndSeq.current) return;
      setYearEndRows(res.data ?? []);
    } catch (error) {
      if (seq !== yearEndSeq.current) return;
      setYearEndError(getErrorMessage(error, 'Não foi possível carregar o encerramento do ano'));
      setYearEndRows(null);
    } finally {
      if (seq === yearEndSeq.current) setYearEndLoading(false);
    }
  };

  const openYearEndTab = () => {
    setTab('encerramento');
    const communityId = yearEndCommunityId || defaultCoordCommunityId;
    if (!yearEndCommunityId && communityId) setYearEndCommunityId(communityId);
    if (communityId) loadYearEnd(communityId);
  };

  /** Painel: resolve a turma na lista local, com refetch de fallback — a
   * linha do painel vem fresca do backend, a lista `classes` pode estar
   * velha (turma criada por outro coordenador) ou fora do escopo. */
  const resolveYearEndClass = async (row: YearEndRow): Promise<CatechesisClass | null> => {
    let klass = classes.find((k) => k.id === row.classId) ?? null;
    if (!klass) {
      const fresh = await refreshClassesOnly();
      klass = fresh?.find((k) => k.id === row.classId) ?? null;
    }
    if (!klass) notify.error('Não encontramos essa turma entre as que você acompanha — recarregue a página.');
    return klass;
  };

  /** Virada de ano: modal para criar a sucessora da turma (mesma etapa, ano
   * seguinte), herdando dados e catequistas — mantidos ou desmarcados. */
  const openRollover = async (klass: CatechesisClass) => {
    setRolloverSource(klass);
    const form = {
      year: String(klass.year + 1),
      name: klass.name,
      weekday: klass.weekday === null || klass.weekday === undefined ? '' : String(klass.weekday),
      time: klass.time ?? '',
      room: klass.room ?? '',
      capacity: klass.capacity == null ? '' : String(klass.capacity),
    };
    setRolloverForm(form);
    setRolloverSnapshot(JSON.stringify(form));
    // Catequistas atuais: reusa o report se é a turma aberta E já carregou —
    // durante o loading o `report` ainda seria o da turma anterior
    if (selectedClass?.id === klass.id && report && !reportLoading) {
      setRolloverCatechists(report.catechists);
      setRolloverKeep(Object.fromEntries(report.catechists.map((c) => [c.memberId, true])));
      return;
    }
    setRolloverCatechists(null);
    const seq = ++rolloverSeq.current;
    try {
      const res = await api.get(`/catechesis/classes/${klass.id}/report`);
      if (seq !== rolloverSeq.current) return;
      const cats: Array<{ memberId: string; fullName: string; role: string }> = res.data?.catechists ?? [];
      setRolloverCatechists(cats);
      setRolloverKeep(Object.fromEntries(cats.map((c) => [c.memberId, true])));
    } catch (error) {
      if (seq !== rolloverSeq.current) return;
      // Falha não pode se disfarçar de "turma sem catequistas" (liberaria o
      // submit criando a sucessora sem equipe) — fecha e avisa
      notify.error(getErrorMessage(error, 'Não foi possível carregar a equipe da turma'));
      setRolloverSource(null);
    }
  };

  const closeRollover = () => {
    rolloverSeq.current++;
    setRolloverSource(null);
  };

  const handleRollover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rolloverSource || rolloverCatechists === null) return;
    setSavingRollover(true);
    try {
      const keepIds = rolloverCatechists.filter((c) => rolloverKeep[c.memberId]).map((c) => c.memberId);
      const res = await api.post(`/catechesis/classes/${rolloverSource.id}/rollover`, {
        year: Number(rolloverForm.year),
        name: rolloverForm.name,
        weekday: rolloverForm.weekday === '' ? null : Number(rolloverForm.weekday),
        time: rolloverForm.time || null,
        room: rolloverForm.room || null,
        capacity: rolloverForm.capacity === '' ? null : Number(rolloverForm.capacity),
        catechistMemberIds: keepIds,
      });
      notify.success(`Turma "${res.data.name}" de ${res.data.year} criada com ${res.data.catechists} catequista(s)!`);
      if (res.data.skippedCatechists?.length) {
        notify.warning(`Fora da pastoral da Catequese (não copiados): ${res.data.skippedCatechists.join(', ')}`);
      }
      closeRollover();
      void refreshClassesOnly();
      if (tab === 'encerramento' && yearEndCommunityId) loadYearEnd(yearEndCommunityId);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível criar a turma do ano seguinte'));
    } finally {
      setSavingRollover(false);
    }
  };

  /** CTA do painel: abre a turma e já dispara a ação da vez. */
  const openFromYearEnd = async (row: YearEndRow, action: 'complete' | 'renew') => {
    const klass = await resolveYearEndClass(row);
    if (!klass) return;
    setTab('classes');
    const freshReport = await openClassDetail(klass);
    if (action === 'complete') {
      // report falhou? o modal NÃO abre com a seleção da turma anterior
      if (freshReport) openBatchComplete(freshReport);
    } else {
      void openRenewal(klass);
    }
  };

  // Aba da URL (?aba=): reaberta uma vez, quando turmas e comunidades chegaram
  const tabRestored = useRef(false);
  useEffect(() => {
    if (loading || !communitiesReady || tabRestored.current) return;
    tabRestored.current = true;
    if (searchParams.get('turma')) return;
    const aba = searchParams.get('aba');
    if (aba === 'etapas' && isCoordinator) setTab('stages');
    else if (aba === 'panorama' && isCoordinator) openPanoramaTab();
    else if (aba === 'encerramento' && isCoordinator) openYearEndTab();
    else if (aba === 'diocese' && isDiocesan) void openDioceseTab();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, communitiesReady]);
  // Troca de aba fica na URL sem empilhar histórico (atualizar mantém a aba).
  // Parte da URL do navegador: quando a aba muda no mesmo clique que abre uma
  // turma (Panorama, Encerramento), o searchParams desta renderização ainda
  // não tem o ?turma= e reescrevê-lo apagava a turma da URL
  useEffect(() => {
    if (!tabRestored.current) return;
    const value = TAB_PARAM[tab];
    const next = new URLSearchParams(window.location.search);
    if ((next.get('aba') ?? null) === value) return;
    if (value) next.set('aba', value);
    else next.delete('aba');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  // Filtro por ano da lista de turmas (na virada convivem 2026 e 2027)
  const classYears = [...new Set(classes.map((k) => k.year))].sort((a, b) => b - a);
  const classCommunityIds = [...new Set(classes.map((k) => k.communityId).filter((id): id is string => !!id))];
  // Janela em lote: no escopo amplo as opções são as comunidades que têm turmas
  const windowCommunities = wideCommunityScope
    ? classCommunityIds
        .map((id) => ({ id, name: communityNameOf(id) ?? '' }))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
    : coordCommunities;

  const loadPresets = async (communityId: string) => {
    if (!communityId) {
      setPresets([]);
      return;
    }
    try {
      const res = await api.get('/catechesis/enrollment-presets', { params: { communityId } });
      setPresets(Array.isArray(res.data) ? res.data : []);
    } catch {
      setPresets([]);
    }
  };

  const openWindowModal = () => {
    // Só comunidades em que a pessoa coordena a catequese
    const manageable = classCommunityIds.filter((id) => isScopeManager || catechesisCoordCommunityIds.has(id));
    const communityId =
      (manageable.length === 1
        ? manageable[0]
        : scopeCommunityId && manageable.includes(scopeCommunityId)
          ? scopeCommunityId
          : manageable[0]) ?? '';
    setWindowForm({
      communityId,
      year: classesYearFilter !== 'all' ? classesYearFilter : classYears[0] ?? new Date().getFullYear(),
      stageId: '',
      open: 'keep',
      opensAt: '',
      closesAt: '',
      fullBehavior: '',
      capacityMode: 'keep',
      capacity: '',
      onlyWithoutCapacity: true,
    });
    setSaveAsDefault(true);
    void loadPresets(communityId);
    setShowWindowModal(true);
  };

  // A lista de turmas traz a etapa só pelo nome; o backend filtra pelo id
  const windowStageName = stages.find((s) => s.id === windowForm.stageId)?.name;
  const windowTargets = classes.filter(
    (k) =>
      k.communityId === windowForm.communityId &&
      k.year === Number(windowForm.year) &&
      (!windowForm.stageId || k.stage.name === windowStageName),
  );
  // Anos oferecidos: os que já têm turma, os que já têm padrão e os 2 próximos
  const thisYear = new Date().getFullYear();
  const windowYears = [...new Set([...classYears, ...presets.map((p) => p.year), thisYear, thisYear + 1, thisYear + 2])].sort((a, b) => b - a);
  const currentPreset = presets.find(
    (p) => p.communityId === windowForm.communityId && p.year === Number(windowForm.year) && p.scopeKey === (windowForm.stageId || 'all'),
  );

  const removePreset = async (preset: EnrollmentPreset) => {
    const ok = await confirmAction({
      title: `Remover o padrão de ${preset.year}${preset.stage ? ` (${preset.stage.name})` : ''}?`,
      text: 'As turmas que já existem não mudam; as turmas novas deixam de herdar este padrão.',
      confirmLabel: 'Remover padrão',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/catechesis/enrollment-presets/${preset.id}`);
      notify.success('Padrão removido — turmas novas voltam ao comportamento de sempre.');
      await loadPresets(windowForm.communityId);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível remover o padrão'));
    }
  };

  const submitWindow = async (e: React.FormEvent) => {
    e.preventDefault();
    const scope: Record<string, unknown> = { communityId: windowForm.communityId, year: Number(windowForm.year) };
    if (windowForm.stageId) scope.stageId = windowForm.stageId;
    const fields: Record<string, unknown> = {};
    if (windowForm.open !== 'keep') fields.enrollmentOpen = windowForm.open === 'open';
    if (windowForm.opensAt) fields.enrollmentOpensAt = windowForm.opensAt;
    if (windowForm.closesAt) fields.enrollmentClosesAt = windowForm.closesAt;
    if (windowForm.fullBehavior) fields.fullBehavior = windowForm.fullBehavior;
    if (windowForm.capacityMode === 'fixed') {
      if (!windowForm.capacity.trim() || Number(windowForm.capacity) < 1) {
        notify.warning('Informe o limite de vagas (número inteiro maior que zero).');
        return;
      }
      fields.capacity = Number(windowForm.capacity);
    }
    const useOccupied = windowForm.capacityMode === 'current';
    if (Object.keys(fields).length === 0 && !useOccupied) {
      notify.warning('Escolha pelo menos um ajuste para aplicar.');
      return;
    }
    if (!saveAsDefault && !windowTargets.length) {
      notify.warning('Nenhuma turma ativa nesse recorte — marque "guardar como padrão" para valer para as turmas novas.');
      return;
    }
    setSavingWindow(true);
    try {
      const report = (data: any) => {
        if (!data) return;
        if (data.updated) notify.success(`${data.updated} turma(s) atualizada(s)${data.capacityUpdated ? ` · vagas em ${data.capacityUpdated}` : ''}.`);
        if (data.emptySkipped) notify.info(`${data.emptySkipped} turma(s) sem catequizandos ficaram sem limite (0 vaga bloquearia a turma).`);
        if (Array.isArray(data.overfull) && data.overfull.length) {
          notify.warning(
            `${data.overfull.length} turma(s) já têm mais matriculados que o novo limite (ninguém foi removido): ${data.overfull
              .slice(0, 3)
              .map((o: { name: string; occupied: number }) => `${o.name} (${o.occupied})`)
              .join(', ')}${data.overfull.length > 3 ? '…' : ''}`,
          );
        }
      };
      if (saveAsDefault && Object.keys(fields).length > 0) {
        // Guarda o padrão do ano e (se houver turmas) aplica nelas na mesma chamada
        const { data } = await api.put('/catechesis/enrollment-presets', {
          ...scope,
          ...fields,
          applyToExisting: windowTargets.length > 0,
          onlyWithoutCapacity: windowForm.onlyWithoutCapacity,
        });
        notify.success(`Padrão de ${windowForm.year}${windowStageName ? ` (${windowStageName})` : ''} guardado — turmas novas já nascem assim.`);
        report(data?.applied);
      } else if (windowTargets.length > 0 && Object.keys(fields).length > 0) {
        const { data } = await api.patch('/catechesis/classes/enrollment-window', {
          ...scope,
          ...fields,
          ...(fields.capacity !== undefined ? { onlyWithoutCapacity: windowForm.onlyWithoutCapacity } : {}),
        });
        report(data);
      }
      // "Número atual de catequizandos" só faz sentido nas turmas existentes
      if (useOccupied && windowTargets.length > 0) {
        const { data } = await api.patch('/catechesis/classes/enrollment-window', {
          ...scope,
          capacityFromOccupied: true,
          onlyWithoutCapacity: windowForm.onlyWithoutCapacity,
        });
        report(data);
      }
      setShowWindowModal(false);
      await refreshClassesOnly();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível aplicar a janela de inscrições'));
    } finally {
      setSavingWindow(false);
    }
  };
  // Etapas presentes nas turmas, na ordem do cadastro (ordering) quando conhecida
  const stageOrdering = new Map(stages.map((s, index) => [s.name, index]));
  const classStages = [...new Set(classes.map((k) => k.stage.name))].sort(
    (a, b) => (stageOrdering.get(a) ?? 99) - (stageOrdering.get(b) ?? 99) || a.localeCompare(b, 'pt-BR'),
  );
  const stageColorByName = new Map(classes.map((k) => [k.stage.name, k.stage.color ?? null]));
  const classesWithAttention = classes.filter((k) => classAttention(k) > 0);
  const classesForView = classes.filter(
    (k) =>
      (classesYearFilter === 'all' || k.year === classesYearFilter) &&
      (classesStageFilter === 'all' || k.stage.name === classesStageFilter) &&
      (!classesAttentionOnly || classAttention(k) > 0),
  );

  // Modais: Esc fecha, Tab fica dentro, clique fora só fecha sem alterações
  // (com alterações, Esc/× perguntam antes de descartar)
  const editingStage = editingStageId ? stages.find((stage) => stage.id === editingStageId) ?? null : null;
  // As turmas trazem a etapa só pelo nome
  const editingStageHasClasses = !!editingStage && classes.some((klass) => klass.stage.name === editingStage.name);
  const stageDialog = useDialog({
    open: showStageModal,
    onClose: closeStageModal,
    isDirty: editingStage
      ? stageForm.name !== editingStage.name ||
        stageForm.description !== (editingStage.description ?? '') ||
        Number(stageForm.ordering) !== editingStage.ordering ||
        stageForm.sacramentType !== (editingStage.sacramentType ?? '') ||
        stageForm.color !== (editingStage.color ?? '')
      : !!(stageForm.name || stageForm.description || stageForm.sacramentType || stageForm.color),
  });
  const classDialog = useDialog({
    open: showClassModal,
    onClose: () => setShowClassModal(false),
    isDirty: !!(classForm.name || classForm.stageId || classForm.weekday || classForm.time || classForm.room || classForm.capacity),
  });
  const enrollDialog = useDialog({
    open: showEnrollModal && !!selectedClass,
    onClose: () => setShowEnrollModal(false),
    isDirty: !!enrollForm.memberId,
  });
  const editClassDialog = useDialog({
    open: showEditClassModal && !!selectedClass,
    onClose: () => setShowEditClassModal(false),
    isDirty: JSON.stringify(editClassForm) !== editClassSnapshot,
  });
  const windowDialog = useDialog({
    open: showWindowModal,
    onClose: () => {
      if (!savingWindow) setShowWindowModal(false);
    },
    isDirty:
      windowForm.open !== 'keep' ||
      !!windowForm.opensAt ||
      !!windowForm.closesAt ||
      !!windowForm.fullBehavior ||
      windowForm.capacityMode !== 'keep',
  });
  const catechistDialog = useDialog({
    open: showCatechistModal && !!selectedClass,
    onClose: () => setShowCatechistModal(false),
    isDirty: !!catechistForm.memberId,
  });
  const sessionDialog = useDialog({
    open: showSessionModal && !!selectedClass,
    onClose: () => setShowSessionModal(false),
    isDirty: !!(sessionForm.date || sessionForm.topic),
  });
  const docDialog = useDialog({ open: !!docTarget, onClose: () => setDocTarget(null) });
  const docReqDialog = useDialog({
    open: showDocReqModal && !!selectedClass,
    onClose: () => setShowDocReqModal(false),
    isDirty: !loadingDocReq && JSON.stringify(docReqItems) !== docReqSnapshot,
  });
  const batchAssessmentDialog = useDialog({
    open: showBatchAssessment && !!selectedClass && !!report,
    onClose: () => setShowBatchAssessment(false),
    isDirty: !!(batchForm.rating || batchForm.notes),
  });
  const assessmentDialog = useDialog({
    open: !!assessmentTarget,
    onClose: () => setAssessmentTarget(null),
    isDirty: !!(assessmentForm.rating || assessmentForm.notes),
  });
  const feesDialog = useDialog({
    open: showFees && !!selectedClass,
    onClose: () => setShowFees(false),
    isDirty: !!(feeForm.description || feeForm.amount || feeForm.dueDate),
  });
  const agendaDialog = useDialog({
    open: showAgendaModal && !!selectedClass,
    onClose: () => {
      if (!generatingAgenda) setShowAgendaModal(false);
    },
  });
  const gridDialog = useDialog({
    open: !!gridData && !!selectedClass,
    onClose: closeAttendanceGrid,
    isDirty: Object.keys(gridDraft).length > 0,
    discardTitle: 'Descartar as alterações não salvas da chamada?',
  });
  const renewalEmpty =
    !!renewal && !!selectedClass && (!renewal.nextStage || renewal.targetClasses.length === 0 || renewal.students.length === 0);
  const renewalEmptyDialog = useDialog({ open: renewalEmpty, onClose: () => setRenewal(null) });
  const rolloverDialog = useDialog({
    open: !!rolloverSource,
    onClose: () => {
      if (!savingRollover) closeRollover();
    },
    isDirty: JSON.stringify(rolloverForm) !== rolloverSnapshot,
  });
  const batchCompleteDialog = useDialog({
    open: showBatchComplete && !!selectedClass && !!report,
    onClose: () => {
      if (!savingBatchComplete) setShowBatchComplete(false);
    },
    isDirty: !!batchCompleteForm.minister,
  });
  const transferDialog = useDialog({
    open: !!transferConfirm && !!selectedClass,
    onClose: () => {
      if (!transferring) setTransferConfirm(null);
    },
  });
  const chatDialog = useDialog({
    open: !!chatTarget,
    onClose: () => setChatTarget(null),
    isDirty: !!chatText.trim(),
    discardTitle: 'Descartar a mensagem não enviada?',
  });
  const topicsDialog = useDialog({
    open: showTopicsModal && !!selectedClass,
    onClose: () => setShowTopicsModal(false),
    isDirty: Object.entries(topicsDraft).some(([sessionId, topic]) => (topicsBaseline[sessionId] ?? '') !== topic),
  });
  const sentNoticesDialog = useDialog({ open: showSentNotices && !!selectedClass, onClose: () => setShowSentNotices(false) });
  const attendanceDialog = useDialog({
    open: !!attendanceSessionId,
    onClose: closeAttendance,
    isDirty: Object.entries(attendance).some(([enrollmentId, mark]) => mark !== (attendanceInitial[enrollmentId] ?? 'unset')),
    discardTitle: 'Descartar as marcações não salvas da chamada?',
  });
  const textPromptDialog = useDialog({
    open: !!textPrompt,
    onClose: () => {
      if (!textPromptLock.busy) setTextPrompt(null);
    },
    isDirty: textPromptValue !== textPromptInitial,
  });
  const paperConsentDialog = useDialog({
    open: !!paperConsentTarget,
    onClose: closePaperConsent,
    isDirty: !!paperConsentForm.image,
  });
  const editSessionDialog = useDialog({
    open: !!editSessionTarget,
    onClose: closeEditSession,
    isDirty: !!editSessionTarget && editSessionForm.topic !== (editSessionTarget.topic ?? ''),
  });

  const submitTextPrompt = (e: React.FormEvent) => {
    e.preventDefault();
    if (!textPrompt) return;
    const value = textPromptValue.trim();
    if (textPrompt.required && !value) {
      notify.warning('Preencha o campo para continuar.');
      return;
    }
    void textPromptLock.run(async () => {
      if (await textPrompt.onConfirm(value)) setTextPrompt(null);
    });
  };

  if (loading) return <div className="module-page"><div className="loading">Carregando...</div></div>;

  return (
    <div className="module-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="catequese" /> Catequese</h1>
        {isCoordinator && (tab !== 'stages' || canManageStages) && (
          <div className="header-actions">
            {tab === 'stages' ? (
              <button className="btn-primary" onClick={openNewStage}>+ Nova Etapa</button>
            ) : (
              <>
                {tab === 'classes' && classes.length > 0 && (
                  <button
                    className="btn-secondary"
                    onClick={openWindowModal}
                    title="Abrir/fechar inscrições, datas, regra de turma cheia e vagas de todas as turmas de um ano de uma vez"
                  >
                    Janela de inscrições
                  </button>
                )}
                <button className="btn-primary" onClick={() => setShowClassModal(true)}>+ Nova Turma</button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="module-tabs">
        <button type="button" aria-pressed={tab === 'classes'} className={`tab-btn ${tab === 'classes' ? 'active' : ''}`} onClick={() => setTab('classes')}>
          {isCoordinator ? `Turmas (${classes.length})` : `Minhas turmas (${classes.length})`}
        </button>
        {isCoordinator && (
          <button type="button" aria-pressed={tab === 'stages'} className={`tab-btn ${tab === 'stages' ? 'active' : ''}`} onClick={() => setTab('stages')}>
            Etapas ({stages.length})
          </button>
        )}
        {isCoordinator && (
          <button type="button" aria-pressed={tab === 'panorama'} className={`tab-btn ${tab === 'panorama' ? 'active' : ''}`} onClick={openPanoramaTab}>
            Panorama
          </button>
        )}
        {isCoordinator && (
          <button type="button" aria-pressed={tab === 'encerramento'} className={`tab-btn ${tab === 'encerramento' ? 'active' : ''}`} onClick={openYearEndTab}>
            Encerramento do ano
          </button>
        )}
        {isDiocesan && (
          <button
            type="button"
            aria-pressed={tab === 'diocese'}
            className={`tab-btn ${tab === 'diocese' ? 'active' : ''}`}
            onClick={() => void openDioceseTab()}
          >
            Visão diocesana
          </button>
        )}
      </div>

      {tab === 'panorama' && (
        <>
          {wideCommunityScope && (
            <div className="inline-form cate-community-pick" style={{ marginBottom: '1rem' }}>
              <CommunitySearchSelect
                value={overviewCommunityId}
                selectedLabel={communityNameOf(overviewCommunityId)}
                placeholder="Escolha a comunidade"
                searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                onChange={(id) => {
                  setOverviewCommunityId(id);
                  if (id) loadCommunityOverview(id);
                }}
              />
            </div>
          )}
          {!wideCommunityScope && coordCommunities.length > 1 && (
            <div className="inline-form" style={{ marginBottom: '1rem' }}>
              <select
                className="filter-select"
                aria-label="Comunidade do panorama"
                value={overviewCommunityId}
                onChange={(e) => {
                  setOverviewCommunityId(e.target.value);
                  if (e.target.value) loadCommunityOverview(e.target.value);
                }}
              >
                {coordCommunities.map((community) => (
                  <option key={community.id} value={community.id}>{community.name}</option>
                ))}
              </select>
            </div>
          )}
          {communitiesFailed && (
            <ErrorState compact message="Não foi possível carregar as comunidades." onRetry={() => void loadCommunities()} />
          )}
          {wideCommunityScope && !overviewCommunityId && (
            <div className="cate-empty">Escolha a comunidade para ver o panorama das turmas.</div>
          )}
          {overviewLoading && <div className="loading">Carregando o panorama...</div>}
          {!overviewLoading && overviewError && (
            <ErrorState
              message={overviewError}
              onRetry={() => loadCommunityOverview(overviewCommunityId || defaultCoordCommunityId)}
            />
          )}
          {!overviewLoading && overviewRows && overviewRows.length === 0 && (
            <div className="cate-empty">Nenhuma turma ativa nesta comunidade.</div>
          )}
          {!overviewLoading && overviewRows && overviewRows.length > 0 && (
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Turma</th>
                    <th>Etapa</th>
                    <th>Ativos</th>
                    <th>Aguardando aprovação</th>
                    <th>Documentos para conferir</th>
                    <th>Mensagens</th>
                    <th>Documentos pendentes</th>
                    <th>Chamadas em aberto</th>
                    <th>Taxas pendentes</th>
                  </tr>
                </thead>
                <tbody>
                  {overviewRows.map((row) => {
                    const klass = classes.find((k) => k.id === row.classId);
                    const attention =
                      row.pendingApproval + row.documentsToReview + (row.unreadFamilyMessages ?? 0) + row.pastSessionsWithoutAttendance > 0;
                    return (
                      <tr key={row.classId}>
                        <td>
                          {klass ? (
                            <button className="link-button" onClick={() => { setTab('classes'); void openClassDetail(klass); }}>
                              {row.name}
                            </button>
                          ) : (
                            row.name
                          )}
                          {attention && ' ⚠️'}
                        </td>
                        <td>{row.stage}</td>
                        <td>{row.active}</td>
                        <td>{row.pendingApproval > 0 ? <span className="status-badge yellow">{row.pendingApproval}</span> : '—'}</td>
                        <td>{row.documentsToReview > 0 ? <span className="status-badge yellow">{row.documentsToReview}</span> : '—'}</td>
                        <td>{(row.unreadFamilyMessages ?? 0) > 0 ? <span className="status-badge yellow">{row.unreadFamilyMessages}</span> : '—'}</td>
                        <td>{row.pendingDocumentsCount > 0 ? row.pendingDocumentsCount : '—'}</td>
                        <td>{row.pastSessionsWithoutAttendance > 0 ? <span className="status-badge red">{row.pastSessionsWithoutAttendance}</span> : '—'}</td>
                        <td>{row.feesPendingCount > 0 ? row.feesPendingCount : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {tab === 'encerramento' && (
        <>
          {wideCommunityScope && (
            <div className="inline-form cate-community-pick" style={{ marginBottom: '1rem' }}>
              <CommunitySearchSelect
                value={yearEndCommunityId}
                selectedLabel={communityNameOf(yearEndCommunityId)}
                placeholder="Escolha a comunidade"
                searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                onChange={(id) => {
                  setYearEndCommunityId(id);
                  setYearEndYearFilter('all');
                  if (id) loadYearEnd(id);
                }}
              />
            </div>
          )}
          {communitiesFailed && (
            <ErrorState compact message="Não foi possível carregar as comunidades." onRetry={() => void loadCommunities()} />
          )}
          {wideCommunityScope && !yearEndCommunityId && (
            <div className="cate-empty">Escolha a comunidade para ver o encerramento do ano.</div>
          )}
          {!wideCommunityScope && coordCommunities.length > 1 && (
            <div className="inline-form" style={{ marginBottom: '1rem' }}>
              <select
                className="filter-select"
                aria-label="Comunidade do encerramento do ano"
                value={yearEndCommunityId}
                onChange={(e) => {
                  setYearEndCommunityId(e.target.value);
                  // Comunidade nova pode não ter o ano filtrado — sem o reset,
                  // a tabela ficava vazia sem chips para voltar
                  setYearEndYearFilter('all');
                  if (e.target.value) loadYearEnd(e.target.value);
                }}
              >
                {coordCommunities.map((community) => (
                  <option key={community.id} value={community.id}>{community.name}</option>
                ))}
              </select>
            </div>
          )}
          {yearEndLoading && <div className="loading">Carregando o encerramento...</div>}
          {!yearEndLoading && yearEndError && (
            <ErrorState message={yearEndError} onRetry={() => loadYearEnd(yearEndCommunityId || defaultCoordCommunityId)} />
          )}
          {!yearEndLoading && yearEndRows && yearEndRows.length === 0 && (
            <div className="cate-empty">Nenhuma turma ativa nesta comunidade.</div>
          )}
          {!yearEndLoading && yearEndRows && yearEndRows.length > 0 && (() => {
            const yearEndYears = [...new Set(yearEndRows.map((r) => r.year))].sort((a, b) => b - a);
            // Filtro apontando para ano que não existe aqui (reload/troca) → todos
            const effectiveYearFilter =
              yearEndYearFilter !== 'all' && !yearEndYears.includes(yearEndYearFilter) ? 'all' : yearEndYearFilter;
            const visibleRows = effectiveYearFilter === 'all' ? yearEndRows : yearEndRows.filter((r) => r.year === effectiveYearFilter);
            return (
            <>
              <p style={{ fontSize: '0.88rem', color: '#64748b', margin: '0 0 0.8rem' }}>
                A virada do ano em três passos por turma: <strong>criar a turma do ano seguinte</strong> (mantendo ou
                trocando os catequistas), <strong>concluir</strong> os ativos e <strong>distribuir</strong> os concluídos
                nas turmas novas da próxima etapa.
              </p>
              {yearEndYears.length > 1 && (
                <div className="cate-filter" role="group" aria-label="Filtro por ano do encerramento" style={{ marginBottom: '0.8rem' }}>
                  <button
                    type="button"
                    aria-pressed={effectiveYearFilter === 'all'}
                    className={`cate-filter__opt${effectiveYearFilter === 'all' ? ' is-on' : ''}`}
                    onClick={() => setYearEndYearFilter('all')}
                  >
                    Todos os anos
                  </button>
                  {yearEndYears.map((year) => (
                    <button
                      key={year}
                      type="button"
                      aria-pressed={effectiveYearFilter === year}
                      className={`cate-filter__opt${effectiveYearFilter === year ? ' is-on' : ''}`}
                      onClick={() => setYearEndYearFilter(year)}
                    >
                      {year}
                    </button>
                  ))}
                </div>
              )}
              <div className="table-container">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Turma</th>
                      <th>Etapa</th>
                      <th>Ano seguinte</th>
                      <th style={{ textAlign: 'right' }}>A concluir</th>
                      <th style={{ textAlign: 'right' }}>Concluídos</th>
                      <th style={{ textAlign: 'right' }}>Distribuídos</th>
                      <th>Situação</th>
                      <th>Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.length === 0 && (
                      <tr>
                        <td colSpan={8} style={{ color: '#64748b', fontSize: '0.85rem' }}>
                          Nenhuma turma {effectiveYearFilter !== 'all' ? `de ${effectiveYearFilter} ` : ''}nesta comunidade — use “Todos os anos”.
                        </td>
                      </tr>
                    )}
                    {visibleRows.map((row) => {
                      const done = row.active === 0 && row.toRelocate === 0;
                      return (
                        <tr key={row.classId}>
                          <td>
                            <strong>{row.name}</strong> <span style={{ color: 'var(--parish-text-muted)', fontSize: '0.8rem' }}>{row.year}</span>
                          </td>
                          <td>
                            {row.stage.color && <span className="cate-stage-dot" style={{ background: row.stage.color }} />}
                            {row.stage.name}
                          </td>
                          <td>
                            {row.hasNextYearClass ? (
                              <span className="status-badge green">✓ {row.year + 1}</span>
                            ) : (
                              <button
                                className="btn-small"
                                title={`Criar a turma de ${row.year + 1} desta etapa, mantendo ou ajustando os catequistas`}
                                onClick={async () => {
                                  const klass = await resolveYearEndClass(row);
                                  if (klass) void openRollover(klass);
                                }}
                              >
                                Criar {row.year + 1}
                              </button>
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>{row.active > 0 ? <strong>{row.active}</strong> : '—'}</td>
                          <td style={{ textAlign: 'right' }}>{row.completed || '—'}</td>
                          <td style={{ textAlign: 'right' }}>
                            {row.completed > 0 ? `${row.relocated}/${row.completed}` : '—'}
                          </td>
                          <td>
                            {done ? (
                              <span className="status-badge green">Encerrada ✓</span>
                            ) : row.active > 0 ? (
                              <span className="status-badge yellow">Concluir {row.active}</span>
                            ) : (
                              <span className="status-badge yellow">Distribuir {row.toRelocate}</span>
                            )}
                          </td>
                          <td className="actions-cell">
                            {row.active > 0 && (
                              <button className="btn-small success" onClick={() => void openFromYearEnd(row, 'complete')}>
                                Concluir turma
                              </button>
                            )}
                            {row.toRelocate > 0 && (
                              <button className="btn-small" onClick={() => void openFromYearEnd(row, 'renew')}>
                                Distribuir
                              </button>
                            )}
                            {done && (
                              <button
                                className="btn-small"
                                onClick={async () => {
                                  const klass = await resolveYearEndClass(row);
                                  if (klass) {
                                    setTab('classes');
                                    void openClassDetail(klass);
                                  }
                                }}
                              >
                                Abrir
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
            );
          })()}
        </>
      )}

      {tab === 'diocese' && (
        <>
          {isSystemAdmin && (
            <div className="inline-form" style={{ marginBottom: '1rem' }}>
              <select
                className="filter-select"
                aria-label="Diocese"
                value={dioceseId}
                onChange={(e) => {
                  setDioceseId(e.target.value);
                  loadDioceseOverview(e.target.value || undefined);
                }}
              >
                <option value="">Escolha a diocese...</option>
                {dioceses.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <button className="btn-small" onClick={() => loadDioceseOverview(dioceseId || undefined)}>Atualizar</button>
            </div>
          )}
          {dioceseLoading && <div className="loading">Carregando a diocese...</div>}
          {!dioceseLoading && !dioceseOverview && isSystemAdmin && !dioceseId && (
            <div className="empty-state">Escolha a diocese para ver o panorama da catequese.</div>
          )}
          {!dioceseLoading && dioceseOverview && (
            <>
              <div className="summary-cards">
                <div className="summary-card"><div className="label">Paróquias com catequese</div><div className="value">{dioceseOverview.totals.parishes}</div></div>
                <div className="summary-card"><div className="label">Turmas ativas</div><div className="value">{dioceseOverview.totals.classes}</div></div>
                <div className="summary-card"><div className="label">Catequizandos ativos</div><div className="value positive">{dioceseOverview.totals.active}</div></div>
                <div className="summary-card"><div className="label">Aguardando aprovação</div><div className="value">{dioceseOverview.totals.pending}</div></div>
                <div className="summary-card"><div className="label">Concluídos</div><div className="value">{dioceseOverview.totals.completed}</div></div>
              </div>
              {dioceseOverview.parishes.length === 0 && (
                <div className="empty-state">Nenhuma paróquia da diocese tem etapas de catequese cadastradas ainda.</div>
              )}
              {dioceseOverview.parishes.map((parish) => (
                <div key={parish.parishId} className="detail-panel" style={{ marginBottom: '1rem' }}>
                  <h2>{parish.parishName}</h2>
                  <div className="table-container">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Etapa</th>
                          <th>Turmas</th>
                          <th>Ativos</th>
                          <th>Aguardando aprovação</th>
                          <th>Concluídos</th>
                        </tr>
                      </thead>
                      <tbody>
                        {parish.stages.map((stage) => (
                          <tr key={stage.stageId}>
                            <td><strong>{stage.stageName}</strong></td>
                            <td>{stage.classes}</td>
                            <td>{stage.active}</td>
                            <td>{stage.pending}</td>
                            <td>{stage.completed}</td>
                          </tr>
                        ))}
                        <tr>
                          <td><strong>Total</strong></td>
                          <td><strong>{parish.totals.classes}</strong></td>
                          <td><strong>{parish.totals.active}</strong></td>
                          <td><strong>{parish.totals.pending}</strong></td>
                          <td><strong>{parish.totals.completed}</strong></td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </>
          )}
        </>
      )}

      {tab === 'stages' && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Ordem</th>
                <th>Etapa</th>
                <th>Cor</th>
                <th>Sacramento gerado</th>
                <th>Descrição</th>
                {canManageStages && <th aria-label="Ações" />}
              </tr>
            </thead>
            <tbody>
              {stages.map((stage) => (
                <tr key={stage.id}>
                  <td>{stage.ordering}</td>
                  <td>
                    {stage.color && <span className="cate-stage-dot" style={{ background: stage.color }} />}
                    <strong>{stage.name}</strong>
                  </td>
                  <td>
                    <span className="cate-color-picker" role="group" aria-label={`Cor da etapa ${stage.name}`}>
                      {STAGE_COLORS.map((color) => (
                        <button
                          key={color}
                          type="button"
                          title={STAGE_COLOR_NAMES[color] ?? color}
                          aria-label={`Cor ${STAGE_COLOR_NAMES[color] ?? color}`}
                          aria-pressed={stage.color === color}
                          className={`cate-color-swatch${stage.color === color ? ' is-on' : ''}`}
                          style={{ background: color }}
                          onClick={() => void handleStageColor(stage.id, color)}
                        />
                      ))}
                      <button
                        type="button"
                        title="Sem cor"
                        aria-label="Sem cor"
                        aria-pressed={!stage.color}
                        className={`cate-color-swatch cate-color-swatch--none${!stage.color ? ' is-on' : ''}`}
                        onClick={() => void handleStageColor(stage.id, null)}
                      >
                        ×
                      </button>
                    </span>
                  </td>
                  <td>{stage.sacramentType ? SACRAMENT_LABELS[stage.sacramentType] ?? stage.sacramentType : '—'}</td>
                  <td>{stage.description || '—'}</td>
                  {canManageStages && (
                    <td>
                      <button type="button" className="btn-small" aria-label={`Editar a etapa ${stage.name}`} onClick={() => openEditStage(stage)}>
                        Editar
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {stages.length === 0 && (
            <div className="empty-state">
              {canManageStages
                ? 'Nenhuma etapa cadastrada. Cadastre as etapas da paróquia (ex.: Pré-Eucaristia, Eucaristia, Crisma).'
                : 'Nenhuma etapa cadastrada. As etapas são cadastradas pela administração da paróquia — peça à secretaria ou ao pároco.'}
            </div>
          )}
        </div>
      )}

      {tab === 'stages' && canManageStages && (
        <AiDocCheckSetting wideScope={wideCommunityScope} hasOwnParish={!!user?.parishId} />
      )}

      {tab === 'classes' && !selectedClass && loadError && classes.length === 0 && (
        <ErrorState
          message={loadError}
          onRetry={() => {
            setLoading(true);
            void fetchData();
          }}
        />
      )}

      {tab === 'classes' && !selectedClass && !(loadError && classes.length === 0) && (
        <div className="cate-root">
          {(classes.length > 0 || showClosedClasses) && (
            <div className="cate-viewbar">
              <div className="cate-filter" role="group" aria-label="Modo de exibição das turmas">
                <button
                  type="button"
                  aria-pressed={classesView === 'cards'}
                  className={`cate-filter__opt${classesView === 'cards' ? ' is-on' : ''}`}
                  onClick={() => setClassesView('cards')}
                >
                  Cartões
                </button>
                <button
                  type="button"
                  aria-pressed={classesView === 'list'}
                  className={`cate-filter__opt${classesView === 'list' ? ' is-on' : ''}`}
                  onClick={() => setClassesView('list')}
                >
                  Lista
                </button>
              </div>
              {classesWithAttention.length > 0 && (
                <div className="cate-filter" role="group" aria-label="Filtro de pendências">
                  <button
                    type="button"
                    aria-pressed={classesAttentionOnly}
                    className={`cate-filter__opt${classesAttentionOnly ? ' is-on' : ''}`}
                    title="Só as turmas com inscrições aguardando ou documentos para conferir"
                    onClick={() => setClassesAttentionOnly((v) => !v)}
                  >
                    Pendências ({classesWithAttention.length})
                  </button>
                </div>
              )}
              {classStages.length > 1 && (
                <div className="cate-filter" role="group" aria-label="Filtro por etapa">
                  <button
                    type="button"
                    aria-pressed={classesStageFilter === 'all'}
                    className={`cate-filter__opt${classesStageFilter === 'all' ? ' is-on' : ''}`}
                    onClick={() => setClassesStageFilter('all')}
                  >
                    Todas as etapas
                  </button>
                  {classStages.map((stageName) => (
                    <button
                      key={stageName}
                      type="button"
                      aria-pressed={classesStageFilter === stageName}
                      className={`cate-filter__opt${classesStageFilter === stageName ? ' is-on' : ''}`}
                      onClick={() => setClassesStageFilter(stageName)}
                    >
                      {stageColorByName.get(stageName) && (
                        <span className="cate-stage-dot" style={{ background: stageColorByName.get(stageName)! }} />
                      )}
                      {stageName} ({classes.filter((k) => k.stage.name === stageName).length})
                    </button>
                  ))}
                </div>
              )}
              {classYears.length > 1 && (
                <div className="cate-filter" role="group" aria-label="Filtro por ano">
                  <button
                    type="button"
                    aria-pressed={classesYearFilter === 'all'}
                    className={`cate-filter__opt${classesYearFilter === 'all' ? ' is-on' : ''}`}
                    onClick={() => setClassesYearFilter('all')}
                  >
                    Todos os anos
                  </button>
                  {classYears.map((year) => (
                    <button
                      key={year}
                      type="button"
                      aria-pressed={classesYearFilter === year}
                      className={`cate-filter__opt${classesYearFilter === year ? ' is-on' : ''}`}
                      onClick={() => setClassesYearFilter(year)}
                    >
                      {year} ({classes.filter((k) => k.year === year).length})
                    </button>
                  ))}
                </div>
              )}
              {isCoordinator && (
                <div className="cate-filter" role="group" aria-label="Turmas encerradas">
                  <button
                    type="button"
                    aria-pressed={showClosedClasses}
                    className={`cate-filter__opt${showClosedClasses ? ' is-on' : ''}`}
                    title="Mostrar também as turmas encerradas (histórico)"
                    onClick={toggleShowClosedClasses}
                  >
                    Ver encerradas
                  </button>
                </div>
              )}
            </div>
          )}
          {classesView === 'list' && classesForView.length > 0 && (
            <div className="cate-table-wrap">
              <table className="cate-table cate-table--click">
                <thead>
                  <tr>
                    <th>Turma</th>
                    <th>Etapa</th>
                    <th>Comunidade</th>
                    <th>Dia e horário</th>
                    <th>Sala</th>
                    <th style={{ textAlign: 'right' }}>Ativos</th>
                    <th style={{ textAlign: 'right' }}>Encontros</th>
                    <th>Vagas</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {classesForView
                    .slice()
                    .sort((a, b) => a.stage.name.localeCompare(b.stage.name, 'pt-BR') || a.name.localeCompare(b.name, 'pt-BR'))
                    .map((klass) => (
                      <tr
                        key={klass.id}
                        style={klass.stage.color ? { boxShadow: `inset 3px 0 0 ${klass.stage.color}` } : undefined}
                        onClick={() => openClassDetail(klass)}
                      >
                        <td>
                          <strong>{klass.name}</strong> <span className="cate-list-year">{klass.year}</span>
                          {klass.status === 'INACTIVE' && (
                            <span className="cate-badge cate-badge--moved" style={{ marginLeft: 6 }}>Encerrada</span>
                          )}
                          {klass.planLocked && (
                            <span className="cate-badge cate-badge--waiting" style={{ marginLeft: 6 }}>
                              Plano não ativo nesta comunidade
                            </span>
                          )}
                          {(klass.occupied ?? klass._count.enrollments) === 0 && (klass.completedCount ?? 0) > 0 && (
                            <span className="cate-badge cate-badge--done" style={{ marginLeft: 6 }} title={`${klass.completedCount} concluído(s) — pronta para distribuir`}>
                              ✓ Concluída
                            </span>
                          )}
                          {(() => {
                            const badge = enrollmentBadge(klass);
                            return badge ? (
                              <span className="cate-badge cate-badge--out" style={{ marginLeft: 6 }} title={badge.title}>
                                {badge.label}
                              </span>
                            ) : null;
                          })()}
                          {classAttention(klass) > 0 && (
                            <span
                              className="cate-badge cate-badge--waiting"
                              style={{ marginLeft: 6 }}
                              title="Abra a turma para resolver"
                            >
                              ⚠ {[
                                klass.pendingApprovalCount ? `${klass.pendingApprovalCount} aprovação(ões)` : null,
                                klass.docsToReviewCount ? `${klass.docsToReviewCount} ${klass.docsToReviewCount === 1 ? 'documento' : 'documentos'}` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          )}
                        </td>
                        <td>
                          {klass.stage.color && <span className="cate-stage-dot" style={{ background: klass.stage.color }} />}
                          {klass.stage.name}
                        </td>
                        <td>{klass.community.name}</td>
                        <td>
                          {klass.weekday !== null && klass.weekday !== undefined ? WEEKDAYS[klass.weekday] : 'Dia a definir'}
                          {klass.time ? ` às ${klass.time}` : ''}
                        </td>
                        <td>{klass.room || '—'}</td>
                        <td style={{ textAlign: 'right' }}><strong>{klass._count.enrollments}</strong></td>
                        <td style={{ textAlign: 'right' }}>{klass._count.sessions}</td>
                        <td>
                          {klass.capacity != null ? (
                            <span className={`cate-seats ${klass.isFull ? 'is-full' : ''}`}>
                              {klass.isFull ? 'Lotada' : `${klass.openSpots} vaga${klass.openSpots === 1 ? '' : 's'}`}
                              {' '}({klass.occupied ?? 0}/{klass.capacity})
                            </span>
                          ) : (
                            <span className="cate-seats is-open">Sem limite</span>
                          )}
                        </td>
                        <td className="cate-card__open">
                          <button
                            type="button"
                            className="ui-link-button"
                            aria-label={`Abrir turma ${klass.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void openClassDetail(klass);
                            }}
                          >
                            Abrir →
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
          {classesView === 'cards' && (
          <div className="cate-grid">
            {classesForView.map((klass) => (
              <div
                key={klass.id}
                className="cate-card"
                style={klass.stage.color ? { borderTop: `3px solid ${klass.stage.color}` } : undefined}
                onClick={() => openClassDetail(klass)}
              >
                <div className="cate-card__head">
                  <div>
                    <h3 className="cate-card__title">{klass.name}</h3>
                    <p className="cate-card__stage">
                      {klass.stage.color && <span className="cate-stage-dot" style={{ background: klass.stage.color }} />}
                      {klass.stage.name}
                    </p>
                  </div>
                  <span className="cate-year">
                    {klass.year}
                    {klass.status === 'INACTIVE' && (
                      <span className="cate-badge cate-badge--moved" style={{ display: 'block', marginTop: 4 }}>Encerrada</span>
                    )}
                    {klass.planLocked && (
                      <span className="cate-badge cate-badge--waiting" style={{ display: 'block', marginTop: 4 }}>
                        Plano não ativo
                      </span>
                    )}
                    {(klass.occupied ?? klass._count.enrollments) === 0 && (klass.completedCount ?? 0) > 0 && (
                      <span className="cate-badge cate-badge--done" style={{ display: 'block', marginTop: 4 }}>✓ Concluída</span>
                    )}
                    {(() => {
                      const badge = enrollmentBadge(klass);
                      return badge ? (
                        <span className="cate-badge cate-badge--out" style={{ display: 'block', marginTop: 4 }} title={badge.title}>
                          {badge.label}
                        </span>
                      ) : null;
                    })()}
                  </span>
                </div>
                <div className="cate-card__meta">
                  <span>
                    Local: {klass.community.name}
                    {klass.room ? ` · ${klass.room}` : ''}
                  </span>
                  <span>
                    Dia: {klass.weekday !== null && klass.weekday !== undefined ? WEEKDAYS[klass.weekday] : 'a definir'}
                    {klass.time ? ` às ${klass.time}` : ''}
                  </span>
                </div>
                {classAttention(klass) > 0 && (
                  <div style={{ marginTop: 6 }}>
                    <span className="cate-badge cate-badge--waiting" title="Abra a turma para resolver">
                      ⚠ {[
                        klass.pendingApprovalCount ? `${klass.pendingApprovalCount} inscrição(ões) aguardando` : null,
                        klass.docsToReviewCount
                          ? `${klass.docsToReviewCount} ${klass.docsToReviewCount === 1 ? 'documento' : 'documentos'} para conferir`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                )}
                <div className="cate-card__foot">
                  <div className="cate-card__stats">
                    <span><strong>{klass._count.enrollments}</strong> {klass._count.enrollments === 1 ? 'ativo' : 'ativos'}</span>
                    {(klass.completedCount ?? 0) > 0 && (
                      <span><strong>{klass.completedCount}</strong> {klass.completedCount === 1 ? 'concluído' : 'concluídos'}</span>
                    )}
                    <span><strong>{klass._count.sessions}</strong> {klass._count.sessions === 1 ? 'encontro' : 'encontros'}</span>
                    {klass.capacity != null ? (
                      <span className={`cate-seats ${klass.isFull ? 'is-full' : ''}`}>
                        {klass.isFull ? 'Lotada' : `${klass.openSpots} vaga${klass.openSpots === 1 ? '' : 's'}`}
                        {' '}({klass.occupied ?? 0}/{klass.capacity})
                      </span>
                    ) : (
                      <span className="cate-seats is-open">Sem limite</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="cate-card__open ui-link-button"
                    aria-label={`Abrir turma ${klass.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void openClassDetail(klass);
                    }}
                  >
                    Abrir turma →
                  </button>
                </div>
              </div>
            ))}
          </div>
          )}
          {classes.length === 0 && (
            <div className="cate-empty">
              {!isCoordinator ? (
                'Você ainda não está vinculado a nenhuma turma como catequista — fale com a coordenação da catequese.'
              ) : showClosedClasses ? (
                'Nenhuma turma cadastrada, nem ativa nem encerrada.'
              ) : stages.length === 0 ? (
                // Primeiro uso: a turma exige a etapa — orientar a começar por ela
                canManageStages ? (
                  <>
                    Comece cadastrando as etapas da catequese (ex.: Pré-Eucaristia, Eucaristia, Crisma). Depois crie as
                    turmas de cada etapa.{' '}
                    <button type="button" className="ui-link-button" onClick={() => setTab('stages')}>
                      Ir para Etapas
                    </button>
                  </>
                ) : (
                  'A paróquia ainda não tem etapas da catequese cadastradas. Peça à secretaria ou ao pároco para cadastrar as etapas; depois você cria as turmas aqui.'
                )
              ) : (
                <>
                  Nenhuma turma ativa — crie a primeira em “+ Nova Turma”.{' '}
                  <button type="button" className="ui-link-button" onClick={toggleShowClosedClasses}>
                    Ver turmas encerradas
                  </button>
                </>
              )}
            </div>
          )}
          {classes.length > 0 && classesForView.length === 0 && (
            <div className="cate-empty">
              {classesAttentionOnly
                ? 'Nenhuma turma com pendências neste filtro — desmarque “Pendências” ou troque o ano.'
                : `Nenhuma turma de ${classesYearFilter} — use “Turma de ${Number(classesYearFilter)}” numa turma do ano anterior para criar a virada.`}
            </div>
          )}
        </div>
      )}

      {tab === 'classes' && selectedClass && (
        <div className="cate-root">
          <button type="button" className="cate-back" onClick={closeClassDetail}>← Todas as turmas</button>

          <div className="cate-detail">
            <div className="cate-detail__head">
              <div className="cate-detail__title-row">
                <div>
                  <h2 className="cate-detail__title">
                    {selectedClass.name} · {selectedClass.year}
                    {selectedClass.status === 'INACTIVE' && (
                      <span className="cate-badge cate-badge--moved" style={{ marginLeft: 8, verticalAlign: 'middle' }}>Encerrada</span>
                    )}
                  </h2>
                  <p className="cate-detail__sub">
                    <strong>{selectedClass.stage.name}</strong>
                    {' · '}{selectedClass.community.name}
                    {' · '}
                    {selectedClass.weekday !== null && selectedClass.weekday !== undefined
                      ? WEEKDAYS[selectedClass.weekday]
                      : 'dia a definir'}
                    {selectedClass.time ? ` às ${selectedClass.time}` : ''}
                    {selectedClass.room ? ` · ${selectedClass.room}` : ''}
                  </p>
                </div>
              </div>

              {report && !reportLoading && (
                <div className="cate-team">
                  <span className="cate-team__label">Equipe</span>
                  {report.catechists.length === 0 && (
                    <span className="cate-team__empty">
                      Nenhum catequista — vincule pela pastoral da Catequese e use “+ Catequista”
                    </span>
                  )}
                  {report.catechists.map((catechist) => (
                    <span key={catechist.memberId} className="cate-chip">
                      <span className="cate-chip__avatar">{initials(catechist.fullName)}</span>
                      {catechist.fullName}
                      <span className="cate-chip__role">{catechist.role}</span>
                      {canManageSelected && (
                        <button
                          type="button"
                          className="cate-chip__remove"
                          title="Remover da turma"
                          aria-label={`Remover ${catechist.fullName} da turma`}
                          onClick={() => handleRemoveCatechist(catechist.memberId, catechist.fullName)}
                        >
                          <span aria-hidden="true">×</span>
                        </button>
                      )}
                    </span>
                  ))}
                  {canManageSelected && (
                    <button className="cate-btn cate-btn--ghost" onClick={() => void openCatechistModal()}>
                      + Catequista
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Turma que não abriu: sem a barra de ações (todas falhariam) */}
            {!reportError && (
            <div className="cate-toolbar">
              <div className="cate-toolbar__primary">
                {canManageSelected && (
                  <button
                    className="cate-btn cate-btn--primary"
                    onClick={() => {
                      // Sempre abre limpo — um "matricular mesmo assim" marcado num
                      // cancelamento anterior não pode vazar para a próxima matrícula
                      setEnrollForm({ memberId: '', waiveBaptism: false, overrideCapacity: false, unbaptized: false });
                      setShowEnrollModal(true);
                    }}
                  >
                    + Matricular
                  </button>
                )}
                <button className="cate-btn cate-btn--primary" onClick={() => setShowSessionModal(true)}>
                  + Encontro (chamada)
                </button>
                {selectedClass.capacity != null && (
                  <span className={`cate-seats ${selectedClass.isFull ? 'is-full' : ''}`}>
                    {selectedClass.isFull
                      ? `Lotada (${selectedClass.occupied ?? 0}/${selectedClass.capacity})`
                      : `${selectedClass.openSpots} vaga${selectedClass.openSpots === 1 ? '' : 's'} de ${selectedClass.capacity}`}
                  </span>
                )}
              </div>
              <div className="cate-toolbar__groups">
                <div className="cate-actiongroup">
                  <span className="cate-actiongroup__label">Turma</span>
                  <div className="cate-actiongroup__btns">
                    {canManageSelected && (
                      <button className="cate-btn" onClick={openEditClass}>
                        Editar
                      </button>
                    )}
                    <button
                      className="cate-btn"
                      onClick={() => {
                        // Sempre abre limpo — prévia de outra turma/período não vaza
                        setAgendaDates({});
                        setAgendaRange({ from: '', to: '' });
                        setShowAgendaModal(true);
                      }}
                    >
                      Gerar agenda
                    </button>
                    <button className="cate-btn" disabled={isBusy('topics')} onClick={() => void openTopicsModal()}>
                      {isBusy('topics') ? 'Abrindo…' : 'Planejar temas'}
                    </button>
                    {canManageSelected && (
                      <button className="cate-btn" title="Quais documentos a turma pede na inscrição e se são obrigatórios" onClick={() => void openDocReqModal()}>
                        Documentos da inscrição
                      </button>
                    )}
                  </div>
                </div>
                {canManageSelected && (
                <div className="cate-actiongroup">
                  <span className="cate-actiongroup__label">Ciclo do ano</span>
                  <div className="cate-actiongroup__btns">
                    {report && report.active > 0 && (
                      <button className="cate-btn" onClick={() => openBatchComplete()}>Concluir turma</button>
                    )}
                    {report && report.completed > 0 && (
                      <button className="cate-btn" disabled={isBusy('renewal')} onClick={() => void openRenewal()}>
                        {isBusy('renewal') ? 'Abrindo…' : 'Renovar / distribuir'}
                      </button>
                    )}
                    <button className="cate-btn" title="Criar a turma do ano seguinte, mantendo ou ajustando os catequistas" onClick={() => void openRollover(selectedClass)}>
                      Turma de {selectedClass.year + 1}
                    </button>
                    {selectedClass.status === 'INACTIVE' ? (
                      <button className="cate-btn" disabled={classStatusLock.busy} onClick={() => void handleReopenClass()}>
                        Reabrir turma
                      </button>
                    ) : (
                      <button
                        className="cate-btn"
                        title="Tira a turma da lista e da inscrição online; o histórico fica guardado"
                        disabled={classStatusLock.busy}
                        onClick={() => void handleCloseClass()}
                      >
                        Encerrar turma
                      </button>
                    )}
                    {report && report.total === 0 && (
                      <button
                        className="cate-btn cate-btn--danger"
                        title="Só para turma criada por engano, sem nenhuma matrícula"
                        disabled={classStatusLock.busy}
                        onClick={() => void handleDeleteClass()}
                      >
                        Excluir turma
                      </button>
                    )}
                  </div>
                </div>
                )}
                <div className="cate-actiongroup">
                  <span className="cate-actiongroup__label">Registros</span>
                  <div className="cate-actiongroup__btns">
                    <button className="cate-btn" onClick={() => void openSentNotices()}>
                      Avisos enviados
                    </button>
                    {canManageSelected && (
                      <button className="cate-btn" onClick={openFees}>
                        Taxas
                      </button>
                    )}
                    <button
                      className="cate-btn"
                      disabled={isBusy(`/catechesis/classes/${selectedClass.id}/roster.pdf`)}
                      onClick={() => downloadPdf(`/catechesis/classes/${selectedClass.id}/roster.pdf`, `lista_${selectedClass.name.replace(/\s+/g, '_').toLowerCase()}.pdf`)}
                    >
                      {isBusy(`/catechesis/classes/${selectedClass.id}/roster.pdf`) ? 'Gerando…' : 'Lista da turma'}
                    </button>
                    {report && report.completed > 0 && (
                      <button
                        className="cate-btn"
                        disabled={isBusy(`/catechesis/classes/${selectedClass.id}/certificates.pdf`)}
                        onClick={() => downloadPdf(`/catechesis/classes/${selectedClass.id}/certificates.pdf`, `certificados_${selectedClass.name.replace(/\s+/g, '_').toLowerCase()}.pdf`)}
                      >
                        {isBusy(`/catechesis/classes/${selectedClass.id}/certificates.pdf`) ? 'Gerando…' : 'Certificados (lote)'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
            )}

            {reportLoading && <div className="loading">Carregando a turma...</div>}
            {reportError && !reportLoading && (
              <ErrorState message={reportError} onRetry={() => void openClassDetail(selectedClass)} />
            )}

            {report && !reportLoading && (
              <>
                <div className="cate-stats">
                  <div className="cate-stat">
                    <div className="cate-stat__value">{report.total}</div>
                    <div className="cate-stat__label">Matriculados</div>
                  </div>
                  <div className="cate-stat">
                    <div className="cate-stat__value cate-stat__value--ok">{report.active}</div>
                    <div className="cate-stat__label">Ativos</div>
                  </div>
                  {report.pending > 0 && (
                    <div className="cate-stat">
                      <div className="cate-stat__value cate-stat__value--warn">{report.pending}</div>
                      <div className="cate-stat__label">Aguardando aprovação</div>
                    </div>
                  )}
                  {(report.waitlisted ?? 0) > 0 && (
                    <div className="cate-stat">
                      <div className="cate-stat__value cate-stat__value--warn">{report.waitlisted}</div>
                      <div className="cate-stat__label">Fila de espera</div>
                    </div>
                  )}
                  <div className="cate-stat">
                    <div className="cate-stat__value">{report.completed}</div>
                    <div className="cate-stat__label">Concluídos</div>
                  </div>
                  <div className="cate-stat">
                    <div className={`cate-stat__value${report.dropouts > 0 ? ' cate-stat__value--danger' : ''}`}>{report.dropouts}</div>
                    <div className="cate-stat__label">Desistências</div>
                  </div>
                  <div className="cate-stat">
                    <div className="cate-stat__value">{sessions.length}</div>
                    <div className="cate-stat__label">Encontros</div>
                  </div>
                </div>

                <div className="cate-body">
                  <section className="cate-sessioncard">
                    <div className="cate-section__head">
                      <h3 className="cate-section__title">Encontros</h3>
                      <button className="cate-btn" disabled={isBusy('grid')} onClick={() => void openAttendanceGrid()}>
                        {isBusy('grid') ? 'Abrindo…' : 'Folha de presença'}
                      </button>
                      {sessions.length > 0 && (
                        <div className="cate-filter" role="group" aria-label="Filtro de encontros">
                          <button
                            type="button"
                            aria-pressed={sessionsFilter === 'all'}
                            className={`cate-filter__opt${sessionsFilter === 'all' ? ' is-on' : ''}`}
                            onClick={() => setSessionsFilter('all')}
                          >
                            Todos ({sessions.length})
                          </button>
                          <button
                            type="button"
                            aria-pressed={sessionsFilter === 'open'}
                            className={`cate-filter__opt${sessionsFilter === 'open' ? ' is-on' : ''}`}
                            onClick={() => setSessionsFilter('open')}
                          >
                            Abertos ({sessions.filter((s) => s.marked === 0).length})
                          </button>
                          <button
                            type="button"
                            aria-pressed={sessionsFilter === 'done'}
                            className={`cate-filter__opt${sessionsFilter === 'done' ? ' is-on' : ''}`}
                            onClick={() => setSessionsFilter('done')}
                          >
                            Concluídos ({sessions.filter((s) => s.marked > 0).length})
                          </button>
                        </div>
                      )}
                      <span className="cate-section__hint">Clique num encontro para abrir/editar a chamada</span>
                    </div>
                    {sessions.length === 0 ? (
                      <div className="cate-empty">
                        Nenhum encontro ainda — use “+ Encontro (chamada)” ou gere a agenda do ano.
                      </div>
                    ) : (() => {
                      // Ordem crescente (o ano se lê da esquerda para a direita) + filtro
                      const visibleSessions = sessions
                        .filter((s) =>
                          sessionsFilter === 'all' ? true : sessionsFilter === 'open' ? s.marked === 0 : s.marked > 0,
                        )
                        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
                      if (visibleSessions.length === 0) {
                        return (
                          <div className="cate-empty">
                            {sessionsFilter === 'open'
                              ? 'Nenhum encontro aberto — todas as chamadas foram feitas 🎉'
                              : 'Nenhum encontro com chamada ainda.'}
                          </div>
                        );
                      }
                      // Recolhido mostra a linha em volta de HOJE (o encontro anterior e os
                      // próximos) — antes eram sempre os primeiros do ano, já passados
                      const todayKey = brasiliaDay(new Date().toISOString());
                      const nextIndex = visibleSessions.findIndex((s) => s.date.slice(0, 10) >= todayKey);
                      const windowStart =
                        nextIndex === -1
                          ? Math.max(0, visibleSessions.length - sessionsPerRow)
                          : Math.max(0, Math.min(nextIndex - 1, visibleSessions.length - sessionsPerRow));
                      const shownSessions = sessionsCollapsed
                        ? visibleSessions.slice(windowStart, windowStart + sessionsPerRow)
                        : visibleSessions;
                      return (
                      <>
                      <div className="cate-sessions" ref={sessionsGridRef}>
                        {shownSessions.map((session) => {
                          const d = new Date(session.date);
                          const fmt = (opts: Intl.DateTimeFormatOptions) =>
                            d.toLocaleDateString('pt-BR', { timeZone: 'UTC', ...opts });
                          return (
                            <div
                              key={session.id}
                              className={`cate-session${session.date.slice(0, 10) === todayKey ? ' is-today' : ''}${isBusy(`session:${session.id}`) ? ' is-busy' : ''}`}
                              role="button"
                              tabIndex={0}
                              aria-busy={isBusy(`session:${session.id}`) || undefined}
                              aria-label={`Encontro de ${fmt({ day: '2-digit', month: '2-digit', year: 'numeric' })}${session.date.slice(0, 10) === todayKey ? ' (hoje)' : ''} — abrir a chamada`}
                              title={fmt({ weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}
                              onClick={() => void openSessionAttendance(session)}
                              onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && void openSessionAttendance(session)}
                            >
                              <span className="cate-session__cal">
                                <span className="cate-session__cal-day">{fmt({ day: '2-digit' })}</span>
                                <span className="cate-session__cal-mon">
                                  {fmt({ month: 'short' }).replace('.', '')} {fmt({ year: '2-digit' })}
                                </span>
                              </span>
                              <span className="cate-session__main">
                                <span className={`cate-session__topic${session.topic ? '' : ' cate-session__topic--none'}`}>
                                  {session.topic || 'Sem tema'}
                                </span>
                                {session.marked === 0 ? (
                                  <span className="cate-session__badge cate-session__badge--todo">sem chamada</span>
                                ) : (
                                  <span className="cate-session__badge cate-session__badge--done">
                                    {session.present}/{session.marked} presentes
                                  </span>
                                )}
                              </span>
                              <span className="cate-session__actions">
                                <button
                                  type="button"
                                  className="cate-session__action"
                                  title="Editar encontro"
                                  aria-label={`Editar o encontro de ${fmt({ day: '2-digit', month: '2-digit', year: 'numeric' })}`}
                                  onClick={(e) => { e.stopPropagation(); handleEditSession(session); }}
                                >
                                  <span aria-hidden="true">✏️</span>
                                </button>
                                <button
                                  type="button"
                                  className="cate-session__action cate-session__action--danger"
                                  title="Excluir encontro"
                                  aria-label={`Excluir o encontro de ${fmt({ day: '2-digit', month: '2-digit', year: 'numeric' })}`}
                                  onClick={(e) => { e.stopPropagation(); void handleDeleteSession(session); }}
                                >
                                  <span aria-hidden="true">🗑</span>
                                </button>
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      {visibleSessions.length > sessionsPerRow && (
                        <button
                          type="button"
                          className="cate-sessions__expand"
                          aria-expanded={!sessionsCollapsed}
                          onClick={toggleSessionsCollapsed}
                        >
                          {sessionsCollapsed ? `⌄ Ver todos os ${visibleSessions.length} encontros ⌄` : '⌃ Recolher ⌃'}
                        </button>
                      )}
                      </>
                      );
                    })()}
                  </section>

                  <section>
                    <div className="cate-section__head">
                      <h3 className="cate-section__title">Catequizandos</h3>
                      {report.active + report.completed > 0 && (
                        <span className="cate-section__hint">
                          Conclusão: <strong>{report.completed}/{report.active + report.completed}</strong>
                        </span>
                      )}
                      {report.students.length > 0 && (
                        <div className="cate-filter" role="group" aria-label="Filtro de catequizandos">
                          <button
                            type="button"
                            aria-pressed={studentsFilter === 'current'}
                            className={`cate-filter__opt${studentsFilter === 'current' ? ' is-on' : ''}`}
                            onClick={() => setStudentsFilter('current')}
                          >
                            Na turma ({report.students.filter((s) => CURRENT_ENROLLMENT_STATUSES.includes(s.status)).length})
                          </button>
                          <button
                            type="button"
                            aria-pressed={studentsFilter === 'active'}
                            className={`cate-filter__opt${studentsFilter === 'active' ? ' is-on' : ''}`}
                            onClick={() => setStudentsFilter('active')}
                          >
                            Ativos ({report.active})
                          </button>
                          <button
                            type="button"
                            aria-pressed={studentsFilter === 'completed'}
                            className={`cate-filter__opt${studentsFilter === 'completed' ? ' is-on' : ''}`}
                            onClick={() => setStudentsFilter('completed')}
                          >
                            Concluídos ({report.completed})
                          </button>
                          <button
                            type="button"
                            aria-pressed={studentsFilter === 'all'}
                            className={`cate-filter__opt${studentsFilter === 'all' ? ' is-on' : ''}`}
                            onClick={() => setStudentsFilter('all')}
                          >
                            Todas ({report.students.length})
                          </button>
                          {(() => {
                            const unreadChats = report.students.filter(hasUnreadChat).length;
                            return unreadChats > 0 || studentsFilter === 'unread' ? (
                              <button
                                type="button"
                                aria-pressed={studentsFilter === 'unread'}
                                className={`cate-filter__opt cate-filter__opt--alert${studentsFilter === 'unread' ? ' is-on' : ''}`}
                                title="Só os catequizandos cuja família mandou mensagem ainda não lida"
                                onClick={() => setStudentsFilter('unread')}
                              >
                                {unreadChats === 1 ? '1 conversa com mensagem nova' : `${unreadChats} conversas com mensagem nova`}
                              </button>
                            ) : null;
                          })()}
                        </div>
                      )}
                      {report.students.some((s) => s.status === 'ACTIVE' || s.status === 'COMPLETED') && (
                        <button className="cate-btn" onClick={openBatchAssessment}>Parecer em lote</button>
                      )}
                    </div>
                    {report.students.length === 0 ? (
                      <div className="cate-empty">Nenhum catequizando matriculado ainda.</div>
                    ) : (
                      <div className="cate-table-wrap">
                        <table className="cate-table">
                          <thead>
                            <tr>
                              <th>Catequizando</th>
                              <th>Situação</th>
                              <th>Frequência</th>
                              <th>Documentos pendentes</th>
                              <th style={{ textAlign: 'right' }}>Ações</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(() => {
                              const visibleStudents = report.students.filter((s) =>
                                studentsFilter === 'all'
                                  ? true
                                  : studentsFilter === 'active'
                                    ? s.status === 'ACTIVE'
                                    : studentsFilter === 'completed'
                                      ? s.status === 'COMPLETED'
                                      : studentsFilter === 'unread'
                                        ? hasUnreadChat(s)
                                        : CURRENT_ENROLLMENT_STATUSES.includes(s.status),
                              );
                              if (visibleStudents.length === 0) {
                                const emptyMessage =
                                  studentsFilter === 'active'
                                    ? 'Nenhum catequizando ativo — todos já concluíram ou saíram da turma.'
                                    : studentsFilter === 'completed'
                                      ? 'Ninguém concluído ainda nesta turma.'
                                      : studentsFilter === 'unread'
                                        ? 'Nenhuma conversa com mensagem nova — as que você abriu já foram lidas.'
                                        : 'Ninguém ativo, concluído ou aguardando — as matrículas desta turma estão em “Todas”.';
                                return (
                                  <tr>
                                    <td colSpan={5} style={{ color: '#64748b', fontSize: '0.85rem' }}>{emptyMessage}</td>
                                  </tr>
                                );
                              }
                              return visibleStudents.map((student) => {
                              // Desistência de quem nunca chegou a ser matrícula (pendente/fila) = inscrição cancelada
                              const applicationCancelled = student.status === 'DROPPED_OUT' && !!student.cancelledBeforeApproval;
                              const st = applicationCancelled
                                ? { label: 'Inscrição cancelada', color: 'gray' }
                                : ENROLLMENT_STATUS[student.status] ?? { label: student.status, color: 'gray' };
                              const badgeClass = applicationCancelled
                                ? 'cate-badge--moved'
                                : STATUS_BADGE[student.status] ?? 'cate-badge--moved';
                              return (
                                <tr key={student.enrollmentId}>
                                  <td>
                                    <strong>{student.member.fullName}</strong>
                                    {student.imageConsent === false && (
                                      <span
                                        className="cate-noimage"
                                        title="A família NÃO autorizou o uso de imagem — preservar o catequizando em fotos e vídeos"
                                      >
                                        sem uso de imagem
                                      </span>
                                    )}
                                    {(student.imageConsent === null || student.imageConsent === undefined) &&
                                      CURRENT_ENROLLMENT_STATUSES.includes(student.status) && (
                                        <span
                                          className="cate-noimage cate-noimage--unknown"
                                          title="A família ainda não respondeu se autoriza o uso de imagem — não use fotos ou vídeos do catequizando até ela responder"
                                        >
                                          uso de imagem não respondido
                                        </span>
                                      )}
                                    {!student.guardianConsentAt && CURRENT_ENROLLMENT_STATUSES.includes(student.status) &&
                                      (canManageSelected ? (
                                        <button
                                          type="button"
                                          className="cate-noimage cate-noconsent"
                                          title="Sem termo LGPD do responsável registrado — clique para lançar o termo assinado em papel (o responsável também pode aceitar pelo app)"
                                          onClick={() => handlePaperConsent(student.enrollmentId, student.member.fullName)}
                                        >
                                          termo LGPD pendente
                                        </button>
                                      ) : (
                                        // Lançar o termo em papel é da coordenação: para o catequista, só o aviso
                                        <span
                                          className="cate-noimage cate-noconsent"
                                          title="Sem termo LGPD do responsável registrado — o responsável aceita pelo app ou a coordenação lança o termo assinado em papel"
                                        >
                                          termo LGPD pendente
                                        </span>
                                      ))}
                                    {student.contact && (
                                      <div style={{ fontSize: '0.76rem', color: '#64748b' }}>
                                        {student.contact.name ? `Responsável: ${student.contact.name}` : 'Contato próprio'}
                                        {student.contact.phone ? ` · Telefone: ${student.contact.phone}` : ''}
                                      </div>
                                    )}
                                  </td>
                                  <td>
                                    <span className={`cate-badge ${badgeClass}`}>
                                      {st.label}
                                      {student.status === 'WAITLISTED' && student.waitlistPosition ? ` · nº ${student.waitlistPosition}` : ''}
                                    </span>
                                    {(student.status === 'REJECTED' || student.status === 'DROPPED_OUT') && student.rejectionReason && (
                                      <div style={{ fontSize: '0.74rem', color: '#b91c1c', marginTop: 2 }}>
                                        Motivo: {student.rejectionReason}
                                      </div>
                                    )}
                                  </td>
                                  <td>
                                    {student.attendanceRate === null ? (
                                      <span style={{ color: 'var(--parish-text-muted)' }}>—</span>
                                    ) : (
                                      <span className="cate-freq">
                                        <span className="cate-freq__bar">
                                          <span
                                            className={`cate-freq__fill${student.attendanceRate < 60 ? ' cate-freq__fill--low' : ''}`}
                                            style={{ width: `${student.attendanceRate}%`, display: 'block' }}
                                          />
                                        </span>
                                        <span className="cate-freq__num">{student.attendanceRate}%</span>
                                      </span>
                                    )}
                                  </td>
                                  <td>
                                    {student.submittedDocs > 0 ? (
                                      <button
                                        className="cate-mini cate-mini--ok"
                                        onClick={() => openDocuments(student.enrollmentId, student.member.fullName)}
                                      >
                                        Conferir documento{student.submittedDocs > 1 ? 's' : ''} ({student.submittedDocs})
                                      </button>
                                    ) : (
                                      <>
                                        {student.unbaptized && (
                                          <span className={student.baptismReady ? 'cate-baptism cate-baptism--ready' : 'cate-baptism'}>
                                            {student.baptismReady
                                              ? 'Apto ao Batismo (1+ ano de catequese)'
                                              : `Preparação para o Batismo${
                                                  student.baptismSince
                                                    ? ` · desde ${new Date(student.baptismSince).toLocaleDateString('pt-BR', { month: '2-digit', year: 'numeric', timeZone: 'UTC' })}`
                                                    : ''
                                                }`}
                                          </span>
                                        )}
                                        {student.pendingDocuments ? (
                                          <span className="cate-doc-pending">{student.pendingDocuments}</span>
                                        ) : student.docsCount === 0 && !student.unbaptized ? (
                                          <span style={{ color: 'var(--parish-text-muted)' }}>—</span>
                                        ) : null}
                                        {student.docsCount > 0 && (
                                          <button
                                            className="cate-mini"
                                            style={{ marginLeft: student.pendingDocuments ? '0.4rem' : 0 }}
                                            onClick={() => openDocuments(student.enrollmentId, student.member.fullName)}
                                          >
                                            Histórico ({student.docsCount})
                                          </button>
                                        )}
                                      </>
                                    )}
                                  </td>
                                  <td>
                                    <div className="cate-row-actions">
                                      {(student.status === 'PENDING_APPROVAL' || student.status === 'WAITLISTED') && (
                                        <>
                                          <button
                                            type="button"
                                            className="cate-mini cate-mini--ok"
                                            disabled={approveLock.busy}
                                            onClick={async () => {
                                              // Aceite da fila é consciente: entra mesmo com a turma
                                              // cheia (+1 vaga acima do limite, auditado)
                                              if (
                                                student.status === 'WAITLISTED' &&
                                                !(await confirmAction({
                                                  title: `Aceitar ${student.member.fullName} da fila de espera${student.waitlistPosition ? ` (posição nº ${student.waitlistPosition})` : ''}?`,
                                                  text: 'Se a turma estiver cheia, entra mesmo assim (+1 vaga acima do limite).',
                                                  confirmLabel: 'Aceitar',
                                                }))
                                              ) {
                                                return;
                                              }
                                              void handleApprove(student.enrollmentId);
                                            }}
                                          >
                                            {approvingId === student.enrollmentId
                                              ? 'Aprovando…'
                                              : student.status === 'WAITLISTED'
                                                ? '✓ Aceitar da fila'
                                                : '✓ Aprovar'}
                                          </button>
                                          <button
                                            type="button"
                                            className="cate-mini cate-mini--danger"
                                            disabled={approveLock.busy}
                                            onClick={() => handleReject(student.enrollmentId, student.member.fullName)}
                                          >
                                            Recusar
                                          </button>
                                          <button
                                            className={`cate-mini${student.unreadMessages ? ' cate-mini--alert' : ''}`}
                                            title={student.unreadMessages ? 'A família mandou mensagem ainda não lida' : 'Conversa com a família'}
                                            onClick={() => void openChat(student.enrollmentId, student.member.fullName)}
                                          >
                                            {student.unreadMessages ? `Conversa · ${student.unreadMessages} nova${student.unreadMessages === 1 ? '' : 's'}` : 'Conversa'}
                                          </button>
                                        </>
                                      )}
                                      {(student.status === 'ACTIVE' || student.status === 'COMPLETED') && (
                                        <>
                                          <button
                                            className="cate-mini"
                                            disabled={isBusy(`assess:${student.enrollmentId}`)}
                                            onClick={() => void openAssessments(student.enrollmentId, student.member.fullName)}
                                          >
                                            {isBusy(`assess:${student.enrollmentId}`) ? 'Abrindo…' : 'Parecer'}
                                          </button>
                                          <button className="cate-mini" onClick={() => handleNotifyFamily(student.enrollmentId, student.member.fullName)}>
                                            Avisar
                                          </button>
                                          <button
                                            className={`cate-mini${student.unreadMessages ? ' cate-mini--alert' : ''}`}
                                            title={student.unreadMessages ? 'A família mandou mensagem ainda não lida' : 'Conversa com a família'}
                                            onClick={() => void openChat(student.enrollmentId, student.member.fullName)}
                                          >
                                            {student.unreadMessages ? `Conversa · ${student.unreadMessages} nova${student.unreadMessages === 1 ? '' : 's'}` : 'Conversa'}
                                          </button>
                                        </>
                                      )}
                                      {student.status === 'COMPLETED' && (
                                        <button
                                          className="cate-mini"
                                          disabled={isBusy(`/catechesis/enrollments/${student.enrollmentId}/certificate.pdf`)}
                                          onClick={() => downloadPdf(`/catechesis/enrollments/${student.enrollmentId}/certificate.pdf`, `certificado_${student.member.fullName.replace(/\s+/g, '_').toLowerCase()}.pdf`)}
                                        >
                                          {isBusy(`/catechesis/enrollments/${student.enrollmentId}/certificate.pdf`) ? 'Gerando…' : 'Certificado'}
                                        </button>
                                      )}
                                      {student.status === 'COMPLETED' && canManageSelected && (
                                        <button
                                          type="button"
                                          className="cate-mini"
                                          title="Concluído por engano? Volta a matrícula para ativa"
                                          disabled={isBusy(`reopen:${student.enrollmentId}`)}
                                          onClick={() => void handleReopenCompletion(student.enrollmentId, student.member.fullName)}
                                        >
                                          {isBusy(`reopen:${student.enrollmentId}`) ? 'Desfazendo…' : 'Desfazer conclusão'}
                                        </button>
                                      )}
                                      {student.status === 'ACTIVE' && (
                                        <>
                                          <button
                                            className="cate-mini"
                                            disabled={isBusy(`/catechesis/enrollments/${student.enrollmentId}/declaration.pdf`)}
                                            onClick={() => downloadPdf(`/catechesis/enrollments/${student.enrollmentId}/declaration.pdf`, `declaracao_${student.member.fullName.replace(/\s+/g, '_').toLowerCase()}.pdf`)}
                                          >
                                            {isBusy(`/catechesis/enrollments/${student.enrollmentId}/declaration.pdf`) ? 'Gerando…' : 'Declaração'}
                                          </button>
                                          {canManageSelected && (
                                          <button
                                            className="cate-mini cate-mini--ok"
                                            onClick={() => handleComplete(student.enrollmentId, student.member.fullName)}
                                          >
                                            Concluir
                                          </button>
                                          )}
                                          {canManageSelected && (
                                          <select
                                            className="cate-select"
                                            aria-label={`Transferir ${student.member.fullName} para outra turma`}
                                            // Controlado em "": o valor não fica preso após erro e a
                                            // mesma opção pode ser escolhida de novo
                                            value=""
                                            onChange={(e) => handleTransfer(student.enrollmentId, e.target.value, student.member.fullName)}
                                          >
                                            <option value="" disabled>Transferir…</option>
                                            {Object.entries(
                                              classes
                                                .filter((c) => c.id !== selectedClass.id && (c.status === undefined || c.status === 'ACTIVE'))
                                                .reduce<Record<string, CatechesisClass[]>>((acc, c) => {
                                                  (acc[c.stage.name] = acc[c.stage.name] ?? []).push(c);
                                                  return acc;
                                                }, {}),
                                            ).map(([stageName, group]) => (
                                              <optgroup key={stageName} label={stageName}>
                                                {group.map((c) => (
                                                  <option key={c.id} value={c.id} disabled={!!c.isFull}>
                                                    {c.name} · {c.year}
                                                    {c.capacity != null
                                                      ? c.isFull
                                                        ? ' — lotada'
                                                        : ` — ${c.openSpots} vaga${c.openSpots === 1 ? '' : 's'}`
                                                      : ''}
                                                  </option>
                                                ))}
                                              </optgroup>
                                            ))}
                                          </select>
                                          )}
                                        </>
                                      )}
                                      {canManageSelected &&
                                        (student.status === 'ACTIVE' ||
                                          student.status === 'PENDING_APPROVAL' ||
                                          student.status === 'WAITLISTED') && (
                                          <button
                                            type="button"
                                            className="cate-mini cate-mini--danger"
                                            title="Registrar que o catequizando saiu da turma"
                                            onClick={() => handleDropOut(student.enrollmentId, student.member.fullName, student.status)}
                                          >
                                            Desistência
                                          </button>
                                        )}
                                    </div>
                                  </td>
                                </tr>
                              );
                              });
                            })()}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {showStageModal && (
        <div className="module-modal-overlay" {...stageDialog.overlayProps}>
          <div className="module-modal" {...stageDialog.dialogProps}>
            <ModalCloseButton onClick={() => void stageDialog.requestClose()} />
            <h2 {...stageDialog.titleProps}>{editingStageId ? 'Editar etapa' : 'Nova Etapa de Catequese'}</h2>
            <form onSubmit={handleCreateStage}>
              {editingStageId && editingStageHasClasses && (
                <p className="cate-modal-note">
                  Esta etapa já tem turmas. Mudar o sacramento vale para as próximas conclusões — quem já concluiu
                  continua com o que foi registrado.
                </p>
              )}
              <div className="form-group">
                <label htmlFor="etapa-nome">Nome *</label>
                <input id="etapa-nome" type="text" required value={stageForm.name} onChange={(e) => setStageForm({ ...stageForm, name: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="etapa-ordem">Ordem</label>
                  <input id="etapa-ordem" type="number" value={stageForm.ordering} onChange={(e) => setStageForm({ ...stageForm, ordering: Number(e.target.value) })} />
                </div>
                <div className="form-group">
                  <label htmlFor="etapa-sacramento">Sacramento gerado</label>
                  <select id="etapa-sacramento" value={stageForm.sacramentType} onChange={(e) => setStageForm({ ...stageForm, sacramentType: e.target.value })}>
                    <option value="">Nenhum</option>
                    {Object.entries(SACRAMENT_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-group">
                <span id="etapa-cor-rotulo" className="cate-field-label">Cor do tempo (cartões e listas)</span>
                <span className="cate-color-picker" role="group" aria-labelledby="etapa-cor-rotulo">
                  {STAGE_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      title={STAGE_COLOR_NAMES[color] ?? color}
                      aria-label={`Cor ${STAGE_COLOR_NAMES[color] ?? color}`}
                      aria-pressed={stageForm.color === color}
                      className={`cate-color-swatch${stageForm.color === color ? ' is-on' : ''}`}
                      style={{ background: color }}
                      onClick={() => setStageForm({ ...stageForm, color })}
                    />
                  ))}
                  <button
                    type="button"
                    title="Sem cor"
                    aria-label="Sem cor"
                    aria-pressed={!stageForm.color}
                    className={`cate-color-swatch cate-color-swatch--none${!stageForm.color ? ' is-on' : ''}`}
                    onClick={() => setStageForm({ ...stageForm, color: '' })}
                  >
                    ×
                  </button>
                </span>
              </div>
              <div className="form-group">
                <label htmlFor="etapa-descricao">Descrição</label>
                <textarea id="etapa-descricao" rows={3} value={stageForm.description} onChange={(e) => setStageForm({ ...stageForm, description: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void stageDialog.requestClose()}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={stageLock.busy} busyLabel={editingStageId ? 'Salvando…' : 'Criando…'}>
                  {editingStageId ? 'Salvar' : 'Criar'}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showClassModal && (
        <div className="module-modal-overlay" {...classDialog.overlayProps}>
          <div className="module-modal" {...classDialog.dialogProps}>
            <ModalCloseButton onClick={() => void classDialog.requestClose()} />
            <h2 {...classDialog.titleProps}>Nova Turma</h2>
            {stages.length === 0 && (
              <p className="cate-modal-note">
                {canManageStages
                  ? 'A turma precisa de uma etapa. Cadastre primeiro as etapas da catequese (ex.: Pré-Eucaristia, Eucaristia, Crisma) na aba Etapas.'
                  : 'A turma precisa de uma etapa, e a paróquia ainda não tem nenhuma. Peça à secretaria ou ao pároco para cadastrar as etapas da catequese.'}
                {canManageStages && (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="ui-link-button"
                      onClick={() => {
                        setShowClassModal(false);
                        setTab('stages');
                      }}
                    >
                      Ir para Etapas
                    </button>
                  </>
                )}
              </p>
            )}
            <form onSubmit={handleCreateClass}>
              <div className="form-group">
                <label htmlFor="turma-nome">Nome da turma *</label>
                <input id="turma-nome" type="text" required value={classForm.name} onChange={(e) => setClassForm({ ...classForm, name: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="turma-ano">Ano *</label>
                  <input id="turma-ano" type="number" required value={classForm.year} onChange={(e) => setClassForm({ ...classForm, year: Number(e.target.value) })} />
                </div>
                <div className="form-group">
                  <label htmlFor="turma-etapa">Etapa *</label>
                  <select id="turma-etapa" required value={classForm.stageId} onChange={(e) => setClassForm({ ...classForm, stageId: e.target.value })}>
                    <option value="">Selecione</option>
                    {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
              </div>
              {wideCommunityScope ? (
                <div className="form-group">
                  <label className="cate-field-label" htmlFor="turma-comunidade-busca">Comunidade *</label>
                  <CommunitySearchSelect
                    id="turma-comunidade-busca"
                    value={classForm.communityId}
                    placeholder="Escolha a comunidade"
                    searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                    onChange={(id) => setClassForm({ ...classForm, communityId: id, room: '' })}
                  />
                </div>
              ) : (
                <div className="form-group">
                  <label htmlFor="turma-comunidade">Comunidade *</label>
                  <select id="turma-comunidade" required value={classForm.communityId} onChange={(e) => setClassForm({ ...classForm, communityId: e.target.value })}>
                    <option value="">Selecione</option>
                    {coordCommunities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {communitiesFailed && (
                    <ErrorState compact message="Não foi possível carregar as comunidades." onRetry={() => void loadCommunities()} />
                  )}
                </div>
              )}
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="turma-dia">Dia da semana</label>
                  <select id="turma-dia" value={classForm.weekday} onChange={(e) => setClassForm({ ...classForm, weekday: e.target.value })}>
                    <option value="">A definir</option>
                    {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="turma-horario">Horário</label>
                  <TimeInput id="turma-horario" value={classForm.time} onChange={(value) => setClassForm({ ...classForm, time: value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="cate-field-label" htmlFor="turma-sala">Sala/local</label>
                  <RoomSelect
                    id="turma-sala"
                    communityId={classForm.communityId || undefined}
                    value={classForm.room}
                    onChange={(room) => setClassForm({ ...classForm, room })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="turma-vagas">Vagas (inscrição online)</label>
                  <input
                    id="turma-vagas"
                    type="number"
                    min={1}
                    placeholder="Sem limite"
                    value={classForm.capacity}
                    onChange={(e) => setClassForm({ ...classForm, capacity: e.target.value })}
                  />
                </div>
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void classDialog.requestClose()}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={classLock.busy} busyLabel="Criando…" disabled={stages.length === 0}>
                  Criar
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showEnrollModal && selectedClass && (
        <div className="module-modal-overlay" {...enrollDialog.overlayProps}>
          <div className="module-modal" {...enrollDialog.dialogProps}>
            <ModalCloseButton onClick={() => void enrollDialog.requestClose()} />
            <h2 {...enrollDialog.titleProps}>Matricular em {selectedClass.name}</h2>
            {selectedClass.capacity != null && (
              <p className={`cate-seats-note ${selectedClass.isFull ? 'is-full' : ''}`}>
                {selectedClass.isFull
                  ? `Turma lotada — ${selectedClass.occupied ?? 0}/${selectedClass.capacity} vagas ocupadas.`
                  : `${selectedClass.openSpots} de ${selectedClass.capacity} vaga${selectedClass.capacity === 1 ? '' : 's'} disponíveis.`}
              </p>
            )}
            <form onSubmit={handleEnroll}>
              <div className="form-group">
                <label className="cate-field-label" htmlFor="matricula-catequizando">Catequizando (membro) *</label>
                <MemberPickerSelect
                  id="matricula-catequizando"
                  serverSearch
                  localOptions={[]}
                  value={enrollForm.memberId}
                  onChange={(memberId) => setEnrollForm({ ...enrollForm, memberId })}
                  placeholder="Busque o catequizando pelo nome"
                  showBirthAndGuardian
                />
              </div>
              <label className="form-check">
                <input
                  type="checkbox"
                  checked={enrollForm.unbaptized}
                  onChange={(e) => setEnrollForm({ ...enrollForm, unbaptized: e.target.checked })}
                />
                Ainda não foi batizado(a) — entra em preparação para o Batismo (1 ano de catequese antes de receber o sacramento)
              </label>
              {!enrollForm.unbaptized && (
                <label className="form-check">
                  <input
                    type="checkbox"
                    checked={enrollForm.waiveBaptism}
                    onChange={(e) => setEnrollForm({ ...enrollForm, waiveBaptism: e.target.checked })}
                  />
                  Dispensar comprovação de Batismo (ex.: etapa de preparação para o próprio Batismo)
                </label>
              )}
              {selectedClass.isFull && (
                <label className="form-check">
                  <input
                    type="checkbox"
                    checked={enrollForm.overrideCapacity}
                    onChange={(e) => setEnrollForm({ ...enrollForm, overrideCapacity: e.target.checked })}
                  />
                  Matricular mesmo assim, acima do limite de vagas
                </label>
              )}
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void enrollDialog.requestClose()}>Cancelar</button>
                <SubmitButton
                  className="btn-submit"
                  busy={enrollLock.busy}
                  busyLabel="Matriculando…"
                  disabled={!!selectedClass.isFull && !enrollForm.overrideCapacity}
                >
                  Matricular
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showEditClassModal && selectedClass && (
        <div className="module-modal-overlay" {...editClassDialog.overlayProps}>
          <div className="module-modal" {...editClassDialog.dialogProps}>
            <ModalCloseButton onClick={() => void editClassDialog.requestClose()} />
            <h2 {...editClassDialog.titleProps}>Editar {selectedClass.name}</h2>
            <p style={{ fontSize: '0.85rem', color: '#64748b', margin: '0 0 0.8rem' }}>
              Etapa e comunidade não mudam aqui (para trocar a etapa, use transferência/renovação).
            </p>
            <form onSubmit={handleUpdateClass}>
              <div className="form-group">
                <label htmlFor="editar-turma-nome">Nome da turma *</label>
                <input id="editar-turma-nome" type="text" required value={editClassForm.name} onChange={(e) => setEditClassForm({ ...editClassForm, name: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="editar-turma-ano">Ano *</label>
                  <input id="editar-turma-ano" type="number" required value={editClassForm.year} onChange={(e) => setEditClassForm({ ...editClassForm, year: Number(e.target.value) })} />
                </div>
                <div className="form-group">
                  <label htmlFor="editar-turma-vagas">Vagas</label>
                  <input
                    id="editar-turma-vagas"
                    type="number"
                    min={1}
                    placeholder="Sem limite"
                    value={editClassForm.capacity}
                    onChange={(e) => setEditClassForm({ ...editClassForm, capacity: e.target.value })}
                  />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="editar-turma-dia">Dia da semana</label>
                  <select id="editar-turma-dia" value={editClassForm.weekday} onChange={(e) => setEditClassForm({ ...editClassForm, weekday: e.target.value })}>
                    <option value="">A definir</option>
                    {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="editar-turma-horario">Horário</label>
                  <TimeInput id="editar-turma-horario" value={editClassForm.time} onChange={(value) => setEditClassForm({ ...editClassForm, time: value })} />
                </div>
              </div>
              <div className="form-group">
                <label className="cate-field-label" htmlFor="editar-turma-sala">Sala/local</label>
                <RoomSelect
                  id="editar-turma-sala"
                  communityId={selectedClass.communityId}
                  value={editClassForm.room}
                  onChange={(room) => setEditClassForm({ ...editClassForm, room })}
                />
              </div>
              <p style={{ fontSize: '0.8rem', color: '#64748b', margin: '0 0 0.8rem' }}>
                Deixe as vagas em branco para turma sem limite. O limite vale para a inscrição online e para a matrícula na secretaria.
              </p>

              <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '0.7rem 0.9rem', marginBottom: '0.6rem' }}>
                <strong style={{ fontSize: '0.85rem' }}>Inscrições online</strong>
                <label className="form-check" style={{ marginTop: 6 }}>
                  <input
                    type="checkbox"
                    checked={editClassForm.enrollmentOpen}
                    onChange={(e) => setEditClassForm({ ...editClassForm, enrollmentOpen: e.target.checked })}
                  />
                  Inscrições abertas (desligue no fim do ano — a turma some da inscrição do app)
                </label>
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="editar-turma-abertura">Abrem em (opcional)</label>
                    <DateInput
                      id="editar-turma-abertura"
                      value={editClassForm.enrollmentOpensAt}
                      onChange={(value) => setEditClassForm({ ...editClassForm, enrollmentOpensAt: value })}
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="editar-turma-encerramento">Encerram em (opcional)</label>
                    <DateInput
                      id="editar-turma-encerramento"
                      value={editClassForm.enrollmentClosesAt}
                      onChange={(value) => setEditClassForm({ ...editClassForm, enrollmentClosesAt: value })}
                    />
                  </div>
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="editar-turma-lotada">Quando a turma estiver cheia</label>
                  <select
                    id="editar-turma-lotada"
                    value={editClassForm.fullBehavior}
                    onChange={(e) => setEditClassForm({ ...editClassForm, fullBehavior: e.target.value as 'WAITLIST' | 'BLOCK' })}
                  >
                    <option value="WAITLIST">Aceitar em fila de espera (a coordenação decide, abrindo +1 vaga)</option>
                    <option value="BLOCK">Bloquear — avisar que a turma não aceita mais inscrições no ano</option>
                  </select>
                </div>
              </div>

              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void editClassDialog.requestClose()}>Cancelar</button>
                <button type="submit" className="btn-submit" disabled={savingClass}>{savingClass ? 'Salvando…' : 'Salvar'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showWindowModal && (
        <div className="module-modal-overlay" {...windowDialog.overlayProps}>
          <div className="module-modal" {...windowDialog.dialogProps}>
            <ModalCloseButton onClick={() => void windowDialog.requestClose()} />
            <h2 {...windowDialog.titleProps}>Janela de inscrições em lote</h2>
            <p style={{ fontSize: '0.85rem', color: '#64748b', margin: '0 0 0.9rem' }}>
              Aplica de uma vez a todas as turmas ativas do recorte. Campos deixados em branco ou em “não alterar” não mexem no
              que cada turma já tem.
            </p>
            <form onSubmit={submitWindow}>
              <div className="form-row">
                {windowCommunities.length > 1 && (
                  <div className="form-group">
                    <label htmlFor="janela-comunidade">Comunidade</label>
                    <select
                      id="janela-comunidade"
                      value={windowForm.communityId}
                      onChange={(e) => setWindowForm({ ...windowForm, communityId: e.target.value })}
                      required
                    >
                      <option value="">Selecione</option>
                      {windowCommunities.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="form-group">
                  <label htmlFor="janela-ano">Ano das turmas</label>
                  <select
                    id="janela-ano"
                    value={windowForm.year}
                    onChange={(e) => setWindowForm({ ...windowForm, year: Number(e.target.value) })}
                  >
                    {windowYears.map((y) => (
                      <option key={y} value={y}>
                        {y}
                        {classes.some((k) => k.year === y && k.communityId === windowForm.communityId) ? '' : ' (sem turmas ainda)'}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="janela-etapa">Etapa</label>
                  <select id="janela-etapa" value={windowForm.stageId} onChange={(e) => setWindowForm({ ...windowForm, stageId: e.target.value })}>
                    <option value="">Todas as etapas</option>
                    {stages.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <p style={{ fontSize: '0.82rem', margin: '0 0 0.5rem', color: windowTargets.length ? '#0f172a' : '#64748b' }}>
                <strong>{windowTargets.length}</strong> turma(s) ativa(s) serão afetadas
                {windowTargets.length
                  ? `: ${windowTargets.slice(0, 4).map((k) => k.name).join(', ')}${windowTargets.length > 4 ? '…' : ''}`
                  : ' — ainda não há turmas de ' + windowForm.year + '; o padrão vale para as que forem criadas.'}
              </p>
              {currentPreset && (
                <p style={{ fontSize: '0.8rem', margin: '0 0 0.8rem', color: '#075aa9' }}>
                  Padrão atual de {currentPreset.year}
                  {currentPreset.stage ? ` (${currentPreset.stage.name})` : ''}: {presetSummary(currentPreset)}.{' '}
                  <button
                    type="button"
                    style={{ background: 'none', border: 'none', padding: 0, color: '#c53b42', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}
                    onClick={() => void removePreset(currentPreset)}
                  >
                    Remover padrão
                  </button>
                </p>
              )}

              <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '0.7rem 0.9rem', marginBottom: '0.6rem' }}>
                <strong style={{ fontSize: '0.85rem' }}>Inscrições online</strong>
                <div className="form-row" style={{ marginTop: 6 }}>
                  <div className="form-group">
                    <label htmlFor="janela-situacao">Situação</label>
                    <select
                      id="janela-situacao"
                      value={windowForm.open}
                      onChange={(e) => setWindowForm({ ...windowForm, open: e.target.value as 'keep' | 'open' | 'closed' })}
                    >
                      <option value="keep">Não alterar</option>
                      <option value="open">Abertas</option>
                      <option value="closed">Fechadas (somem da inscrição do app)</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="janela-abertura">Abrem em</label>
                    <DateInput id="janela-abertura" value={windowForm.opensAt} onChange={(value) => setWindowForm({ ...windowForm, opensAt: value })} />
                  </div>
                  <div className="form-group">
                    <label htmlFor="janela-encerramento">Encerram em</label>
                    <DateInput id="janela-encerramento" value={windowForm.closesAt} onChange={(value) => setWindowForm({ ...windowForm, closesAt: value })} />
                  </div>
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="janela-lotada">Quando a turma estiver cheia</label>
                  <select
                    id="janela-lotada"
                    value={windowForm.fullBehavior}
                    onChange={(e) => setWindowForm({ ...windowForm, fullBehavior: e.target.value as '' | 'WAITLIST' | 'BLOCK' })}
                  >
                    <option value="">Não alterar</option>
                    <option value="WAITLIST">Aceitar em fila de espera (a coordenação decide, abrindo +1 vaga)</option>
                    <option value="BLOCK">Bloquear — avisar que a turma não aceita mais inscrições no ano</option>
                  </select>
                </div>
              </div>

              <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '0.7rem 0.9rem', marginBottom: '0.6rem' }}>
                <strong style={{ fontSize: '0.85rem' }}>Vagas por turma</strong>
                <div className="form-row" style={{ marginTop: 6 }}>
                  <div className="form-group">
                    <label htmlFor="janela-vagas-modo">Como definir</label>
                    <select
                      id="janela-vagas-modo"
                      value={windowForm.capacityMode}
                      onChange={(e) => setWindowForm({ ...windowForm, capacityMode: e.target.value as 'keep' | 'fixed' | 'current' })}
                    >
                      <option value="keep">Não alterar</option>
                      <option value="fixed">Mesmo limite para todas</option>
                      <option value="current">Número atual de catequizandos de cada turma</option>
                    </select>
                  </div>
                  {windowForm.capacityMode === 'fixed' && (
                    <div className="form-group">
                      <label htmlFor="janela-vagas">Limite de vagas</label>
                      <input
                        id="janela-vagas"
                        type="number"
                        min={1}
                        placeholder="Ex.: 20"
                        value={windowForm.capacity}
                        onChange={(e) => setWindowForm({ ...windowForm, capacity: e.target.value })}
                        required
                      />
                    </div>
                  )}
                </div>
                {windowForm.capacityMode === 'current' && (
                  <p style={{ fontSize: '0.8rem', color: '#64748b', margin: '0 0 0.6rem' }}>
                    Cada turma recebe como limite o que já tem hoje (matriculados + inscrições aguardando aprovação) — fecha
                    novas vagas sem tirar ninguém. Turma sem catequizandos fica sem limite.
                  </p>
                )}
                <label className="form-check">
                  <input
                    type="checkbox"
                    checked={windowForm.onlyWithoutCapacity}
                    onChange={(e) => setWindowForm({ ...windowForm, onlyWithoutCapacity: e.target.checked })}
                    disabled={windowForm.capacityMode === 'keep'}
                  />
                  Só nas turmas que ainda não têm limite (preserva as exceções já ajustadas)
                </label>
              </div>

              <label className="form-check" style={{ margin: '0.4rem 0 0.2rem' }}>
                <input type="checkbox" checked={saveAsDefault} onChange={(e) => setSaveAsDefault(e.target.checked)} />
                Guardar como padrão de {windowForm.year}
                {windowStageName ? ` (${windowStageName})` : ''} — turmas novas desse ano já nascem com estes ajustes (cada uma continua
                editável)
              </label>

              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void windowDialog.requestClose()} disabled={savingWindow}>Cancelar</button>
                <button type="submit" className="btn-submit" disabled={savingWindow || !windowForm.communityId}>
                  {savingWindow
                    ? 'Aplicando…'
                    : windowTargets.length === 0
                      ? `Guardar padrão de ${windowForm.year}`
                      : saveAsDefault
                        ? `Aplicar a ${windowTargets.length} turma(s) e guardar padrão`
                        : `Aplicar a ${windowTargets.length} turma(s)`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showCatechistModal && selectedClass && (
        <div className="module-modal-overlay" {...catechistDialog.overlayProps}>
          <div className="module-modal" {...catechistDialog.dialogProps}>
            <ModalCloseButton onClick={() => void catechistDialog.requestClose()} />
            <h2 {...catechistDialog.titleProps}>Adicionar catequista</h2>
            <p style={{ fontSize: '0.85rem', color: '#64748b', margin: '0 0 0.8rem' }}>
              Só aparecem membros vinculados à pastoral da Catequese desta comunidade.
            </p>
            <form onSubmit={handleAddCatechist}>
              <div className="form-group">
                <label htmlFor="catequista-membro">Membro *</label>
                {eligibleCatechists === null ? (
                  <p style={{ color: '#64748b', fontSize: '0.9rem' }}>Carregando membros da pastoral...</p>
                ) : eligibleCatechists.length === 0 ? (
                  <p style={{ color: '#d97706', fontSize: '0.9rem' }}>
                    Nenhum membro disponível — vincule os catequistas à pastoral da Catequese na aba Pastorais.
                  </p>
                ) : (
                  <select id="catequista-membro" required value={catechistForm.memberId} onChange={(e) => setCatechistForm({ ...catechistForm, memberId: e.target.value })}>
                    <option value="">Selecione</option>
                    {eligibleCatechists.map((m) => <option key={m.id} value={m.id}>{m.fullName}</option>)}
                  </select>
                )}
              </div>
              <div className="form-group">
                <label htmlFor="catequista-funcao">Função</label>
                <input id="catequista-funcao" type="text" value={catechistForm.role} onChange={(e) => setCatechistForm({ ...catechistForm, role: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void catechistDialog.requestClose()}>Cancelar</button>
                <SubmitButton
                  className="btn-submit"
                  busy={catechistLock.busy}
                  busyLabel="Adicionando…"
                  disabled={!eligibleCatechists || eligibleCatechists.length === 0}
                >
                  Adicionar
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showSessionModal && selectedClass && (
        <div className="module-modal-overlay" {...sessionDialog.overlayProps}>
          <div className="module-modal" {...sessionDialog.dialogProps}>
            <ModalCloseButton onClick={() => void sessionDialog.requestClose()} />
            <h2 {...sessionDialog.titleProps}>Novo encontro</h2>
            <form onSubmit={handleCreateSession}>
              <div className="form-group">
                <label htmlFor="encontro-data">Data *</label>
                <DateInput id="encontro-data" required value={sessionForm.date} onChange={(value) => setSessionForm({ ...sessionForm, date: value })} />
              </div>
              <div className="form-group">
                <label htmlFor="encontro-tema">Tema</label>
                <input id="encontro-tema" type="text" value={sessionForm.topic} onChange={(e) => setSessionForm({ ...sessionForm, topic: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void sessionDialog.requestClose()}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={sessionLock.busy} busyLabel="Registrando…">
                  {sessionForm.date > brasiliaDay(new Date().toISOString()) ? 'Agendar encontro' : 'Registrar e abrir chamada'}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {docTarget && (
        <div className="module-modal-overlay" {...docDialog.overlayProps}>
          <div className="module-modal" {...docDialog.dialogProps} style={{ maxWidth: 680 }}>
            <ModalCloseButton onClick={() => void docDialog.requestClose()} />
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span {...docDialog.titleProps}>Documentos · {docTarget.fullName}</span>
              <button
                type="button"
                className="cate-mini"
                aria-label="Atualizar documentos"
                title="Atualizar (a conferência automática roda em segundos)"
                onClick={() => {
                  void refreshDocList(docTarget.enrollmentId);
                  if (selectedClass) refreshDocReqs(selectedClass.id);
                }}
              >
                <span aria-hidden="true">↻</span>
              </button>
            </h2>
            <p style={{ fontSize: '0.85rem', color: '#64748b', margin: '0 0 0.8rem' }}>
              Documento <strong>aceito fica armazenado</strong> no prontuário da matrícula (e some junto dela);
              documento <strong>recusado é apagado</strong> na hora. A <strong>conferência automática 🤖</strong>, quando
              ligada na paróquia e autorizada pela família, envia o arquivo para leitura por IA de provedor externo (Anthropic, nos EUA), usada só
              para esta conferência e conforme os termos do provedor, e compara nome e nascimento com o cadastro; a decisão final é <strong>sempre da equipe</strong> — trate o resultado
              como sugestão.
            </p>
            <input
              ref={docFileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              style={{ display: 'none' }}
              onChange={(e) => void handleDocFileChosen(e)}
            />

            {docReqsError && (
              <p style={{ color: '#b45309', fontSize: '0.85rem' }}>
                Não foi possível carregar o que a turma pede —{' '}
                <button type="button" className="link-button" onClick={() => selectedClass && refreshDocReqs(selectedClass.id)}>
                  tentar de novo
                </button>
              </p>
            )}
            {docReqs && docReqs.length > 0 && docList !== null && (
              <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '0.6rem 0.8rem', marginBottom: '0.8rem', background: '#f8fafc' }}>
                <strong style={{ fontSize: '0.82rem', color: '#475569' }}>O que a turma pede{docReqs[0]?.isDefault ? ' (padrão)' : ''}:</strong>
                {docReqs.map((req) => {
                  const docs = (docList ?? []).filter((d) => d.kind.toLowerCase() === req.kind.toLowerCase());
                  const verified = docs.find((d) => d.status === 'VERIFIED');
                  const submitted = docs.find((d) => d.status === 'SUBMITTED');
                  // SUBMITTED tem precedência: reenvio novo não pode ficar
                  // escondido atrás de um "✓ conferido" antigo
                  const state = submitted
                    ? submitted.declaration
                      ? { label: 'declaração aguarda aceite', cls: 'cate-badge--waiting' }
                      : { label: 'aguarda conferência', cls: 'cate-badge--waiting' }
                    : verified
                      ? verified.declaration === 'NOT_HAVE'
                        ? { label: 'não tem (aceito)', cls: 'cate-badge--done' }
                        : verified.declaration === 'OTHER_DENOMINATION'
                          ? { label: 'outra denominação (aceito)', cls: 'cate-badge--done' }
                          : { label: '✓ conferido', cls: 'cate-badge--done' }
                      : docs.some((d) => d.status === 'REJECTED')
                        ? { label: 'recusado — pedir de novo', cls: 'cate-badge--out' }
                        : { label: 'faltando', cls: 'cate-badge--out' };
                  return (
                    <div key={req.kind} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '0.3rem 0' }}>
                      <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>
                        {req.kind}
                        {req.required && <span style={{ color: '#b91c1c', fontSize: '0.7rem', fontWeight: 700 }}> · obrigatório</span>}
                      </span>
                      <span className={`cate-badge ${state.cls}`}>{state.label}</span>
                      {!verified && !submitted && (
                        <span style={{ display: 'flex', gap: 4, marginLeft: 'auto' }}>
                          <button className="cate-mini" disabled={uploadingDoc} onClick={() => startDocUpload(req.kind)}>
                            Enviar arquivo
                          </button>
                          {req.allowNotHave && (
                            <button className="cate-mini" disabled={uploadingDoc} onClick={() => void handleDeclare(req.kind, 'NOT_HAVE')}>
                              Não tem
                            </button>
                          )}
                          {req.allowOtherDenomination && (
                            <button className="cate-mini" disabled={uploadingDoc} onClick={() => void handleDeclare(req.kind, 'OTHER_DENOMINATION')}>
                              Outra denominação…
                            </button>
                          )}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {docList === null && <div className="loading">Carregando...</div>}
            {docList !== null && docList.length === 0 && (
              <p style={{ color: '#64748b' }}>Nenhum documento enviado ainda.</p>
            )}
            {(docList ?? []).map((doc) => (
              <div
                key={doc.id}
                style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '0.7rem 0.9rem', marginBottom: '0.6rem' }}
              >
                <strong>{doc.kind}</strong>
                {doc.declaration ? (
                  <span style={{ color: '#b45309', fontSize: '0.84rem', fontWeight: 600 }}>
                    {' '}· {doc.declaration === 'NOT_HAVE' ? 'Declarou que NÃO TEM o documento' : `Batismo em outra denominação: ${doc.denomination}`}
                  </span>
                ) : (
                  <span style={{ color: '#64748b', fontSize: '0.82rem' }}>
                    {' '}· {doc.fileName} · {(doc.sizeBytes / 1024 / 1024).toFixed(1)} MB ·{' '}
                    {new Date(doc.createdAt).toLocaleDateString('pt-BR')}
                  </span>
                )}
                {!doc.declaration && doc.status === 'SUBMITTED' && (
                  <div style={{ marginTop: 4 }}>
                    {doc.autoCheckStatus === 'MATCH' && (
                      <span style={{ fontSize: '0.78rem', color: '#15803d', fontWeight: 600 }}>🤖 {doc.autoCheckNotes}</span>
                    )}
                    {doc.autoCheckStatus === 'MISMATCH' && (
                      <>
                        <span style={{ fontSize: '0.78rem', color: '#b45309', fontWeight: 700 }}>🤖 {doc.autoCheckNotes}</span>
                        {(doc.extractedName || doc.extractedBirthDate) && (
                          <button
                            className="cate-mini"
                            style={{ marginLeft: 6 }}
                            onClick={() => void handleApplyCorrection(doc)}
                          >
                            Corrigir cadastro pelo documento
                          </button>
                        )}
                      </>
                    )}
                    {doc.autoCheckStatus === 'UNREADABLE' && (
                      <span style={{ fontSize: '0.78rem', color: '#64748b' }}>🤖 {doc.autoCheckNotes}</span>
                    )}
                    {doc.autoCheckStatus === 'SKIPPED' && (
                      <span style={{ fontSize: '0.78rem', color: 'var(--parish-text-muted)' }} title={doc.autoCheckNotes ?? undefined}>🤖 sem conferência automática</span>
                    )}
                    {!doc.autoCheckStatus && (
                      <span style={{ fontSize: '0.78rem', color: 'var(--parish-text-muted)' }}>🤖 conferindo automaticamente… (↻ para atualizar)</span>
                    )}
                  </div>
                )}
                <div style={{ marginTop: '0.45rem', display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  {!doc.declaration && doc.hasFile && doc.status !== 'SUBMITTED' && (
                    <button className="cate-mini" onClick={() => openDocumentFile(doc.id)}>Ver arquivo</button>
                  )}
                  {doc.status === 'SUBMITTED' && (
                    <>
                      {!doc.declaration && (
                        <button className="cate-mini" onClick={() => openDocumentFile(doc.id)}>Ver arquivo</button>
                      )}
                      <button
                        className="cate-mini cate-mini--ok"
                        disabled={reviewingDoc === doc.id}
                        onClick={() => handleReviewDocument(doc.id, true)}
                      >
                        {doc.declaration ? '✓ Aceitar declaração' : '✓ Conferido (dar baixa)'}
                      </button>
                      <button
                        className="cate-mini cate-mini--danger"
                        disabled={reviewingDoc === doc.id}
                        onClick={() => handleReviewDocument(doc.id, false)}
                      >
                        Recusar
                      </button>
                    </>
                  )}
                  {doc.status === 'VERIFIED' && (
                    <span className="cate-badge cate-badge--done">
                      {doc.declaration === 'OTHER_DENOMINATION'
                        ? 'Aceito — batismo registrado na ficha'
                        : doc.declaration === 'NOT_HAVE'
                          ? 'Declaração aceita'
                          : 'Conferido'}{' '}
                      em {doc.reviewedAt ? new Date(doc.reviewedAt).toLocaleDateString('pt-BR') : '—'}
                    </span>
                  )}
                  {doc.status === 'REJECTED' && (
                    <span className="cate-badge cate-badge--out">
                      Recusado{doc.reviewNotes ? ` — ${doc.reviewNotes}` : ''}
                    </span>
                  )}
                </div>
              </div>
            ))}
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => void docDialog.requestClose()}>Fechar</button>
            </div>
          </div>
        </div>
      )}

      {showDocReqModal && selectedClass && (
        <div className="module-modal-overlay" {...docReqDialog.overlayProps}>
          <div className="module-modal" {...docReqDialog.dialogProps} style={{ maxWidth: 640 }}>
            <ModalCloseButton onClick={() => void docReqDialog.requestClose()} />
            <h2 {...docReqDialog.titleProps}>Documentos da inscrição · {selectedClass.name}</h2>
            <p style={{ fontSize: '0.85rem', color: '#64748b', margin: '0 0 0.8rem' }}>
              O que a turma pede na matrícula. <strong>Obrigatório</strong> = precisa ser resolvido;{' '}
              <strong>“não tenho”</strong> = a família pode declarar que o catequizando não tem o documento;{' '}
              <strong>outra denominação</strong> = aceita batismo de outra igreja cristã (a equipe aceita ou recusa).
            </p>
            <form onSubmit={handleSaveDocReq}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 300, overflowY: 'auto' }}>
                {docReqItems.map((item, index) => (
                  <div key={index} style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid #e2e8f0', borderRadius: 10, padding: '0.45rem 0.6rem', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      required
                      maxLength={80}
                      placeholder="Nome do documento"
                      aria-label={`Nome do documento ${index + 1}`}
                      value={item.kind}
                      style={{ flex: '1 1 180px', minWidth: 140 }}
                      onChange={(e) => setDocReqItems(docReqItems.map((it, i) => (i === index ? { ...it, kind: e.target.value } : it)))}
                    />
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.78rem', margin: 0 }}>
                      <input
                        type="checkbox"
                        checked={item.required}
                        style={{ width: 'auto' }}
                        onChange={(e) => setDocReqItems(docReqItems.map((it, i) => (i === index ? { ...it, required: e.target.checked } : it)))}
                      />
                      obrigatório
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.78rem', margin: 0 }}>
                      <input
                        type="checkbox"
                        checked={item.allowNotHave}
                        style={{ width: 'auto' }}
                        onChange={(e) => setDocReqItems(docReqItems.map((it, i) => (i === index ? { ...it, allowNotHave: e.target.checked } : it)))}
                      />
                      aceita “não tenho”
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.78rem', margin: 0 }}>
                      <input
                        type="checkbox"
                        checked={item.allowOtherDenomination}
                        style={{ width: 'auto' }}
                        onChange={(e) => setDocReqItems(docReqItems.map((it, i) => (i === index ? { ...it, allowOtherDenomination: e.target.checked } : it)))}
                      />
                      outra denominação
                    </label>
                    <button
                      type="button"
                      className="cate-chip__remove"
                      aria-label={`Remover ${item.kind || 'documento'}`}
                      title="Remover documento"
                      onClick={() => setDocReqItems(docReqItems.filter((_, i) => i !== index))}
                    >
                      <span aria-hidden="true">🗑</span>
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="btn-small"
                style={{ marginTop: 8 }}
                disabled={docReqItems.length >= 12}
                onClick={() => setDocReqItems([...docReqItems, { kind: '', required: false, allowNotHave: false, allowOtherDenomination: false }])}
              >
                + Adicionar documento
              </button>
              <p style={{ fontSize: '0.78rem', color: 'var(--parish-text-muted)', margin: '8px 0 0' }}>
                Padrão sugerido: Certidão de nascimento (obrigatório) · CPF (aceita “não tenho”) · Certidão de
                Batismo (aceita “não tenho” e outra denominação).
              </p>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void docReqDialog.requestClose()}>Cancelar</button>
                <button type="submit" className="btn-submit" disabled={savingDocReq || loadingDocReq || docReqItems.length === 0}>
                  {loadingDocReq ? 'Carregando…' : savingDocReq ? 'Salvando…' : 'Salvar documentos'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showBatchAssessment && selectedClass && report && (
        <div className="module-modal-overlay" {...batchAssessmentDialog.overlayProps}>
          <div className="module-modal" {...batchAssessmentDialog.dialogProps} style={{ maxWidth: 640 }}>
            <ModalCloseButton onClick={() => void batchAssessmentDialog.requestClose()} />
            <h2 {...batchAssessmentDialog.titleProps}>Parecer em lote · {selectedClass.name}</h2>
            <p style={{ fontSize: '0.85rem', color: '#64748b', margin: '0 0 0.8rem' }}>
              O mesmo período, conceito e texto valem para todos os selecionados. Quem já tem parecer
              neste período terá o texto <strong>substituído</strong>. Cada família recebe o aviso do
              próprio catequizando.
            </p>
            <form onSubmit={handleSaveBatchAssessment}>
              <div className="checklist" style={{ maxHeight: 180, overflowY: 'auto', marginBottom: '0.8rem' }}>
                {report.students
                  .filter((student) => student.status === 'ACTIVE' || student.status === 'COMPLETED')
                  .map((student) => (
                    <label key={student.enrollmentId}>
                      <input
                        type="checkbox"
                        checked={!!batchSelection[student.enrollmentId]}
                        onChange={(e) =>
                          setBatchSelection({ ...batchSelection, [student.enrollmentId]: e.target.checked })
                        }
                      />
                      {student.member.fullName}
                      {student.status === 'COMPLETED' ? ' (concluído)' : ''}
                    </label>
                  ))}
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="parecer-lote-periodo">Período *</label>
                  <input
                    id="parecer-lote-periodo"
                    type="text"
                    required
                    placeholder="1º semestre 2026"
                    value={batchForm.period}
                    onChange={(e) => setBatchForm({ ...batchForm, period: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="parecer-lote-conceito">Conceito</label>
                  <select id="parecer-lote-conceito" value={batchForm.rating} onChange={(e) => setBatchForm({ ...batchForm, rating: e.target.value })}>
                    <option value="">Sem conceito</option>
                    {Object.entries(RATING_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="parecer-lote-texto">Parecer * (o mesmo texto para todos — as famílias veem no app)</label>
                <textarea
                  id="parecer-lote-texto"
                  rows={4}
                  required
                  maxLength={2000}
                  value={batchForm.notes}
                  onChange={(e) => setBatchForm({ ...batchForm, notes: e.target.value })}
                />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void batchAssessmentDialog.requestClose()}>Cancelar</button>
                <button type="submit" className="btn-submit" disabled={savingBatch}>
                  {savingBatch
                    ? 'Salvando...'
                    : `Salvar para ${Object.values(batchSelection).filter(Boolean).length} catequizando(s)`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {assessmentTarget && (
        <div className="module-modal-overlay" {...assessmentDialog.overlayProps}>
          <div className="module-modal" {...assessmentDialog.dialogProps}>
            <ModalCloseButton onClick={() => void assessmentDialog.requestClose()} />
            <h2 {...assessmentDialog.titleProps}>Pareceres · {assessmentTarget.fullName}</h2>
            {assessments.length === 0 && <p style={{ color: '#666' }}>Nenhum parecer registrado ainda.</p>}
            {assessments.map((assessment) => (
              <div key={assessment.id} style={{ borderLeft: '3px solid #0a5cab', padding: '0.4rem 0.8rem', marginBottom: '0.6rem' }}>
                <strong>{assessment.period}</strong>
                {assessment.rating ? ` · ${RATING_LABELS[assessment.rating] ?? assessment.rating}` : ''}
                <p style={{ margin: '0.25rem 0 0', fontSize: '0.92rem' }}>{assessment.notes}</p>
              </div>
            ))}
            <form onSubmit={handleSaveAssessment}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="parecer-periodo">Período *</label>
                  <input
                    id="parecer-periodo"
                    type="text"
                    required
                    placeholder="1º semestre 2026"
                    value={assessmentForm.period}
                    onChange={(e) => setAssessmentForm({ ...assessmentForm, period: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="parecer-conceito">Conceito</label>
                  <select id="parecer-conceito" value={assessmentForm.rating} onChange={(e) => setAssessmentForm({ ...assessmentForm, rating: e.target.value })}>
                    <option value="">Sem conceito</option>
                    {Object.entries(RATING_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="parecer-texto">Parecer do catequista * (a família vê no app)</label>
                <textarea
                  id="parecer-texto"
                  rows={4}
                  required
                  maxLength={2000}
                  value={assessmentForm.notes}
                  onChange={(e) => setAssessmentForm({ ...assessmentForm, notes: e.target.value })}
                />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void assessmentDialog.requestClose()}>Fechar</button>
                <button type="submit" className="btn-submit" disabled={savingAssessment}>
                  {savingAssessment ? 'Salvando...' : 'Salvar parecer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showFees && selectedClass && (
        <div className="module-modal-overlay" {...feesDialog.overlayProps}>
          <div className="module-modal" {...feesDialog.dialogProps} style={{ maxWidth: 720 }}>
            <ModalCloseButton onClick={() => void feesDialog.requestClose()} />
            <h2 {...feesDialog.titleProps}>Taxas de material · {selectedClass.name}</h2>
            <form onSubmit={handleCreateFee}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="taxa-descricao">Descrição *</label>
                  <input
                    id="taxa-descricao"
                    type="text"
                    required
                    placeholder="Material 2026"
                    value={feeForm.description}
                    onChange={(e) => setFeeForm({ ...feeForm, description: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="taxa-valor">Valor (R$) *</label>
                  <input
                    id="taxa-valor"
                    type="number"
                    min={1}
                    step="0.01"
                    required
                    value={feeForm.amount}
                    onChange={(e) => setFeeForm({ ...feeForm, amount: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="taxa-vencimento">Vencimento</label>
                  <DateInput id="taxa-vencimento" value={feeForm.dueDate} onChange={(value) => setFeeForm({ ...feeForm, dueDate: value })} />
                </div>
              </div>
              {editingFeeId ? (
                <div className="cate-fee-edit-actions">
                  <SubmitButton className="btn-small success" busy={feeLock.busy}>
                    Salvar correção (avisa as famílias)
                  </SubmitButton>
                  <button type="button" className="btn-small" disabled={feeLock.busy} onClick={cancelFeeEdit}>
                    Cancelar correção
                  </button>
                </div>
              ) : (
                <SubmitButton className="btn-small success" busy={feeLock.busy} busyLabel="Criando…">
                  + Criar taxa (avisa as famílias)
                </SubmitButton>
              )}
            </form>
            {classFees === null && !feesLoadError && <LoadingState compact label="Carregando as taxas…" />}
            {feesLoadError && (
              <ErrorState compact message={feesLoadError} onRetry={() => void loadClassFees()} />
            )}
            {classFees && classFees.length > 0 && (
              <button
                type="button"
                className="btn-small"
                style={{ marginTop: '0.6rem' }}
                onClick={() => downloadCsv(`/catechesis/classes/${selectedClass.id}/fees/export.csv`, `taxas_${selectedClass.name.replace(/\s+/g, '_').toLowerCase()}.csv`)}
              >
                Exportar CSV
              </button>
            )}
            {classFees && classFees.length === 0 && (
              <p style={{ color: '#666', marginTop: '0.8rem' }}>
                Nenhuma taxa nesta turma — o recurso é opcional e só aparece para as famílias se você criar.
              </p>
            )}
            {(classFees ?? []).map((fee) => (
              <div key={fee.id} style={{ marginTop: '1rem' }}>
                <h3 style={{ margin: '0 0 0.3rem' }}>
                  {fee.description} · {money(fee.amount)}
                  {fee.dueDate ? ` · vence ${new Date(fee.dueDate).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}` : ''}
                </h3>
                {/* Corrigir/excluir só sem nenhum pagamento ou isenção (a API recusa depois) */}
                {fee.paidCount === 0 && fee.waivedCount === 0 && fee.othersCount === 0 && (
                  <div className="cate-fee-edit-actions">
                    <button type="button" className="btn-small" disabled={feeLock.busy} onClick={() => startFeeEdit(fee)}>
                      Corrigir taxa
                    </button>
                    <button type="button" className="btn-small danger" disabled={feeLock.busy} onClick={() => void handleDeleteFee(fee)}>
                      Excluir taxa
                    </button>
                  </div>
                )}
                <p style={{ fontSize: '0.85rem', color: '#666', margin: '0 0 0.4rem' }}>
                  Arrecadado: <strong>{money(fee.collected)}</strong> · {fee.paidCount} pago(s) ·{' '}
                  {fee.waivedCount} isento(s) · {fee.pendingCount} pendente(s)
                  {fee.othersCount > 0 && (
                    <> · + {money(fee.othersCollected)} de {fee.othersCount} catequizando(s) que saíram da turma</>
                  )}
                </p>
                <div className="table-container">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Catequizando</th>
                        <th>Situação</th>
                        <th>Ações</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fee.students.map((student) => (
                        <tr key={student.enrollmentId}>
                          <td>{student.fullName}</td>
                          <td>
                            {student.status === 'PAID' && (
                              <span className="status-badge green">
                                Pago {student.method ? `(${student.method})` : ''}
                              </span>
                            )}
                            {student.status === 'WAIVED' && <span className="status-badge gray">Isento</span>}
                            {student.status === 'PENDING' && <span className="status-badge yellow">Pendente</span>}
                          </td>
                          <td className="actions-cell">
                            {student.status === 'PENDING' && (
                              <>
                                <button className="btn-small success" onClick={() => void handleFeePayment(fee.id, student.enrollmentId, student.fullName, false)}>
                                  Registrar pagamento
                                </button>
                                <button className="btn-small" onClick={() => void handleFeePayment(fee.id, student.enrollmentId, student.fullName, true)}>
                                  Isentar
                                </button>
                              </>
                            )}
                            {student.status === 'PAID' && student.paymentId && (
                              <button
                                className="btn-small"
                                disabled={isBusy(`/catechesis/fees/payments/${student.paymentId}/receipt.pdf`)}
                                onClick={() => downloadPdf(`/catechesis/fees/payments/${student.paymentId}/receipt.pdf`, `recibo_${student.fullName.replace(/\s+/g, '_').toLowerCase()}.pdf`)}
                              >
                                {isBusy(`/catechesis/fees/payments/${student.paymentId}/receipt.pdf`) ? 'Gerando…' : 'Recibo'}
                              </button>
                            )}
                            {canManageSelected && student.paymentId && (student.status === 'PAID' || student.status === 'WAIVED') && (
                              <button
                                type="button"
                                className="btn-small danger"
                                disabled={isBusy(`undo-payment:${student.paymentId}`)}
                                onClick={() => void handleUndoFeePayment(student.paymentId!, student.fullName, student.status === 'WAIVED')}
                              >
                                {isBusy(`undo-payment:${student.paymentId}`)
                                  ? 'Desfazendo…'
                                  : student.status === 'WAIVED'
                                    ? 'Desfazer isenção'
                                    : 'Desfazer pagamento'}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => void feesDialog.requestClose()}>Fechar</button>
            </div>
          </div>
        </div>
      )}

      {showAgendaModal && selectedClass && (
        <div className="module-modal-overlay" {...agendaDialog.overlayProps}>
          <div className="module-modal" {...agendaDialog.dialogProps}>
            <ModalCloseButton onClick={() => void agendaDialog.requestClose()} />
            <h2 {...agendaDialog.titleProps}>Gerar agenda do ano · {selectedClass.name}</h2>
            <p style={{ fontSize: '0.9rem', color: '#666' }}>
              Todos os encontros de{' '}
              <strong>
                {selectedClass.weekday !== null && selectedClass.weekday !== undefined
                  ? WEEKDAYS[selectedClass.weekday]
                  : 'dia a definir'}
              </strong>{' '}
              no período. Feriados nacionais já vêm identificados e desmarcados (remarque se
              houver encontro); desmarque também os recessos da paróquia — as famílias recebem um
              único aviso-resumo.
            </p>
            <div className="form-row">
              <div className="form-group">
                <label htmlFor="agenda-inicio">Início *</label>
                <DateInput id="agenda-inicio" value={agendaRange.from} onChange={(value) => { setAgendaRange({ ...agendaRange, from: value }); setAgendaDates({}); }} />
              </div>
              <div className="form-group">
                <label htmlFor="agenda-fim">Fim *</label>
                <DateInput id="agenda-fim" value={agendaRange.to} onChange={(value) => { setAgendaRange({ ...agendaRange, to: value }); setAgendaDates({}); }} />
              </div>
            </div>
            <button type="button" className="btn-small" onClick={buildAgendaPreview}>Gerar prévia</button>
            {Object.keys(agendaDates).length > 0 && (
              <div className="checklist" style={{ maxHeight: 260, overflowY: 'auto', marginTop: '0.75rem' }}>
                {Object.keys(agendaDates).sort().map((date) => {
                  const holiday = holidayLabel(date);
                  return (
                    <label key={date}>
                      <input
                        type="checkbox"
                        checked={agendaDates[date]}
                        onChange={(e) => setAgendaDates({ ...agendaDates, [date]: e.target.checked })}
                      />
                      {new Date(date).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })}
                      {holiday && (
                        <span style={{ color: '#b05a12', fontWeight: 600 }}> — 🎉 {holiday}</span>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => void agendaDialog.requestClose()}>Cancelar</button>
              {Object.keys(agendaDates).length > 0 && (
                <button type="button" className="btn-submit" disabled={generatingAgenda} onClick={handleGenerateAgenda}>
                  {generatingAgenda
                    ? 'Criando...'
                    : `Criar ${Object.values(agendaDates).filter(Boolean).length} encontro(s)`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {gridData && selectedClass && (() => {
        const markMap = new Map(gridData.marks.map((m) => [`${m.sessionId}:${m.enrollmentId}`, m]));
        const dirtyCount = Object.keys(gridDraft).length;
        // Estado EFETIVO da célula: rascunho por cima do que está gravado
        const effectiveState = (sessionId: string, enrollmentId: string): GridCellState =>
          gridDraft[`${sessionId}:${enrollmentId}`] ?? gridStateOf(markMap.get(`${sessionId}:${enrollmentId}`));
        return (
          <div className="cate-board-overlay" {...gridDialog.dialogProps}>
            <div className="cate-board__top">
              <div>
                <strong className="cate-board__title" {...gridDialog.titleProps}>
                  Folha de presença · {selectedClass.name} ({selectedClass.year})
                </strong>
                <span className="cate-board__count">
                  Clique na célula: presente → atraso → falta → falta justificada → limpar · nada grava até “Salvar chamada” ·
                  ao salvar, a família é avisada das faltas do encontro de hoje
                </span>
              </div>
              <div className="cate-board__topbtns">
                {dirtyCount > 0 && (
                  <button type="button" className="cate-btn" disabled={gridSaving} onClick={() => setGridDraft({})}>
                    Descartar
                  </button>
                )}
                <button type="button" className="cate-btn" disabled={gridSaving} onClick={() => void gridDialog.requestClose()}>
                  Fechar
                </button>
                <button
                  type="button"
                  className="cate-btn cate-btn--primary"
                  disabled={gridSaving || dirtyCount === 0}
                  onClick={() => void saveGridDraft()}
                >
                  {gridSaving ? 'Salvando…' : `Salvar chamada (${dirtyCount})`}
                </button>
              </div>
            </div>
            {gridData.sessions.length === 0 ? (
              <p className="cate-board__emptycol">Nenhum encontro criado ainda — use “+ Encontro (chamada)” ou gere a agenda do ano.</p>
            ) : (
              <div className="cate-gridwrap">
                <table className="cate-gridtable">
                  <thead>
                    <tr>
                      <th className="cate-gridtable__name">Catequizando</th>
                      {gridData.sessions.map((session) => (
                        <th key={session.id} title={session.topic || undefined}>
                          {new Date(session.date).toLocaleDateString('pt-BR', { timeZone: 'UTC', day: '2-digit', month: '2-digit' })}
                        </th>
                      ))}
                      <th className="cate-gridtable__pct">%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gridData.students.map((student) => {
                      let presentCount = 0;
                      let markedCount = 0;
                      gridData.sessions.forEach((session) => {
                        const state = effectiveState(session.id, student.enrollmentId);
                        if (state !== 'empty') {
                          markedCount += 1;
                          if (state === 'present' || state === 'late') presentCount += 1;
                        }
                      });
                      const pct = markedCount === 0 ? null : Math.round((presentCount / markedCount) * 100);
                      return (
                        <tr key={student.enrollmentId}>
                          <td className="cate-gridtable__name">
                            {student.member.fullName}
                            {student.status === 'COMPLETED' && <span className="cate-gridtable__done"> · concluído</span>}
                          </td>
                          {gridData.sessions.map((session) => {
                            const key = `${session.id}:${student.enrollmentId}`;
                            const mark = markMap.get(key);
                            const state = effectiveState(session.id, student.enrollmentId);
                            const dirty = key in gridDraft;
                            const visual: Record<GridCellState, { cls: string; label: string; title: string }> = {
                              empty: { cls: '', label: '·', title: 'Sem chamada — clique para marcar presente' },
                              present: { cls: ' is-p', label: 'P', title: 'Presente — clique para marcar atraso' },
                              late: { cls: ' is-p is-late', label: 'P🕒', title: 'Presente com atraso — clique para marcar falta' },
                              absent: { cls: ' is-f', label: 'F', title: 'Falta — clique para marcar falta justificada' },
                              justified: { cls: ' is-j', label: 'FJ', title: 'Falta justificada — clique para limpar o lançamento' },
                            };
                            const v = visual[state];
                            return (
                              <td key={session.id}>
                                <span className="cate-cellwrap">
                                  <button
                                    type="button"
                                    className={`cate-cell${v.cls}${dirty ? ' is-dirty' : ''}`}
                                    disabled={gridSaving}
                                    title={dirty ? `${v.title} · alteração não salva` : v.title}
                                    onClick={() => cycleGridCell(session.id, student.enrollmentId, mark)}
                                  >
                                    {v.label}
                                  </button>
                                  {state === 'justified' && (
                                    <button
                                      type="button"
                                      className={`cate-cell__clip${mark?.hasCertificate ? ' has-file' : ''}`}
                                      title={mark?.hasCertificate ? 'Visualizar o atestado anexado' : 'Anexar atestado desta falta (grava na hora)'}
                                      onClick={() =>
                                        mark?.hasCertificate
                                          ? void openAbsenceCertificate(session.id, student.enrollmentId)
                                          : promptGridCertificate(session.id, student.enrollmentId)
                                      }
                                    >
                                      📎
                                    </button>
                                  )}
                                </span>
                              </td>
                            );
                          })}
                          <td className="cate-gridtable__pct">{pct === null ? '—' : `${pct}%`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td className="cate-gridtable__name">Presentes</td>
                      {gridData.sessions.map((session) => {
                        let present = 0;
                        let marked = 0;
                        gridData.students.forEach((student) => {
                          const state = effectiveState(session.id, student.enrollmentId);
                          if (state !== 'empty') {
                            marked += 1;
                            if (state === 'present' || state === 'late') present += 1;
                          }
                        });
                        return (
                          <td key={session.id} className="cate-gridtable__total">
                            {marked === 0 ? '—' : `${present}/${marked}`}
                          </td>
                        );
                      })}
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
            <p className="cate-grid__legend">
              <span className="cate-cell is-p cate-cell--legend">P</span> presente
              <span className="cate-cell is-p is-late cate-cell--legend">P🕒</span> atraso
              <span className="cate-cell is-f cate-cell--legend">F</span> falta
              <span className="cate-cell is-j cate-cell--legend">FJ</span> falta justificada
              <span className="cate-cell__clip has-file cate-cell--legend">📎</span> atestado
              <span className="cate-cell is-dirty cate-cell--legend">·</span> não salvo
            </p>
            {isBusy('cert') && <LoadingState compact label="Enviando o atestado…" />}
            <input
              type="file"
              hidden
              ref={gridCertInputRef}
              accept="image/jpeg,image/png,image/webp,application/pdf"
              onChange={(e) => void handleGridCertificateFile(e)}
            />
          </div>
        );
      })()}

      {renewalEmpty && renewal && selectedClass && (
        <div className="module-modal-overlay" {...renewalEmptyDialog.overlayProps}>
          <div className="module-modal" {...renewalEmptyDialog.dialogProps}>
            <ModalCloseButton onClick={() => void renewalEmptyDialog.requestClose()} />
            <h2 {...renewalEmptyDialog.titleProps}>Renovar turma · {selectedClass.name}</h2>
            {!renewal.nextStage ? (
              <p>
                Esta é a última etapa do itinerário ({renewal.stage.name}) — não há próxima etapa
                cadastrada para renovar.
              </p>
            ) : renewal.targetClasses.length === 0 ? (
              <p>
                Próxima etapa: <strong>{renewal.nextStage.name}</strong>. Nenhuma turma ativa dessa
                etapa nesta comunidade — na aba <strong>“Encerramento do ano”</strong>, use{' '}
                <strong>Criar</strong> na turma dessa etapa para gerar a versão do ano novo
                (mantendo ou trocando os catequistas) e depois volte aqui para distribuir.
              </p>
            ) : (
              <p>Nenhum catequizando concluído nesta turma para renovar.</p>
            )}
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => void renewalEmptyDialog.requestClose()}>Fechar</button>
            </div>
          </div>
        </div>
      )}

      {renewal && selectedClass && renewal.nextStage && renewal.targetClasses.length > 0 && renewal.students.length > 0 && (() => {
        const placedBefore = renewal.students.filter((s) => s.alreadyEnrolledIn || placedLocalIds[s.enrollmentId]).length;
        const draftCount = Object.keys(renewalDraft).length;
        const selectedCount = Object.entries(renewalSelection).filter(([id, on]) => on && !renewalDraft[id]).length;
        const originCards = renewal.students.filter((s) => !renewalDraft[s.enrollmentId]);
        const nextColor = renewal.nextStage!.color ?? undefined;
        // Filtro de ano de destino: na virada, 2026 conclui e 2027 recebe.
        // O ano seguinte entra SEMPRE como opção, mesmo sem turmas criadas —
        // selecioná-lo mostra o aviso de criar as turmas do ano novo
        const targetYears = [...new Set([selectedClass.year + 1, ...renewal.targetClasses.map((t) => t.year)])].sort(
          (a, b) => b - a,
        );
        const visibleTargets = boardYearFilter === 'all' ? renewal.targetClasses : renewal.targetClasses.filter((t) => t.year === boardYearFilter);
        const hiddenDraftCount = Object.values(renewalDraft).filter((tgt) => !visibleTargets.some((t) => t.id === tgt)).length;
        return (
          <div
            className="cate-board-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="Distribuir concluídos"
            ref={boardRef}
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                if (!renewing) void closeBoard();
              } else if (e.key === 'Tab') {
                // Trap simples: Tab circula dentro do overlay
                const focusables = boardRef.current?.querySelectorAll<HTMLElement>(
                  'button:not(:disabled), [href], input, select, textarea',
                );
                if (focusables && focusables.length) {
                  const first = focusables[0];
                  const last = focusables[focusables.length - 1];
                  if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                  } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                  }
                }
              }
            }}
          >
            <div className="cate-board__top">
              <div>
                <strong className="cate-board__title">
                  Distribuir concluídos · {selectedClass.name} ({selectedClass.year}) → {renewal.nextStage!.name}
                </strong>
                <span className="cate-board__count">
                  {placedBefore > 0 ? `${placedBefore} já realocado(s) · ` : ''}
                  {draftCount} em rascunho — nada é gravado até confirmar
                  {hiddenDraftCount > 0 ? ` · ${hiddenDraftCount} em coluna(s) de outro ano (oculta)` : ''}
                  {draftCount === 0 ? ' · arraste os nomes para as turmas' : ''}
                </span>
              </div>
              <div className="cate-filter" role="group" aria-label="Ano das turmas de destino">
                {targetYears.map((year) => (
                  <button
                    key={year}
                    type="button"
                    aria-pressed={boardYearFilter === year}
                    className={`cate-filter__opt${boardYearFilter === year ? ' is-on' : ''}`}
                    onClick={() => setBoardYearFilter(year)}
                  >
                    Destino {year}
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={boardYearFilter === 'all'}
                  className={`cate-filter__opt${boardYearFilter === 'all' ? ' is-on' : ''}`}
                  onClick={() => setBoardYearFilter('all')}
                >
                  Todos
                </button>
              </div>
              <div className="cate-board__topbtns">
                <button type="button" className="cate-btn" disabled={!draftMoves.length || renewing} onClick={undoLastMove}>
                  Desfazer
                </button>
                <button type="button" className="cate-btn" disabled={renewing} onClick={() => void closeBoard()}>
                  Fechar
                </button>
                <button
                  type="button"
                  className="cate-btn cate-btn--primary"
                  disabled={renewing || draftCount === 0}
                  onClick={() => void handleConfirmBoard()}
                >
                  {renewing ? 'Gravando…' : `Confirmar distribuição (${draftCount})`}
                </button>
              </div>
            </div>
            <div className="cate-board__cols">
              <div
                className={`cate-board__col${dragOverCol === 'origin' ? ' is-dragover' : ''}`}
                onDragOver={(e) => {
                  // A origem só recebe cards que estão em alguma coluna destino
                  if (dragIdsRef.current.some((id) => renewalDraft[id])) dragOverColumn(e, 'origin');
                }}
                onDragLeave={(e) => dragLeaveColumn(e, 'origin')}
                onDrop={(e) => {
                  e.preventDefault();
                  const ids = dragIdsRef.current;
                  endDrag();
                  returnToOrigin(ids);
                }}
              >
                <div className="cate-board__colhead">
                  {renewal.stage.color && <span className="cate-stage-dot" style={{ background: renewal.stage.color }} />}
                  <strong>Concluídos · {selectedClass.name}</strong>
                  <span className="cate-board__year">{selectedClass.year}</span>
                </div>
                <p className="cate-board__sub">
                  {selectedClass.weekday !== null && selectedClass.weekday !== undefined ? WEEKDAYS[selectedClass.weekday] : 'Dia a definir'}
                  {selectedClass.time ? ` às ${selectedClass.time}` : ''}
                  {selectedClass.room ? ` · ${selectedClass.room}` : ''}
                </p>
                <div className="cate-board__links">
                  <button
                    type="button"
                    className="link-button"
                    onClick={() =>
                      setRenewalSelection(() => {
                        const next: Record<string, boolean> = {};
                        renewal.students.forEach((s) => {
                          next[s.enrollmentId] =
                            s.eligible && !s.alreadyEnrolledIn && !renewalDraft[s.enrollmentId] && !placedLocalIds[s.enrollmentId];
                        });
                        return next;
                      })
                    }
                  >
                    Selecionar elegíveis
                  </button>
                  <button type="button" className="link-button" onClick={() => setRenewalSelection({})}>
                    Limpar
                  </button>
                </div>
                <div className="cate-board__cards">
                  {originCards.length === 0 && <p className="cate-board__emptycol">Todos distribuídos 🎉</p>}
                  {originCards.map((s) => {
                    const placed = s.alreadyEnrolledIn;
                    const placedLocal = placedLocalIds[s.enrollmentId];
                    if (placed || placedLocal) {
                      const note = placed
                        ? placed.outsideParish
                          ? 'já em outra paróquia'
                          : `já na ${placed.className}`
                        : `já na ${placedLocal}`;
                      return (
                        <div key={s.enrollmentId} className="cate-board__card cate-board__card--placed" title="Já realocado — resolva por transferência se precisar mudar">
                          <span>{s.member.fullName}</span>
                          <span className="cate-board__cardnote">{note}</span>
                        </div>
                      );
                    }
                    const on = !!renewalSelection[s.enrollmentId];
                    return (
                      <button
                        key={s.enrollmentId}
                        type="button"
                        className={`cate-board__card${on ? ' is-selected' : ''}${draggingIds.includes(s.enrollmentId) ? ' is-dragging' : ''}`}
                        aria-pressed={on}
                        draggable={!renewing}
                        onDragStart={(e) => {
                          // Arrastar um card selecionado leva a leva selecionada inteira
                          const group = on
                            ? Object.entries(renewalSelection)
                                .filter(([gid, checked]) => checked && !renewalDraft[gid])
                                .map(([gid]) => gid)
                            : [s.enrollmentId];
                          startDrag(e, group.length ? group : [s.enrollmentId], s.member.fullName);
                        }}
                        onDragEnd={endDrag}
                        onClick={() => setRenewalSelection((prev) => ({ ...prev, [s.enrollmentId]: !on }))}
                      >
                        <span>{s.member.fullName}</span>
                        {s.unbaptized && <span className="cate-board__tag cate-board__tag--dove">🕊</span>}
                        {s.missingDocuments && <span className="cate-board__tag cate-board__tag--warn">📄 {s.missingDocuments}</span>}
                        {on && <span className="cate-board__checkmark">✓</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
              {visibleTargets.length === 0 && (
                <div className="cate-board__col">
                  <p className="cate-board__emptycol">
                    Nenhuma turma de destino {boardYearFilter !== 'all' ? `de ${boardYearFilter}` : ''} — crie as turmas do
                    ano novo na aba “Encerramento do ano” (botão “Criar”) e reabra a distribuição.
                    {renewal.targetClasses.length > 0 ? ' Turmas de outros anos aparecem pelo filtro acima.' : ''}
                  </p>
                </div>
              )}
              {visibleTargets.map((t) => {
                const draftN = draftCountFor(t.id);
                const free = t.capacity == null ? null : t.capacity - t.occupied - draftN;
                const fullNow = free !== null && free <= 0;
                const status = columnStatus[t.id];
                const cards = renewal.students.filter((s) => renewalDraft[s.enrollmentId] === t.id);
                return (
                  <div
                    key={t.id}
                    className={`cate-board__col cate-board__col--dest${dragOverCol === t.id ? ' is-dragover' : ''}`}
                    style={nextColor ? { borderTopColor: nextColor } : undefined}
                    onDragOver={(e) => dragOverColumn(e, t.id)}
                    onDragLeave={(e) => dragLeaveColumn(e, t.id)}
                    onDrop={(e) => {
                      e.preventDefault();
                      const ids = dragIdsRef.current;
                      endDrag();
                      void moveIdsTo(t, ids);
                    }}
                  >
                    <div className="cate-board__colhead">
                      <strong>{t.name}</strong>
                      <span className="cate-board__year">{t.year}</span>
                      {fullNow && <span className="cate-seats is-full">lotada</span>}
                      {status === 'saving' && <span className="cate-board__status">gravando…</span>}
                      {status === 'ok' && <span className="cate-board__status cate-board__status--ok">✓ gravada</span>}
                      {status === 'error' && <span className="cate-board__status cate-board__status--err">⚠ falhou — ajuste e confirme de novo</span>}
                    </div>
                    <p className="cate-board__sub">
                      {t.weekday !== null && t.weekday !== undefined ? WEEKDAYS[t.weekday] : 'Dia a definir'}
                      {t.time ? ` às ${t.time}` : ''}
                      {t.room ? ` · ${t.room}` : ''}
                    </p>
                    {t.capacity != null ? (
                      <>
                        <div className="cate-board__meter" title="Ocupadas = matrículas ativas + inscrições aguardando aprovação (elas seguram vaga até a análise)">
                          <span className="cate-board__meter-used" style={{ width: `${Math.min(100, (t.occupied / t.capacity) * 100)}%` }} />
                          <span
                            className="cate-board__meter-draft"
                            style={{ width: `${Math.min(100, (draftN / t.capacity) * 100)}%`, color: nextColor ?? 'currentColor' }}
                          />
                        </div>
                        <p className="cate-board__meterlabel">
                          {t.occupied}/{t.capacity} ocupadas
                          {draftN > 0 && <strong> · +{draftN} nesta distribuição</strong>}
                          {` · ${Math.max(0, free ?? 0)} livre${(free ?? 0) === 1 ? '' : 's'}`}
                        </p>
                      </>
                    ) : (
                      <p className="cate-board__meterlabel">Sem limite de vagas{draftN > 0 ? ` · +${draftN} nesta distribuição` : ''}</p>
                    )}
                    <div className="cate-board__cards">
                      {cards.map((s) => (
                        <div
                          key={s.enrollmentId}
                          className={`cate-board__card cate-board__card--draft${draggingIds.includes(s.enrollmentId) ? ' is-dragging' : ''}`}
                          draggable={!renewing}
                          onDragStart={(e) => startDrag(e, [s.enrollmentId], s.member.fullName)}
                          onDragEnd={endDrag}
                        >
                          <span>{s.member.fullName}</span>
                          {s.unbaptized && <span className="cate-board__tag cate-board__tag--dove">🕊</span>}
                          <button
                            type="button"
                            className="cate-chip__remove"
                            title="Voltar para a origem"
                            aria-label={`Voltar ${s.member.fullName} para a origem`}
                            disabled={renewing}
                            onClick={() => returnToOrigin([s.enrollmentId])}
                          >
                            <span aria-hidden="true">×</span>
                          </button>
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      className={`cate-board__move${dragOverCol === t.id && draggingIds.length ? ' is-drop' : ''}`}
                      style={nextColor ? { borderColor: nextColor, color: nextColor } : undefined}
                      disabled={renewing || selectedCount === 0}
                      onClick={() => moveSelectedTo(t)}
                    >
                      {dragOverCol === t.id && draggingIds.length
                        ? `Soltar ${draggingIds.length} aqui`
                        : `Mover ${selectedCount || ''} para cá${free !== null && selectedCount > free ? ` (cabem ${Math.max(0, free)})` : ''}`}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {rolloverSource && (
        <div className="module-modal-overlay" {...rolloverDialog.overlayProps}>
          <div className="module-modal" {...rolloverDialog.dialogProps}>
            <ModalCloseButton onClick={() => void rolloverDialog.requestClose()} />
            <h2 {...rolloverDialog.titleProps}>Criar turma de {rolloverForm.year || rolloverSource.year + 1}</h2>
            <p style={{ fontSize: '0.85rem', color: '#64748b', margin: '0 0 0.8rem' }}>
              A partir da <strong>{rolloverSource.name} ({rolloverSource.year})</strong> — mesma etapa
              ({rolloverSource.stage.name}) e comunidade. Dia, horário, sala, vagas e catequistas vêm
              preenchidos; ajuste o que mudar no ano novo.
            </p>
            <form onSubmit={handleRollover}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="virada-nome">Nome da turma *</label>
                  <input id="virada-nome" type="text" required value={rolloverForm.name} onChange={(e) => setRolloverForm({ ...rolloverForm, name: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="virada-ano">Ano *</label>
                  <input
                    id="virada-ano"
                    type="number"
                    required
                    min={rolloverSource.year + 1}
                    value={rolloverForm.year}
                    onChange={(e) => setRolloverForm({ ...rolloverForm, year: e.target.value })}
                  />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="virada-dia">Dia da semana</label>
                  <select id="virada-dia" value={rolloverForm.weekday} onChange={(e) => setRolloverForm({ ...rolloverForm, weekday: e.target.value })}>
                    <option value="">A definir</option>
                    {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="virada-horario">Horário</label>
                  <TimeInput id="virada-horario" value={rolloverForm.time} onChange={(value) => setRolloverForm({ ...rolloverForm, time: value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label className="cate-field-label" htmlFor="virada-sala">Sala/local</label>
                  <RoomSelect
                    id="virada-sala"
                    communityId={rolloverSource.communityId}
                    value={rolloverForm.room}
                    onChange={(room) => setRolloverForm({ ...rolloverForm, room })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="virada-vagas">Vagas</label>
                  <input
                    id="virada-vagas"
                    type="number"
                    min={1}
                    placeholder="Sem limite"
                    value={rolloverForm.capacity}
                    onChange={(e) => setRolloverForm({ ...rolloverForm, capacity: e.target.value })}
                  />
                </div>
              </div>
              <div className="form-group">
                <div className="cate-team-pick__head">
                  <span className="cate-field-label" style={{ margin: 0 }}>Equipe no ano novo</span>
                  {rolloverCatechists && rolloverCatechists.length > 0 && (
                    <span className="cate-team-pick__count">
                      {rolloverCatechists.filter((c) => rolloverKeep[c.memberId]).length} de {rolloverCatechists.length} continuam
                    </span>
                  )}
                </div>
                {rolloverCatechists === null ? (
                  <p style={{ color: '#64748b', fontSize: '0.9rem' }}>Carregando a equipe atual...</p>
                ) : rolloverCatechists.length === 0 ? (
                  <p style={{ color: '#64748b', fontSize: '0.9rem' }}>
                    Esta turma não tem catequistas vinculados — adicione na turma nova com “+ Catequista”.
                  </p>
                ) : (
                  <div className="cate-team-pick">
                    {rolloverCatechists.map((c) => {
                      const on = !!rolloverKeep[c.memberId];
                      return (
                        <button
                          type="button"
                          key={c.memberId}
                          className={`cate-team-pick__row${on ? ' is-on' : ''}`}
                          aria-pressed={on}
                          onClick={() => setRolloverKeep({ ...rolloverKeep, [c.memberId]: !on })}
                        >
                          <span className="cate-chip__avatar">{initials(c.fullName)}</span>
                          <span className="cate-team-pick__name">
                            {c.fullName}
                            <small>{c.role}</small>
                          </span>
                          <span className={`cate-team-pick__mark${on ? '' : ' is-off'}`}>{on ? '✓ continua' : 'sai'}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
                <p style={{ fontSize: '0.78rem', color: 'var(--parish-text-muted)', margin: '0.4rem 0 0' }}>
                  Toque no catequista para alternar. Para <strong>adicionar</strong> gente nova, abra a turma criada e
                  use “+ Catequista” (a regra da pastoral da Catequese continua valendo).
                </p>
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void rolloverDialog.requestClose()}>Cancelar</button>
                <button type="submit" className="btn-submit" disabled={savingRollover || rolloverCatechists === null}>
                  {savingRollover ? 'Criando…' : 'Criar turma do ano novo'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showBatchComplete && selectedClass && report && (
        <div className="module-modal-overlay" {...batchCompleteDialog.overlayProps}>
          <div className="module-modal" {...batchCompleteDialog.dialogProps} style={{ maxWidth: 640 }}>
            <ModalCloseButton onClick={() => void batchCompleteDialog.requestClose()} />
            <h2 {...batchCompleteDialog.titleProps}>Concluir turma · {selectedClass.name}</h2>
            <p style={{ fontSize: '0.85rem', color: '#64748b', margin: '0 0 0.8rem' }}>
              A mesma data e ministro valem para todos os selecionados.
              {selectedClass.stage.sacramentType && (
                <>
                  {' '}Esta etapa <strong>registra o sacramento
                  ({SACRAMENT_LABELS[selectedClass.stage.sacramentType] ?? selectedClass.stage.sacramentType})</strong> na
                  ficha de cada um.
                </>
              )}{' '}
              Uma pendência no meio do lote não derruba as demais — o resultado sai por catequizando.
            </p>
            <form onSubmit={handleBatchComplete}>
              <div className="cate-board__links" style={{ marginBottom: '0.4rem' }}>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    const next: Record<string, boolean> = {};
                    report.students.filter((s) => s.status === 'ACTIVE').forEach((s) => {
                      next[s.enrollmentId] = true;
                    });
                    setBatchCompleteSelection(next);
                  }}
                >
                  Marcar todos
                </button>
                <button type="button" className="link-button" onClick={() => setBatchCompleteSelection({})}>
                  Limpar
                </button>
              </div>
              <div className="checklist" style={{ maxHeight: 220, overflowY: 'auto', marginBottom: '0.8rem' }}>
                {report.students
                  .filter((student) => student.status === 'ACTIVE')
                  .map((student) => (
                    <label key={student.enrollmentId}>
                      <input
                        type="checkbox"
                        checked={!!batchCompleteSelection[student.enrollmentId]}
                        onChange={(e) =>
                          setBatchCompleteSelection({ ...batchCompleteSelection, [student.enrollmentId]: e.target.checked })
                        }
                      />
                      {student.member.fullName}
                      {student.unbaptized ? ' 🕊' : ''}
                    </label>
                  ))}
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="conclusao-data">Data da conclusão *</label>
                  <DateInput
                    id="conclusao-data"
                    required
                    value={batchCompleteForm.date}
                    onChange={(value) => setBatchCompleteForm({ ...batchCompleteForm, date: value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="conclusao-ministro">Ministro {selectedClass.stage.sacramentType ? '(sai no registro do sacramento)' : '(opcional)'}</label>
                  <input
                    id="conclusao-ministro"
                    type="text"
                    maxLength={120}
                    placeholder="Ex.: Pe. João"
                    value={batchCompleteForm.minister}
                    onChange={(e) => setBatchCompleteForm({ ...batchCompleteForm, minister: e.target.value })}
                  />
                </div>
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void batchCompleteDialog.requestClose()}>Cancelar</button>
                <button type="submit" className="btn-submit" disabled={savingBatchComplete}>
                  {savingBatchComplete
                    ? 'Concluindo…'
                    : `Concluir ${Object.values(batchCompleteSelection).filter(Boolean).length} catequizando(s)`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {transferConfirm && selectedClass && (
        <div className="module-modal-overlay" {...transferDialog.overlayProps}>
          <div className="module-modal" {...transferDialog.dialogProps} style={{ maxWidth: 480 }}>
            <ModalCloseButton onClick={() => void transferDialog.requestClose()} />
            <h2 {...transferDialog.titleProps}>Transferir catequizando</h2>
            <p className="cate-transfer__who">
              <strong>{transferConfirm.fullName}</strong>
            </p>
            <div className="cate-transfer__route">
              <div className="cate-transfer__cell">
                <span className="cate-transfer__label">De</span>
                <strong>{selectedClass.name}</strong>
                <span className="cate-transfer__sub">
                  {selectedClass.year}
                  {selectedClass.weekday !== null && selectedClass.weekday !== undefined
                    ? ` · ${WEEKDAYS[selectedClass.weekday]}`
                    : ''}
                  {selectedClass.time ? ` às ${selectedClass.time}` : ''}
                </span>
              </div>
              <span className="cate-transfer__arrow">→</span>
              <div className="cate-transfer__cell is-target">
                <span className="cate-transfer__label">Para</span>
                <strong>{transferConfirm.target.name}</strong>
                <span className="cate-transfer__sub">
                  {transferConfirm.target.year}
                  {transferConfirm.target.weekday !== null && transferConfirm.target.weekday !== undefined
                    ? ` · ${WEEKDAYS[transferConfirm.target.weekday]}`
                    : ''}
                  {transferConfirm.target.time ? ` às ${transferConfirm.target.time}` : ''}
                  {transferConfirm.target.capacity != null && transferConfirm.target.openSpots != null
                    ? ` · ${transferConfirm.target.openSpots} vaga${transferConfirm.target.openSpots === 1 ? '' : 's'}`
                    : ''}
                </span>
              </div>
            </div>
            <p className="cate-transfer__note">
              A matrícula atual fica como <strong>“Transferido”</strong> — presenças, pareceres e documentos
              continuam no histórico.
            </p>
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" disabled={transferring} onClick={() => void transferDialog.requestClose()}>
                Cancelar
              </button>
              <button type="button" className="btn-submit" disabled={transferring} onClick={() => void confirmTransfer()}>
                {transferring ? 'Transferindo…' : 'Transferir'}
              </button>
            </div>
          </div>
        </div>
      )}

      {chatTarget && (
        <div className="module-modal-overlay" {...chatDialog.overlayProps}>
          <div className="module-modal cate-chat-modal" {...chatDialog.dialogProps} style={{ maxWidth: 560 }}>
            <div className="cate-chat__head">
              <div>
                <h2 {...chatDialog.titleProps}>Conversa · {chatTarget.fullName}</h2>
                <span className="cate-chat__headsub">
                  {chatThread ? `${chatThread.className} · ` : ''}conversa entre a família e a equipe da turma
                </span>
              </div>
              <button
                type="button"
                className="cate-chat__close"
                aria-label="Fechar conversa"
                onClick={() => void chatDialog.requestClose()}
              >
                ✕
              </button>
            </div>
            {chatThread === null && <div className="loading">Carregando...</div>}
            {chatThread && (
              <div className="cate-chat" ref={chatScrollRef}>
                {chatThread.messages.length === 0 && (
                  <p className="cate-chat__empty">Nenhuma mensagem ainda — escreva a primeira.</p>
                )}
                {chatThread.messages.map((message, index) => {
                  const previous = chatThread.messages[index - 1];
                  const showDay = !previous || chatDayKey(previous.createdAt) !== chatDayKey(message.createdAt);
                  const ownSide = message.fromTeam === chatThread.isTeam;
                  return (
                    <React.Fragment key={message.id}>
                      {showDay && (
                        <div className="cate-chat__day">
                          <span>{chatDayLabel(message.createdAt)}</span>
                        </div>
                      )}
                      <div className={`cate-chat__msg${ownSide ? ' cate-chat__msg--own' : ''}`}>
                        <div className="cate-chat__bubble">
                          <span className="cate-chat__author">
                            {message.fromTeam ? `Equipe · ${message.authorName}` : `Família · ${message.authorName}`}
                          </span>
                          <p>{message.body}</p>
                          <span className="cate-chat__foot">
                            {new Date(message.createdAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                            {ownSide && renderChatTicks(message)}
                          </span>
                        </div>
                      </div>
                    </React.Fragment>
                  );
                })}
              </div>
            )}
            {chatThread && chatThread.canWrite && (
              <>
                <div className="cate-chat__compose">
                  <input
                    type="text"
                    maxLength={1000}
                    aria-label="Mensagem"
                    placeholder={chatThread.isTeam ? 'Escreva para a família…' : 'Escreva para a equipe…'}
                    value={chatText}
                    onChange={(e) => setChatText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void sendChat();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="cate-chat__send"
                    aria-label="Enviar mensagem"
                    disabled={sendingChat || !chatText.trim()}
                    onClick={() => void sendChat()}
                  >
                    {sendingChat ? '…' : 'Enviar'}
                  </button>
                </div>
                <p className="cate-chat__hint">Tudo fica registrado · Enter envia</p>
              </>
            )}
            {chatThread && !chatThread.canWrite && (
              <p className="cate-chat__hint">Matrícula encerrada — conversa somente para leitura.</p>
            )}
          </div>
        </div>
      )}

      {showTopicsModal && selectedClass && (
        <div className="module-modal-overlay" {...topicsDialog.overlayProps}>
          <div className="module-modal" {...topicsDialog.dialogProps} style={{ maxWidth: 680 }}>
            <ModalCloseButton onClick={() => void topicsDialog.requestClose()} />
            <h2 {...topicsDialog.titleProps}>Planejar temas · {selectedClass.name}</h2>
            <div className="cate-topics__head">
              <p className="cate-topics__hint">
                Defina o tema de cada encontro futuro — as famílias veem na agenda da turma.
              </p>
              <span className="cate-topics__count">
                {Object.values(topicsDraft).filter((topic) => topic.trim()).length} de {Object.keys(topicsDraft).length} definidos
              </span>
            </div>
            <div className="cate-topics">
              {sessions
                .filter((session) => session.id in topicsDraft)
                .slice()
                .sort((a, b) => a.date.localeCompare(b.date))
                .map((session, index) => {
                  const date = new Date(session.date);
                  const filled = (topicsDraft[session.id] ?? '').trim().length > 0;
                  return (
                    <label key={session.id} className={`cate-topics__row${filled ? ' is-filled' : ''}${index === 0 ? ' is-next' : ''}`}>
                      <span className="cate-topics__date">
                        <strong>{date.toLocaleDateString('pt-BR', { timeZone: 'UTC', day: '2-digit', month: '2-digit' })}</strong>
                        <small>
                          {date.toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'short' }).replace('.', '')}
                          {index === 0 ? ' · próximo' : ''}
                        </small>
                      </span>
                      <input
                        type="text"
                        maxLength={120}
                        placeholder="Tema do encontro"
                        value={topicsDraft[session.id]}
                        onChange={(e) => setTopicsDraft({ ...topicsDraft, [session.id]: e.target.value })}
                      />
                      <span className="cate-topics__check" aria-hidden="true">✓</span>
                    </label>
                  );
                })}
            </div>
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => void topicsDialog.requestClose()}>Cancelar</button>
              <button type="button" className="btn-submit" disabled={savingTopics} onClick={() => void handleSaveTopics()}>
                {savingTopics ? 'Salvando...' : 'Salvar temas'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showSentNotices && selectedClass && (
        <div className="module-modal-overlay" {...sentNoticesDialog.overlayProps}>
          <div className="module-modal" {...sentNoticesDialog.dialogProps} style={{ maxWidth: 640 }}>
            <ModalCloseButton onClick={() => void sentNoticesDialog.requestClose()} />
            <h2 {...sentNoticesDialog.titleProps}>Avisos enviados · {selectedClass.name}</h2>
            {sentNotices === null && <div className="loading">Carregando...</div>}
            {sentNotices && sentNotices.length === 0 && (
              <p style={{ color: '#666' }}>Nenhum aviso enviado às famílias ainda.</p>
            )}
            {sentNotices && sentNotices.length > 0 && (
              <div className="checklist" style={{ maxHeight: 420, overflowY: 'auto' }}>
                {sentNotices.map((notice, index) => (
                  <div key={index} style={{ padding: '0.5rem 0', borderBottom: '1px solid #eee' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.6rem' }}>
                      <strong style={{ fontSize: '0.9rem' }}>{notice.title}</strong>
                      <span style={{ fontSize: '0.78rem', color: 'var(--parish-text-muted)', whiteSpace: 'nowrap' }}>
                        {new Date(notice.sentAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', whiteSpace: 'pre-wrap' }}>{notice.body}</p>
                    <span style={{ fontSize: '0.75rem', color: 'var(--parish-text-muted)' }}>
                      {notice.kind === 'family-message' ? 'aviso individual' : notice.kind === 'agenda' ? 'agenda publicada' : notice.kind === 'session-moved' ? 'remarcação' : 'aviso da turma'}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => void sentNoticesDialog.requestClose()}>Fechar</button>
            </div>
          </div>
        </div>
      )}

      {attendanceSessionId && (
        <div className="module-modal-overlay" {...attendanceDialog.overlayProps}>
          <div className="module-modal" {...attendanceDialog.dialogProps}>
            <ModalCloseButton onClick={() => void attendanceDialog.requestClose()} />
            <h2 {...attendanceDialog.titleProps}>
              Chamada
              {attendanceMeta
                ? ` · ${new Date(attendanceMeta.date).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}${attendanceMeta.topic ? ` — ${attendanceMeta.topic}` : ''}`
                : ' do encontro'}
            </h2>
            {lastMarked && (
              <p style={{ fontSize: '0.82rem', color: '#666', margin: '0 0 0.5rem' }}>
                Última chamada{lastMarked.byName ? ` por ${lastMarked.byName}` : ''} em{' '}
                {new Date(lastMarked.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
              </p>
            )}
            <div className="checklist">
              {Object.keys(attendance).length === 0 && <p>Nenhum catequizando ativo para a chamada.</p>}
              {(report?.students ?? [])
                .filter((s) => s.enrollmentId in attendance)
                .map((s) => {
                  const mark = attendance[s.enrollmentId];
                  const color =
                    mark === 'present'
                      ? '#15803d'
                      : mark === 'late'
                        ? '#b45309'
                        : mark === 'absent'
                          ? '#b91c1c'
                          : mark === 'justified'
                            ? '#7c3aed'
                            : '#64748b';
                  return (
                    <div key={s.enrollmentId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', padding: '0.3rem 0' }}>
                      <span>
                        {s.member.fullName}
                        {mark === 'justified' && attendanceCertificates[s.enrollmentId] ? ' 📎' : ''}
                      </span>
                      <button
                        type="button"
                        className="cate-mini"
                        aria-label={`${s.member.fullName}: ${MARK_LABEL[mark]} — tocar para trocar`}
                        style={{ color, borderColor: color, minWidth: 110 }}
                        onClick={() => setAttendance({ ...attendance, [s.enrollmentId]: nextMark(mark) })}
                      >
                        {MARK_LABEL[mark]}
                      </button>
                    </div>
                  );
                })}
            </div>
            {attendanceMeta && attendanceMeta.date.slice(0, 10) === brasiliaDay(new Date().toISOString()) && (
              <p style={{ fontSize: '0.82rem', color: 'var(--parish-text-muted)', margin: '0.6rem 0 0' }}>
                Encontro de hoje: ao salvar, a família de quem ficou com falta recebe um aviso no app.
              </p>
            )}
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => void attendanceDialog.requestClose()}>Fechar sem salvar</button>
              <SubmitButton type="button" className="btn-submit" busy={attendanceLock.busy} onClick={() => void handleSaveAttendance()}>
                Salvar chamada
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {textPrompt && (
        <div className="module-modal-overlay" {...textPromptDialog.overlayProps}>
          <div className="module-modal" {...textPromptDialog.dialogProps} style={{ maxWidth: 520 }}>
            <ModalCloseButton onClick={() => void textPromptDialog.requestClose()} />
            <h2 {...textPromptDialog.titleProps}>{textPrompt.title}</h2>
            {textPrompt.description && (
              <p style={{ fontSize: '0.85rem', color: '#64748b', margin: '0 0 0.8rem' }}>{textPrompt.description}</p>
            )}
            <form onSubmit={submitTextPrompt}>
              <div className="form-group">
                <label htmlFor="pergunta-campo">{textPrompt.label}</label>
                {textPrompt.kind === 'select' ? (
                  <select id="pergunta-campo" value={textPromptValue} onChange={(e) => setTextPromptValue(e.target.value)}>
                    {(textPrompt.options ?? []).map((option) => (
                      <option key={option} value={option}>{option}</option>
                    ))}
                  </select>
                ) : textPrompt.kind === 'text' ? (
                  <input
                    id="pergunta-campo"
                    type="text"
                    maxLength={textPrompt.maxLength}
                    required={textPrompt.required}
                    value={textPromptValue}
                    onChange={(e) => setTextPromptValue(e.target.value)}
                  />
                ) : (
                  <textarea
                    id="pergunta-campo"
                    rows={4}
                    maxLength={textPrompt.maxLength}
                    required={textPrompt.required}
                    value={textPromptValue}
                    onChange={(e) => setTextPromptValue(e.target.value)}
                  />
                )}
                {textPrompt.kind !== 'select' && textPrompt.maxLength && (
                  <small className="cate-field-hint">
                    {textPromptValue.length}/{textPrompt.maxLength} caracteres
                  </small>
                )}
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" disabled={textPromptLock.busy} onClick={() => void textPromptDialog.requestClose()}>
                  Cancelar
                </button>
                <SubmitButton
                  className={textPrompt.danger ? 'ui-btn ui-btn--danger' : 'btn-submit'}
                  busy={textPromptLock.busy}
                  busyLabel={textPrompt.busyLabel}
                >
                  {textPrompt.confirmLabel}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {paperConsentTarget && (
        <div className="module-modal-overlay" {...paperConsentDialog.overlayProps}>
          <div className="module-modal" {...paperConsentDialog.dialogProps} style={{ maxWidth: 520 }}>
            <ModalCloseButton onClick={() => void paperConsentDialog.requestClose()} />
            <h2 {...paperConsentDialog.titleProps}>Termo assinado em papel · {paperConsentTarget.fullName}</h2>
            <p style={{ fontSize: '0.85rem', color: '#64748b', margin: '0 0 0.8rem' }}>
              Registre a data em que o responsável assinou o termo de dados (LGPD) e o que ele respondeu sobre o uso de imagem.
            </p>
            <form onSubmit={submitPaperConsent}>
              <div className="form-group">
                <label htmlFor="termo-data">Data da assinatura *</label>
                <DateInput
                  id="termo-data"
                  required
                  value={paperConsentForm.date}
                  onChange={(value) => setPaperConsentForm({ ...paperConsentForm, date: value })}
                />
              </div>
              <fieldset className="cate-fieldset">
                <legend className="cate-field-label">Uso de imagem (fotos e vídeos)</legend>
                <label className="form-check">
                  <input
                    type="radio"
                    name="termo-imagem"
                    checked={paperConsentForm.image === 'yes'}
                    onChange={() => setPaperConsentForm({ ...paperConsentForm, image: 'yes' })}
                  />
                  Autoriza
                </label>
                <label className="form-check">
                  <input
                    type="radio"
                    name="termo-imagem"
                    checked={paperConsentForm.image === 'no'}
                    onChange={() => setPaperConsentForm({ ...paperConsentForm, image: 'no' })}
                  />
                  Não autoriza
                </label>
                <label className="form-check">
                  <input
                    type="radio"
                    name="termo-imagem"
                    checked={paperConsentForm.image === ''}
                    onChange={() => setPaperConsentForm({ ...paperConsentForm, image: '' })}
                  />
                  Não consta no termo (mantém o que já estava)
                </label>
              </fieldset>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void paperConsentDialog.requestClose()}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={paperConsentLock.busy}>Registrar termo</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {editSessionTarget && (
        <div className="module-modal-overlay" {...editSessionDialog.overlayProps}>
          <div className="module-modal" {...editSessionDialog.dialogProps} style={{ maxWidth: 520 }}>
            <ModalCloseButton onClick={() => void editSessionDialog.requestClose()} />
            <h2 {...editSessionDialog.titleProps}>Editar encontro</h2>
            <form onSubmit={submitEditSession}>
              <div className="form-group">
                <label htmlFor="editar-encontro-data">Data *</label>
                <DateInput
                  id="editar-encontro-data"
                  required
                  value={editSessionForm.date}
                  onChange={(value) => setEditSessionForm({ ...editSessionForm, date: value })}
                />
              </div>
              <div className="form-group">
                <label htmlFor="editar-encontro-tema">Tema</label>
                <input
                  id="editar-encontro-tema"
                  type="text"
                  maxLength={120}
                  value={editSessionForm.topic}
                  onChange={(e) => setEditSessionForm({ ...editSessionForm, topic: e.target.value })}
                />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => void editSessionDialog.requestClose()}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={editSessionLock.busy}>Salvar</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default CatechesisPage;
