/**
 * Rótulos e formatação compartilhados pelas telas de Segurança e Auditoria
 * (Governança de acesso — Dízimo D4.7).
 */

import { ROLE_LABELS } from '../contexts/AuthContext';

/** Forma curta (chips e colunas estreitas) dos nomes de ROLE_LABELS, a fonte única por extenso. */
export const ROLE_SHORT_LABELS: Record<string, string> = {
  SYSTEM_ADMIN: 'Adm. do sistema',
  DIOCESAN_ADMIN: 'Adm. diocesana',
  PARISH_ADMIN: 'Adm. paroquial',
  COMMUNITY_COORDINATOR: 'Coord. de comunidade',
  PASTORAL_COORDINATOR: 'Coord. de pastoral',
  VOLUNTEER: 'Voluntário(a)',
  FAITHFUL: 'Fiel',
};

export const ACTION_LABELS: Record<string, string> = {
  CREATE: 'Criação',
  UPDATE: 'Atualização',
  DELETE: 'Exclusão',
  READ: 'Consulta',
  EXPORT: 'Exportação',
  LOGIN: 'Login',
  LOGIN_FAILED: 'Falha de login',
  LOGOUT: 'Saída',
  REFRESH: 'Sessão renovada',
  PASSWORD_CHANGED: 'Senha alterada',
  PASSWORD_RESET: 'Senha redefinida',
  PASSWORD_RESET_REQUESTED: 'Redefinição de senha solicitada',
  TWO_FACTOR_SETUP: 'Verificação em duas etapas: configuração iniciada',
  TWO_FACTOR_ENABLED: 'Verificação em duas etapas ativada',
  TWO_FACTOR_DISABLED: 'Verificação em duas etapas desativada',
  TWO_FACTOR_RESET: 'Verificação em duas etapas redefinida',
  TWO_FACTOR_LOGIN: 'Login com verificação em duas etapas',
  TWO_FACTOR_LOGIN_FAILED: 'Código de verificação inválido',
  TWO_FACTOR_BACKUP_USED: 'Código de recuperação usado',
  NEW_DEVICE: 'Novo dispositivo',
  DEVICE_FORGOTTEN: 'Dispositivo esquecido',
  SESSIONS_REVOKED: 'Sessões encerradas',
  CONSENT_CHANGE: 'Consentimento',
  ANONYMIZE: 'Anonimização',
  SOFT_DELETE: 'Exclusão (pode ser restaurada)',
  READ_SENSITIVE: 'Consulta de dado sensível',
  REGISTER: 'Cadastro de conta',
  PASSWORD_CHANGE: 'Senha alterada',
  COMMUNITY_JOIN: 'Escolha de comunidade',
  MASS_SCHEDULE_CANCELLED: 'Horário suspenso (não haverá)',
  MASS_SCHEDULE_RESTORED: 'Horário reativado',
  DATA_PROPOSAL_APPROVED: 'Proposta de dados aprovada',
  DATA_PROPOSAL_REJECTED: 'Proposta de dados rejeitada',
};

/**
 * Ações que a API grava hoje (tipo AuditAction em parish-backend/src/common/audit.service.ts),
 * na ordem do filtro da Auditoria. O filtro da API compara o código exato.
 */
export const AUDIT_FILTER_ACTIONS = [
  'CREATE',
  'UPDATE',
  'DELETE',
  'SOFT_DELETE',
  'EXPORT',
  'READ_SENSITIVE',
  'ANONYMIZE',
  'CONSENT_CHANGE',
  'REGISTER',
  'LOGIN',
  'LOGIN_FAILED',
  'PASSWORD_CHANGE',
  'PASSWORD_RESET',
  'TWO_FACTOR_SETUP',
  'TWO_FACTOR_ENABLED',
  'TWO_FACTOR_DISABLED',
  'TWO_FACTOR_RESET',
  'TWO_FACTOR_LOGIN',
  'TWO_FACTOR_LOGIN_FAILED',
  'TWO_FACTOR_BACKUP_USED',
  'COMMUNITY_JOIN',
  'MASS_SCHEDULE_CANCELLED',
  'MASS_SCHEDULE_RESTORED',
  'DATA_PROPOSAL_APPROVED',
  'DATA_PROPOSAL_REJECTED',
];

/** Entidades que a API grava hoje (campo `entity` da auditoria). Também são as opções do filtro. */
const RECORDED_ENTITY_LABELS: Record<string, string> = {
  User: 'Usuário',
  Member: 'Membro',
  MemberCommunity: 'Vínculo com comunidade',
  Consent: 'Consentimento',
  UserInvite: 'Convite',
  Diocese: 'Diocese',
  Parish: 'Paróquia',
  ParishClaim: 'Reivindicação de paróquia',
  Community: 'Comunidade',
  MassSchedule: 'Horário fixo',
  DataProposal: 'Proposta de dados',
  Saint: 'Santo',
  SaintPatronage: 'Padroeiro',
  Lead: 'Contato interessado no Parish',
  BillingAccount: 'Conta de cobrança do plano',
  ModuleAccessOverride: 'Acesso aos módulos',
  MobileFeatureOverride: 'Recursos do app',
  Sacrament: 'Sacramento',
  SacramentProcess: 'Processo sacramental',
  PrayerRequest: 'Pedido de oração',
  CommunityPastoral: 'Pastoral da comunidade',
  PastoralJoinRequest: 'Pedido de entrada em pastoral',
  PastoralAction: 'Ação da pastoral',
  PastoralDocument: 'Documento da pastoral',
  PastoralBroadcast: 'Aviso da pastoral',
  PastoralPlan: 'Planejamento pastoral',
  PastoralObjective: 'Objetivo do planejamento',
  ClergyMessage: 'Mensagem do clero',
  ClergyMessageBroadcast: 'Envio de mensagem do clero',
  Schedule: 'Escala',
  ScheduleAssignment: 'Escalação',
  ScheduleGroupAssignment: 'Escalação de grupo',
  ScheduleBroadcast: 'Aviso da escala',
  AssignmentSwapRequest: 'Pedido de troca de escala',
  Room: 'Espaço',
  RoomReservation: 'Reserva de espaço',
  Visit: 'Visita',
  VisitRequest: 'Pedido de visita',
  FormationCourse: 'Curso de formação',
  FormationTrack: 'Trilha de formação',
  FormationEnrollment: 'Inscrição na formação',
  FinancialTransaction: 'Lançamento financeiro',
  FinancialStatement: 'Balancete',
  ParishTitheConfig: 'Configuração do dízimo',
  TitheIntent: 'Pagamento do dízimo',
  TitheContribution: 'Contribuição do dízimo',
  TitheSchedule: 'Dízimo automático',
  TitheStatement: 'Comprovante do dízimo',
  TitheGuestGift: 'Oferta de visitante',
  TitheCampaign: 'Campanha',
  TitheCampaignPledge: 'Promessa de campanha',
  TitheRetention: 'Acompanhamento de dizimistas',
  TitheRetentionAction: 'Ação de acompanhamento de dizimista',
  CatechesisApplication: 'Inscrição na catequese',
  CatechesisEnrollment: 'Matrícula na catequese',
  CatechesisEnrollmentPreset: 'Modelo de inscrição da catequese',
  CatechesisRenewal: 'Rematrícula na catequese',
  CatechesisClass: 'Turma de catequese',
  CatechesisCatechist: 'Catequista da turma',
  CatechesisStage: 'Etapa da catequese',
  CatechesisSession: 'Encontro da catequese',
  CatechesisSessionTopics: 'Temas do encontro',
  CatechesisSessionNotice: 'Aviso do encontro',
  CatechesisSessionAttendance: 'Chamada do encontro',
  CatechesisAttendance: 'Frequência da catequese',
  CatechesisAgenda: 'Agenda da catequese',
  CatechesisAssessment: 'Avaliação da catequese',
  CatechesisAssessmentBatch: 'Avaliações da turma',
  CatechesisDocument: 'Documento da catequese',
  CatechesisFee: 'Taxa da catequese',
  CatechesisClassFees: 'Taxas da turma',
  CatechesisFeePayment: 'Pagamento de taxa da catequese',
  CatechesisMessage: 'Mensagem da catequese',
  CatechesisClassMessage: 'Mensagem da turma',
  CatechesisMessageReport: 'Denúncia de mensagem da catequese',
  CatechesisFamilyNotice: 'Aviso às famílias',
};

export const ENTITY_LABELS: Record<string, string> = {
  ...RECORDED_ENTITY_LABELS,
  // Nomes de registros antigos
  Auth: 'Autenticação',
  Session: 'Sessão',
  Device: 'Dispositivo',
  Pastoral: 'Pastoral',
  Event: 'Evento',
  FinanceEntry: 'Lançamento financeiro',
  FinancialEntry: 'Lançamento financeiro',
  Tithe: 'Dízimo',
  Campaign: 'Campanha',
  Statement: 'Extrato',
  Document: 'Documento',
};

/** Opções do filtro de entidade da Auditoria, em ordem alfabética do nome em português. */
export const AUDIT_FILTER_ENTITIES = Object.keys(RECORDED_ENTITY_LABELS).sort((a, b) =>
  RECORDED_ENTITY_LABELS[a].localeCompare(RECORDED_ENTITY_LABELS[b], 'pt-BR'),
);

/** Nomes legíveis das chaves mais comuns nos metadados (o resto aparece como veio). */
const META_KEY_LABELS: Record<string, string> = {
  channel: 'canal',
  guardianConsent: 'termo do responsável',
  imageConsent: 'uso de imagem',
  status: 'situação',
  reason: 'motivo',
  role: 'papel',
  email: 'e-mail',
  amount: 'valor',
  via: 'entrou por',
  device: 'aparelho',
  newDevice: 'aparelho novo',
  alerted: 'aviso enviado',
  op: 'operação',
  type: 'tipo',
  recordKind: 'tipo de registro',
  communities: 'comunidades',
  name: 'nome',
  rows: 'linhas',
  restored: 'restaurado',
  bulkExport: 'exportação completa',
  cpfReleased: 'CPF liberado',
  ip: 'IP',
  sessionsRevoked: 'sessões encerradas',
  sessionRevoked: 'sessão encerrada',
  otherSessionsRevoked: 'outras sessões encerradas',
  keptCurrentSession: 'manteve esta sessão',
  logoutAllDevices: 'saiu de todos os aparelhos',
  deviceForgotten: 'aparelho esquecido',
  twoFactorLocked: 'verificação em duas etapas bloqueada',
  refreshTokenReuse: 'reuso de sessão suspeito',
  backupCodesRegenerated: 'novos códigos de recuperação',
  wasEnabled: 'estava ativa',
  remaining: 'restantes',
  byAdmin: 'pela administração',
  forcePasswordChange: 'troca de senha exigida',
  changedFields: 'campos alterados',
  selfService: 'pela própria pessoa',
  removedByManagement: 'removido pela gestão',
  termsAccepted: 'termos aceitos',
  termsVersion: 'versão dos termos',
  phoneVerified: 'celular confirmado',
  phone: 'celular',
  stage: 'etapa',
  delivered: 'enviado',
};

/** Valores de código que aparecem nos metadados, em português (o resto aparece como veio). */
const VALUE_LABELS: Record<string, string> = {
  TRIAL_REQUESTED: 'teste solicitado',
  CANCEL: 'cancelamento',
  BAPTISM: 'Batismo',
  FIRST_COMMUNION: 'Primeira Eucaristia',
  CONFIRMATION: 'Crisma',
  MARRIAGE: 'Matrimônio',
  HOLY_ORDERS: 'Ordem',
  ANOINTING_OF_THE_SICK: 'Unção dos Enfermos',
  RECORD: 'assento',
  INFORMED: 'informado',
  email: 'e-mail',
  phone: 'celular',
  whatsapp: 'WhatsApp',
  password: 'senha',
  inactive: 'conta inativa',
  requested: 'solicitada',
  completed: 'concluída',
};

/**
 * Chaves que não entram no resumo da linha: identificadores internos e o
 * navegador completo. Continuam no detalhe expandido.
 */
function hiddenInSummary(key: string): boolean {
  return key === 'userAgent' || /Ids?$/.test(key);
}

function lookupCaseInsensitive(map: Record<string, string>, key: string): string | undefined {
  if (map[key]) return map[key];
  const lower = key.toLowerCase();
  const found = Object.keys(map).find((candidate) => candidate.toLowerCase() === lower);
  return found ? map[found] : undefined;
}

export function actionLabel(action: string | null | undefined): string {
  if (!action) return '—';
  return lookupCaseInsensitive(ACTION_LABELS, action) ?? action;
}

export function entityLabel(entity: string | null | undefined): string {
  if (!entity) return '—';
  return lookupCaseInsensitive(ENTITY_LABELS, entity) ?? entity;
}

/** Nome do papel por extenso, igual ao do menu, de Minha conta e dos convites. */
export function roleLabel(role: string | null | undefined): string {
  if (!role) return '';
  return ROLE_LABELS[role] ?? role;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** JSON em uma linha, truncado — para células de resumo. */
export function compactJson(value: unknown, max = 140): string {
  if (value === null || value === undefined) return '';
  let text: string;
  try {
    text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  } catch {
    text = String(value);
  }
  if (!text || text === '{}' || text === '[]') return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function readableValue(value: unknown, depth: number): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'sim' : 'não';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    const text = VALUE_LABELS[value] ?? value;
    return text.length > 40 ? `${text.slice(0, 39)}…` : text;
  }
  // Par [antes, depois] vira "antes → depois"
  if (Array.isArray(value)) {
    if (value.length === 2 && value.every((v) => v === null || typeof v !== 'object')) {
      return `${readableValue(value[0], depth + 1)} → ${readableValue(value[1], depth + 1)}`;
    }
    return `${value.length} ${value.length === 1 ? 'item' : 'itens'}`;
  }
  if (typeof value === 'object') {
    if (depth >= 1) return '{…}';
    return readableSummary(value, Infinity, depth + 1);
  }
  return String(value);
}

/**
 * Resumo legível dos metadados para a célula da tabela (B53): "canal: APP ·
 * termo do responsável: sim" em vez do JSON cru; o JSON completo continua no
 * detalhe expandido.
 */
export function readableSummary(value: unknown, max = 160, depth = 0): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object' || Array.isArray(value)) {
    const text = readableValue(value, depth);
    return text === '—' ? '' : text;
  }
  const parts = Object.entries(value as Record<string, unknown>)
    .filter(([key, v]) => v !== undefined && !hiddenInSummary(key))
    .map(([key, v]) => `${META_KEY_LABELS[key] ?? key}: ${readableValue(v, depth)}`);
  const text = parts.join(' · ');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** JSON indentado — para o detalhe expandido. */
export function prettyJson(value: unknown): string {
  if (value === null || value === undefined) return '';
  try {
    return typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '');
  } catch {
    return String(value);
  }
}
