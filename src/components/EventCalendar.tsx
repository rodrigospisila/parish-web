import React, { useRef } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import interactionPlugin from '@fullcalendar/interaction';
import listPlugin from '@fullcalendar/list';
import ptBrLocale from '@fullcalendar/core/locales/pt-br';
import { getEventStatusLabel, getEventTypeColor, getEventTypeLabel } from '../constants/eventOptions';
import './EventCalendar.css';

const DAY_MS = 24 * 60 * 60 * 1000;
const isMidnight = (date: Date) => date.getHours() === 0 && date.getMinutes() === 0;
const toYmd = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/**
 * "Dia inteiro" com o mesmo critério da API e do app: janela ≥ 24 h, ou início
 * 00:00 com fim 00:00 de outro dia; sem fim, início 00:00 que não seja Missa
 * (Missa às 00:00 é a do Galo, com hora).
 */
const isAllDayEvent = (type: string, start: Date, end: Date | null) => {
  if (end && end.getTime() - start.getTime() >= DAY_MS) return true;
  if (!isMidnight(start)) return false;
  if (!end) return type !== 'MASS';
  return isMidnight(end) && toYmd(end) !== toYmd(start);
};

/** Para o FullCalendar o fim de um evento de dia inteiro é o dia SEGUINTE ao último. */
const allDayEnd = (end: Date | null) => {
  if (!end) return undefined;
  if (isMidnight(end)) return toYmd(end);
  return toYmd(new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1));
};

interface Community {
  id: string;
  name: string;
  parish?: {
    id: string;
    name: string;
    diocese?: {
      id: string;
      name: string;
    };
  };
}

interface CalendarEvent {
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
  _count: {
    participants: number;
  };
}

interface EventCalendarProps {
  events: CalendarEvent[];
  onEventClick: (event: CalendarEvent) => void;
  onDateClick: (date: Date) => void;
  /** Habilita arrastar para reagendar (coordenação) */
  editable?: boolean;
  /** Chamado ao soltar um evento em nova data; retorne false para reverter */
  onEventDrop?: (event: CalendarEvent, newStart: Date, newEnd: Date | null) => Promise<boolean>;
  /** Data para o calendário navegar (mini-calendário lateral) */
  focusDate?: Date | null;
  /** Ocorrências da agenda fixa (Missa/Confissão/...) para exibir junto */
  fixedOccurrences?: FixedOccurrence[];
  /** Notifica a página do período visível (para buscar as ocorrências fixas) */
  onRangeChange?: (from: Date, to: Date) => void;
  /** Clique numa ocorrência da agenda fixa (mostra o detalhe) */
  onFixedClick?: (occurrence: FixedOccurrence) => void;
}

export interface FixedOccurrence {
  id: string;
  title: string;
  type: string;
  start: string;
  end: string;
  community?: { id: string; name: string } | null;
  massScheduleId?: string;
  notes?: string | null;
  /** Suspensa nesta data ("Não haverá") */
  cancelled?: boolean;
  cancelReason?: string | null;
}

const EventCalendar: React.FC<EventCalendarProps> = ({
  events,
  onEventClick,
  onDateClick,
  editable = false,
  onEventDrop,
  focusDate,
  fixedOccurrences = [],
  onRangeChange,
  onFixedClick,
}) => {
  const calendarRef = useRef<FullCalendar>(null);

  // Navegação pelo mini-calendário lateral
  React.useEffect(() => {
    if (focusDate) {
      calendarRef.current?.getApi().gotoDate(focusDate);
    }
  }, [focusDate]);

  const calendarEvents = events.map((event) => {
    const start = new Date(event.startDate);
    const end = event.endDate ? new Date(event.endDate) : null;
    const allDay = isAllDayEvent(event.type, start, end);
    return {
      id: event.id,
      title: event.title,
      allDay,
      start: allDay ? toYmd(start) : event.startDate,
      end: allDay ? allDayEnd(end) : event.endDate || event.startDate,
      backgroundColor: getEventTypeColor(event.type),
      borderColor: getEventTypeColor(event.type),
      editable,
      // Cancelado riscado e esmaecido; rascunho com borda tracejada (como a agenda fixa)
      classNames:
        event.status === 'CANCELLED' ? ['evt-status-cancelled'] : event.status === 'DRAFT' ? ['evt-status-draft'] : [],
      extendedProps: {
        ...event,
        typeLabel: getEventTypeLabel(event.type),
        isFixed: false,
      },
    };
  });

  // Cor neutra e estilo distinto para os horários fixos (agenda da comunidade)
  const FIXED_COLOR = '#64748b';
  const fixedCalendarEvents = fixedOccurrences.map((occ) => ({
    id: occ.id,
    title: occ.title,
    start: occ.start,
    end: occ.end,
    backgroundColor: 'transparent',
    borderColor: FIXED_COLOR,
    editable: false, // agenda fixa não se arrasta; edite em "Agenda fixa"
    classNames: [
      'fc-fixed-occurrence',
      ...(occ.cancelled ? ['is-cancelled'] : []),
      ...(onFixedClick ? ['is-clickable'] : []),
    ],
    extendedProps: {
      isFixed: true,
      typeLabel: occ.title,
      location: null,
      community: occ.community,
      cancelled: !!occ.cancelled,
      cancelReason: occ.cancelReason ?? null,
      occurrence: occ,
    },
  }));

  const allCalendarEvents = [...calendarEvents, ...fixedCalendarEvents];

  // Grade de Semana/Dia das 06h às 23h, ampliada quando há algo fora dela
  // (Missa do Galo à meia-noite, vigília que entra na madrugada)
  let firstHour = 6;
  let lastHour = 23;
  for (const item of allCalendarEvents) {
    if ('allDay' in item && item.allDay) continue;
    const start = new Date(item.start);
    const end = item.end ? new Date(item.end) : new Date(start.getTime() + 60 * 60 * 1000);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
    firstHour = Math.min(firstHour, start.getHours());
    lastHour = toYmd(end) !== toYmd(start) ? 24 : Math.max(lastHour, Math.ceil(end.getHours() + end.getMinutes() / 60));
  }
  const hourText = (hour: number) => `${String(hour).padStart(2, '0')}:00:00`;

  const handleEventClick = (clickInfo: any) => {
    // Ocorrência fixa não abre o modal de evento (é virtual): só o detalhe
    if (clickInfo.event.extendedProps?.isFixed) {
      onFixedClick?.(clickInfo.event.extendedProps.occurrence as FixedOccurrence);
      return;
    }
    const event = events.find((calendarEvent) => calendarEvent.id === clickInfo.event.id);
    if (event) {
      onEventClick(event);
    }
  };

  const handleDateClick = (arg: any) => {
    // arg.date é o dia no horário local; new Date('AAAA-MM-DD') seria meia-noite
    // UTC (véspera às 21:00 no Brasil). Na visão Mês só vem o dia: hora padrão 19:00.
    const date = new Date(arg.date);
    if (arg.allDay) date.setHours(19, 0, 0, 0);
    onDateClick(date);
  };

  // Arrastar para reagendar: delega à página (PATCH); reverte se recusado/erro
  const handleEventDrop = async (info: any) => {
    const event = events.find((calendarEvent) => calendarEvent.id === info.event.id);
    // Não converte evento com hora em dia inteiro (nem o contrário) ao arrastar
    if (!event || !onEventDrop || info.event.allDay !== info.oldEvent.allDay) {
      info.revert();
      return;
    }
    // Desloca as datas gravadas pelo quanto o evento andou: no dia inteiro o
    // calendário só conhece o dia, e o horário original não pode virar 00:00.
    const shift = info.event.start.getTime() - info.oldEvent.start.getTime();
    const newStart = new Date(new Date(event.startDate).getTime() + shift);
    const newEnd = event.endDate ? new Date(new Date(event.endDate).getTime() + shift) : null;
    const ok = await onEventDrop(event, newStart, newEnd).catch(() => false);
    if (!ok) info.revert();
  };

  return (
    <div className="event-calendar-container">
      <FullCalendar
        ref={calendarRef}
        plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin, listPlugin]}
        initialView={typeof window !== 'undefined' && window.innerWidth < 768 ? 'listMonth' : 'dayGridMonth'}
        headerToolbar={{
          left: 'prev,next today',
          center: 'title',
          right: 'dayGridMonth,timeGridWeek,timeGridDay,listMonth',
        }}
        buttonText={{
          today: 'Hoje',
          month: 'Mês',
          week: 'Semana',
          day: 'Dia',
          list: 'Lista',
        }}
        locale={ptBrLocale}
        allDayText="Dia todo"
        firstDay={0}
        height="auto"
        events={allCalendarEvents}
        eventClick={handleEventClick}
        dateClick={handleDateClick}
        editable={editable}
        eventDurationEditable={false}
        eventDrop={handleEventDrop}
        datesSet={(arg) => onRangeChange?.(arg.start, arg.end)}
        eventTimeFormat={{
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }}
        slotLabelFormat={{
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }}
        eventContent={(arg) => {
          const { event } = arg;
          const typeLabel = event.extendedProps.typeLabel;
          const location = event.extendedProps.location;

          const isFixed = event.extendedProps.isFixed;
          const isCancelled = isFixed ? event.extendedProps.cancelled : event.extendedProps.status === 'CANCELLED';
          const isDraft = !isFixed && event.extendedProps.status === 'DRAFT';
          // Situação escrita no selo (não só na cor): 'Missa · Cancelado'
          const badgeLabel =
            !isFixed && (isCancelled || isDraft) ? `${typeLabel} · ${getEventStatusLabel(event.extendedProps.status)}` : typeLabel;

          // Visão mensal: linha compacta (estilo Google Calendar) — detalhes no
          // hover (tooltip) e no clique. Semana/dia/lista: conteúdo completo.
          if (arg.view.type === 'dayGridMonth') {
            return (
              <div
                className={`fc-evt-compact ${isFixed ? 'is-fixed' : ''} ${isCancelled ? 'is-cancelled' : ''} ${isDraft ? 'is-draft' : ''}`}
                style={{ ['--evt-color' as any]: isFixed ? '#64748b' : event.backgroundColor }}
              >
                {arg.timeText && <span className="fc-evt-compact-time">{arg.timeText}</span>}
                {isCancelled && isFixed ? (
                  <span className="fc-evt-cancel-tag">Não haverá</span>
                ) : (
                  <span className="fc-evt-compact-title">{event.title}</span>
                )}
              </div>
            );
          }

          // Na Lista a coluna da esquerda já mostra o horário: fica só o título
          const showHeader = !arg.view.type.startsWith('list') && !!arg.timeText;

          // Semana/dia/lista para a agenda fixa: conteúdo enxuto com relógio
          if (isFixed) {
            return (
              <div className={`fc-event-content-custom is-fixed ${isCancelled ? 'is-cancelled' : ''}`}>
                {showHeader && (
                  <div className="fc-event-header-custom">
                    <span className="fc-event-icon" aria-hidden="true">🕐</span>
                    <span className="fc-event-time">{arg.timeText}</span>
                  </div>
                )}
                <div className="fc-event-title-custom">{event.title}</div>
                {isCancelled && event.extendedProps.cancelReason && (
                  <div className="fc-event-cancel-reason">{event.extendedProps.cancelReason}</div>
                )}
                <div className="fc-event-type-badge">{isCancelled ? 'Não haverá' : 'Agenda fixa'}</div>
              </div>
            );
          }

          return (
            <div className={`fc-event-content-custom ${isCancelled ? 'is-cancelled' : ''}`}>
              {showHeader && (
                <div className="fc-event-header-custom">
                  <span className="fc-event-time">{arg.timeText}</span>
                </div>
              )}
              <div className="fc-event-title-custom">{event.title}</div>
              {location && <div className="fc-event-location">Local: {location}</div>}
              <div className="fc-event-type-badge">{badgeLabel}</div>
            </div>
          );
        }}
        eventDidMount={(info) => {
          // Tooltip nativo com os detalhes (padrão de mercado: detalhes no hover)
          const p = info.event.extendedProps as any;
          const lines = [
            `${info.timeText ? `${info.timeText} · ` : ''}${info.event.title}`,
            p.isFixed
              ? p.cancelled
                ? `Não haverá${p.cancelReason ? ` — ${p.cancelReason}` : ''}`
                : 'Agenda fixa da comunidade'
              : [p.typeLabel, p.status && p.status !== 'PUBLISHED' ? getEventStatusLabel(p.status) : null, p.location]
                  .filter(Boolean)
                  .join(' · '),
            p.community?.name,
          ].filter(Boolean);
          info.el.setAttribute('title', lines.join('\n'));
        }}
        dayMaxEvents={3}
        moreLinkText={(num) => `+${num} ${num === 1 ? 'evento' : 'eventos'}`}
        slotMinTime={hourText(firstHour)}
        slotMaxTime={hourText(lastHour)}
        nowIndicator
        weekends
        dayHeaderFormat={{ weekday: 'short' }}
        views={{
          dayGridMonth: { titleFormat: { year: 'numeric', month: 'long' } },
        }}
      />
    </div>
  );
};

export default EventCalendar;
