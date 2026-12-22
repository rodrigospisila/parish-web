// Cores com texto branco por cima (selos da Lista e eventos do calendário):
// todas com contraste de pelo menos 4,5:1
export const eventTypes = [
  { value: 'MASS', label: 'Missa', color: '#7c3aed' },
  { value: 'SACRAMENT', label: 'Sacramento', color: '#0369a1' },
  { value: 'PASTORAL_MEETING', label: 'Reunião de pastoral', color: '#b45309' },
  { value: 'PASTORAL_ACTIVITY', label: 'Atividade de pastoral', color: '#047857' },
  { value: 'COMMUNITY_EVENT', label: 'Evento comunitário', color: '#c53b42' },
  { value: 'RETREAT', label: 'Retiro', color: '#0f766e' },
  { value: 'FORMATION', label: 'Formação', color: '#2563eb' },
  { value: 'VISITATION', label: 'Visitação', color: '#5f6b76' },
] as const;

/**
 * Tipos que só existem na agenda fixa (MassScheduleType), não em Event: não
 * entram nos seletores de evento, mas ganham rótulo/cor onde aparecem.
 */
const scheduleOnlyTypes = [
  { value: 'WORD_CELEBRATION', label: 'Celebração da Palavra', color: '#15803d' },
] as const;

const findType = (type: string) =>
  eventTypes.find((eventType) => eventType.value === type) ??
  scheduleOnlyTypes.find((scheduleType) => scheduleType.value === type);

export const eventStatuses = [
  { value: 'DRAFT', label: 'Rascunho', color: '#5f6b76' },
  { value: 'PUBLISHED', label: 'Publicado', color: '#1e7e45' },
  { value: 'CANCELLED', label: 'Cancelado', color: '#c53b42' },
  { value: 'COMPLETED', label: 'Concluído', color: '#075aa9' },
] as const;

export const getEventTypeLabel = (type: string) => findType(type)?.label || type;

export const getEventTypeColor = (type: string) => findType(type)?.color || '#5f6b76';

export const getEventStatusLabel = (status: string) =>
  eventStatuses.find((eventStatus) => eventStatus.value === status)?.label || status;

export const getEventStatusColor = (status: string) =>
  eventStatuses.find((eventStatus) => eventStatus.value === status)?.color || '#5f6b76';
