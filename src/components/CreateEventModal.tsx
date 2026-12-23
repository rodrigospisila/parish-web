import React, { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { eventStatuses, eventTypes } from '../constants/eventOptions';
import { useCoordinatedPastoralIds } from '../hooks/useCoordinatedPastoralIds';
import { notify } from '../services/notification.service';
import { getErrorMessage } from '../services/api';
import { applyDuration, generateRecurrenceDates, getEventDuration } from '../utils/recurrenceHelper';
import RecurrenceForm from './RecurrenceForm';
import RoomSelect from './RoomSelect';
import { DateInput, DateTimeInput } from './DateInput';
import { useAuth } from '../contexts/AuthContext';
import { CommunitySearchSelect, confirmAction, runEach, useDialog, useSubmitLock } from './ui';
import './CreateEventModal.css';

const API_URL = import.meta.env.VITE_API_URL;

interface Community {
  id: string;
  name: string;
  parish?: {
    id: string;
    name: string;
  };
}

interface Pastoral {
  id: string;
  name: string;
  communityId: string;
}

interface EventPastoral {
  communityPastoralId: string;
  requiredPeople?: number;
  communityPastoral?: {
    name?: string;
    globalPastoral?: {
      name: string;
    };
  };
}

interface EventFormData {
  title: string;
  description: string;
  type: string;
  startDate: string;
  endDate: string;
  location: string;
  isRecurring: boolean;
  recurrenceType: string;
  recurrenceInterval: number;
  recurrenceDays: string;
  recurrenceEndDate: string;
  isPublic: boolean;
  status: string;
  communityId: string;
}

interface SelectedPastoral {
  id: string;
  name: string;
  requiredPeople: number;
}

interface CreateEventModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  /** Recarrega a agenda sem fechar o modal (série de eventos gravada só em parte) */
  onDataChanged?: () => void;
  /** Comunidade já escolhida no filtro da agenda: evento novo nasce nela */
  defaultCommunity?: { id: string; name: string } | null;
  pastorals: Pastoral[];
  editingEvent?: {
    id: string;
    title: string;
    description?: string;
    type: string;
    startDate: string;
    endDate?: string;
    location?: string;
    isRecurring: boolean;
    isPublic: boolean;
    status: string;
    community: Community;
    eventPastorals?: EventPastoral[];
  } | null;
  initialStartDate?: string;
}

/** ISO do servidor (UTC) → 'AAAA-MM-DDTHH:mm' no horário local, para o campo datetime. */
const toLocalDateTimeInput = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** 'AAAA-MM-DDTHH:mm' local (datetime-local) → ISO com 'Z' (instante real). */
const toIsoInstant = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
};

/** 'AAAA-MM-DD' somado de n dias (meio-dia local: o horário de verão não muda o dia) */
const addDays = (day: string, n: number) => {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + n);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/**
 * "Dia inteiro" pela regra da API e do app: início 00:00 e fim 00:00 de outro
 * dia (o dia SEGUINTE ao último). Valores no formato do campo, 'AAAA-MM-DDTHH:mm'.
 */
const isAllDayRange = (start: string, end: string) =>
  !!start && !!end && start.slice(11, 16) === '00:00' && end.slice(11, 16) === '00:00' && end.slice(0, 10) > start.slice(0, 10);

const allDayRange = (firstDay: string, lastDay: string) => ({
  startDate: firstDay ? `${firstDay}T00:00` : '',
  endDate: firstDay ? `${addDays(lastDay && lastDay > firstDay ? lastDay : firstDay, 1)}T00:00` : '',
});

/** Hora sugerida ao desmarcar "Dia inteiro" (a mesma do clique num dia do calendário) */
const DEFAULT_EVENT_TIME = '19:00';

const buildInitialForm = (communityId = '', initialStartDate = ''): EventFormData => ({
  title: '',
  description: '',
  type: 'MASS',
  startDate: initialStartDate,
  endDate: '',
  location: '',
  isRecurring: false,
  recurrenceType: '',
  recurrenceInterval: 1,
  recurrenceDays: '[]',
  recurrenceEndDate: '',
  isPublic: true,
  // Evento novo já sai publicado; rascunho é escolha explícita
  status: 'PUBLISHED',
  communityId,
});

/**
 * Plataforma e diocese veem centenas de comunidades: o evento novo não nasce na
 * comunidade de fé de quem cria, a escolha é explícita.
 */
const BROAD_SCOPE_ROLES = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN'];

/** Acima disto, a série de eventos pede confirmação antes de criar */
const RECURRENCE_CONFIRM_ABOVE = 12;

const formatDayBR = (value: string) => new Date(value).toLocaleDateString('pt-BR');

const STATUS_HINTS: Record<string, string> = {
  DRAFT: 'Rascunho: o evento não é anunciado no Início do app nem gera lembrete. Escolha "Publicado" quando estiver pronto.',
  CANCELLED: 'Cancelado: o evento sai do calendário dos fiéis no app.',
};

const CreateEventModal: React.FC<CreateEventModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  onDataChanged,
  defaultCommunity,
  pastorals,
  editingEvent,
  initialStartDate = '',
}) => {
  const { user: currentUser } = useAuth();
  const coordinatedIds = useCoordinatedPastoralIds();
  const [currentStep, setCurrentStep] = useState(1);
  const salvar = useSubmitLock();
  const [formData, setFormData] = useState<EventFormData>(buildInitialForm());
  // "Dia inteiro": só data, sem hora (grava 00:00 até 00:00 do dia seguinte ao último)
  const [allDay, setAllDay] = useState(false);
  const [pastoralSearch, setPastoralSearch] = useState('');
  const [selectedPastorals, setSelectedPastorals] = useState<SelectedPastoral[]>([]);
  // Nome da comunidade escolhida (o seletor busca no servidor, não há lista inteira)
  const [communityLabel, setCommunityLabel] = useState('');
  const defaultCommunityId = defaultCommunity?.id;
  const defaultCommunityName = defaultCommunity?.name;
  // Retrato do formulário ao abrir: diferença = alterações não salvas
  const [baseline, setBaseline] = useState('');
  // Série gravada só em parte: as datas que faltam, válidas enquanto o formulário não mudar
  const [pendingSeries, setPendingSeries] = useState<{ key: string; dates: string[]; total: number } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    if (editingEvent) {
      const initialForm: EventFormData = {
        title: editingEvent.title,
        description: editingEvent.description || '',
        type: editingEvent.type,
        // O servidor devolve UTC ('...Z'); o campo mostra o horário local
        startDate: toLocalDateTimeInput(editingEvent.startDate),
        endDate: editingEvent.endDate ? toLocalDateTimeInput(editingEvent.endDate) : '',
        location: editingEvent.location || '',
        isRecurring: false,
        recurrenceType: '',
        recurrenceInterval: 1,
        recurrenceDays: '[]',
        recurrenceEndDate: '',
        isPublic: editingEvent.isPublic,
        status: editingEvent.status,
        communityId: editingEvent.community.id,
      };
      const initialPastorals =
        editingEvent.eventPastorals?.map((eventPastoral) => ({
          id: eventPastoral.communityPastoralId,
          name:
            eventPastoral.communityPastoral?.globalPastoral?.name ||
            eventPastoral.communityPastoral?.name ||
            'Pastoral',
          requiredPeople: eventPastoral.requiredPeople || 0,
        })) || [];
      setFormData(initialForm);
      setAllDay(isAllDayRange(initialForm.startDate, initialForm.endDate));
      setSelectedPastorals(initialPastorals);
      setBaseline(JSON.stringify([initialForm, initialPastorals]));
      setCommunityLabel(editingEvent.community.name);
    } else {
      const ownCommunityId = BROAD_SCOPE_ROLES.includes(currentUser?.role ?? '') ? '' : currentUser?.communityId || '';
      const initialForm = buildInitialForm(defaultCommunityId || ownCommunityId, initialStartDate);
      setFormData(initialForm);
      setAllDay(false);
      setSelectedPastorals([]);
      setBaseline(JSON.stringify([initialForm, []]));
      setCommunityLabel(defaultCommunityName ?? '');
    }

    setPastoralSearch('');
    setCurrentStep(1);
    setPendingSeries(null);
  }, [currentUser?.communityId, currentUser?.role, defaultCommunityId, defaultCommunityName, editingEvent, initialStartDate, isOpen]);

  const availablePastorals = useMemo(() => {
    const selectedCommunityId = formData.communityId || currentUser?.communityId;
    if (!selectedCommunityId) {
      return [];
    }

    let scopedPastorals = pastorals.filter((pastoral) => pastoral.communityId === selectedCommunityId);

    if (currentUser?.role === 'PASTORAL_COORDINATOR') {
      // Só as que coordena: participar não dá gestão no backend
      scopedPastorals = scopedPastorals.filter((pastoral) => !!coordinatedIds?.has(pastoral.id));
    }

    if (pastoralSearch.trim()) {
      const searchTerm = pastoralSearch.toLowerCase();
      scopedPastorals = scopedPastorals.filter((pastoral) => pastoral.name.toLowerCase().includes(searchTerm));
    }

    return scopedPastorals;
  }, [currentUser, coordinatedIds, formData.communityId, pastoralSearch, pastorals]);

  const closeAndReset = () => {
    setFormData(buildInitialForm(currentUser?.communityId || '', initialStartDate));
    setAllDay(false);
    setSelectedPastorals([]);
    setPastoralSearch('');
    setCurrentStep(1);
    setPendingSeries(null);
    onClose();
  };

  const firstDay = allDay ? formData.startDate.slice(0, 10) : '';
  // Evento de um dia só: o "Último dia" fica vazio
  const lastDayValue = allDay && formData.endDate ? addDays(formData.endDate.slice(0, 10), -1) : '';
  const lastDay = lastDayValue !== firstDay ? lastDayValue : '';

  const toggleAllDay = (checked: boolean) => {
    setAllDay(checked);
    const startDay = formData.startDate.slice(0, 10);
    if (checked) {
      setFormData({ ...formData, ...allDayRange(startDay, formData.endDate.slice(0, 10)) });
      return;
    }
    setFormData({ ...formData, startDate: startDay ? `${startDay}T${DEFAULT_EVENT_TIME}` : '', endDate: '' });
  };

  const formKey = JSON.stringify([formData, selectedPastorals]);
  const activePending = pendingSeries && pendingSeries.key === formKey ? pendingSeries : null;

  const dialog = useDialog({
    open: isOpen,
    onClose: closeAndReset,
    isDirty: formKey !== baseline,
  });

  /**
   * Primeiro campo que o navegador recusa (hora 25:00, data inexistente, vagas 0...)
   * numa etapa ou no formulário todo: as etapas ocultas não mostram o aviso sozinhas.
   */
  const firstInvalidField = (step?: number) => {
    const scope = step ? formRef.current?.querySelector(`[data-step="${step}"]`) : formRef.current;
    if (!scope) return null;
    return (
      Array.from(scope.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')).find(
        (field) => !field.disabled && !field.validity.valid,
      ) ?? null
    );
  };

  const showInvalidField = (field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement) => {
    const step = Number(field.closest('[data-step]')?.getAttribute('data-step')) || currentStep;
    if (step !== currentStep) setCurrentStep(step);
    // Depois de a etapa aparecer, o navegador consegue focar e mostrar o aviso
    window.setTimeout(() => {
      field.focus();
      field.reportValidity();
    }, 0);
  };

  const validateStep1 = () => {
    if (!formData.title.trim()) {
      notify.warning('Título é obrigatório');
      return false;
    }

    if (!formData.startDate) {
      notify.warning(allDay ? 'Informe o primeiro dia do evento' : 'Data e hora de início são obrigatórias');
      return false;
    }

    if (!formData.communityId) {
      notify.warning('Comunidade é obrigatória');
      return false;
    }

    if (formData.endDate && new Date(formData.endDate) < new Date(formData.startDate)) {
      notify.warning('Data de fim não pode ser anterior ao início');
      return false;
    }

    return true;
  };

  const validateStep2 = () => {
    if (formData.isRecurring && !editingEvent) {
      if (!formData.recurrenceType) {
        notify.warning('Selecione o tipo de recorrência');
        return false;
      }

      if (formData.recurrenceType === 'CUSTOM') {
        const selectedDays = formData.recurrenceDays ? JSON.parse(formData.recurrenceDays) : [];
        if (selectedDays.length === 0) {
          notify.warning('Selecione ao menos um dia da semana para a recorrência');
          return false;
        }
      }
    }

    return true;
  };

  const goToNextStep = () => {
    const invalidField = firstInvalidField(currentStep);
    if (invalidField) {
      showInvalidField(invalidField);
      return;
    }

    if (currentStep === 1 && !validateStep1()) {
      return;
    }

    if (currentStep === 2 && !validateStep2()) {
      return;
    }

    setCurrentStep((step) => Math.min(step + 1, 3));
  };

  const goToPreviousStep = () => {
    setCurrentStep((step) => Math.max(step - 1, 1));
  };

  const handlePastoralToggle = (pastoral: Pastoral) => {
    const isSelected = selectedPastorals.some((selectedPastoral) => selectedPastoral.id === pastoral.id);

    if (isSelected) {
      setSelectedPastorals((selected) => selected.filter((selectedPastoral) => selectedPastoral.id !== pastoral.id));
      return;
    }

    setSelectedPastorals((selected) => [
      ...selected,
      { id: pastoral.id, name: pastoral.name, requiredPeople: 0 },
    ]);
  };

  const handlePastoralRequirementChange = (pastoralId: string, requiredPeople: number) => {
    setSelectedPastorals((selected) =>
      selected.map((pastoral) =>
        pastoral.id === pastoralId ? { ...pastoral, requiredPeople: Math.max(0, requiredPeople) } : pastoral,
      ),
    );
  };

  const buildEventPayload = (startDate = formData.startDate, endDate = formData.endDate) => {
    // Na edição, campo esvaziado vai como null (apaga); undefined manteria o valor antigo
    const cleared = editingEvent ? null : undefined;
    return {
      title: formData.title.trim(),
      description: formData.description.trim() || cleared,
      type: formData.type,
      // Instante com fuso (A19): 'AAAA-MM-DDTHH:mm' sem 'Z' era gravado como UTC
      startDate: toIsoInstant(startDate),
      endDate: endDate ? toIsoInstant(endDate) : cleared,
      location: formData.location.trim() || cleared,
      isRecurring: editingEvent?.isRecurring || false,
      // Sem maxParticipants: não há inscrição em evento em nenhum cliente; fora do
      // corpo, a edição não apaga um limite já gravado
      isPublic: formData.isPublic,
      status: formData.status,
      communityId: formData.communityId,
    };
  };

  const syncEventPastorals = async (
    eventId: string,
    selected: SelectedPastoral[],
    currentPastoralIds: string[],
    token: string | null,
  ) => {
    const headers = { Authorization: `Bearer ${token}` };
    const selectedIds = selected.map((pastoral) => pastoral.id);
    const removedIds = currentPastoralIds.filter((pastoralId) => !selectedIds.includes(pastoralId));

    await Promise.all([
      ...selected.map((pastoral) =>
        axios.post(
          `${API_URL}/events/${eventId}/pastorals`,
          {
            communityPastoralId: pastoral.id,
            requiredPeople: pastoral.requiredPeople,
          },
          { headers },
        ),
      ),
      ...removedIds.map((pastoralId) =>
        axios.delete(`${API_URL}/events/${eventId}/pastorals/${pastoralId}`, { headers }),
      ),
    ]);
  };

  const buildRecurrenceDates = () =>
    generateRecurrenceDates(formData.startDate, {
      type: formData.recurrenceType as 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'CUSTOM',
      interval: formData.recurrenceInterval,
      days: formData.recurrenceDays ? JSON.parse(formData.recurrenceDays) : [],
      endDate: formData.recurrenceEndDate || undefined,
    });

  /** Cria um evento por data, em série, parando no primeiro erro (o resto fica para tentar de novo). */
  const createRecurringEvents = async (token: string | null, dates: string[]) => {
    const headers = { Authorization: `Bearer ${token}` };
    const duration = getEventDuration(formData.startDate, formData.endDate);
    let pastoralFailures = 0;

    const result = await runEach(
      dates,
      async (date) => {
        const response = await axios.post(
          `${API_URL}/events`,
          buildEventPayload(date, applyDuration(date, duration)),
          { headers },
        );
        // O evento já foi gravado: falha só nas pastorais não pode fazê-lo ser criado de novo
        try {
          await syncEventPastorals(response.data.id, selectedPastorals, [], token);
        } catch {
          pastoralFailures += 1;
        }
      },
      { stopOnError: true },
    );

    return { ...result, pastoralFailures };
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();

    if (!validateStep1() || !validateStep2()) {
      return;
    }

    if (currentUser?.role === 'PASTORAL_COORDINATOR' && selectedPastorals.length === 0) {
      notify.warning('Selecione ao menos uma pastoral para este evento');
      return;
    }

    await salvar.run(async () => {
      try {
        const token = localStorage.getItem('token');
        const headers = { Authorization: `Bearer ${token}` };

        if (editingEvent) {
          await axios.patch(`${API_URL}/events/${editingEvent.id}`, buildEventPayload(), { headers });
          await syncEventPastorals(
            editingEvent.id,
            selectedPastorals,
            editingEvent.eventPastorals?.map((eventPastoral) => eventPastoral.communityPastoralId) || [],
            token,
          );
          notify.success('Evento atualizado com sucesso!');
        } else if (formData.isRecurring) {
          const dates = activePending?.dates ?? buildRecurrenceDates();
          if (dates.length === 0) {
            notify.warning('Nenhuma data cai nessa recorrência: confira os dias e a data de término.');
            return;
          }
          if (!activePending && dates.length > RECURRENCE_CONFIRM_ABOVE) {
            const confirmed = await confirmAction({
              title: `Criar ${dates.length} eventos?`,
              text:
                `Cada data vira um evento separado, de ${formatDayBR(dates[0])} a ${formatDayBR(dates[dates.length - 1])}. ` +
                'Para desfazer depois, é preciso excluir um por um.',
              confirmLabel: `Criar ${dates.length} eventos`,
            });
            if (!confirmed) return;
          }

          const total = activePending?.total ?? dates.length;
          const result = await createRecurringEvents(token, dates);
          if (result.pastoralFailures > 0) {
            notify.warning(
              `Em ${result.pastoralFailures} evento(s) as pastorais não foram vinculadas. Abra cada um na agenda e confira.`,
            );
          }
          if (result.failed.length > 0) {
            // Parte gravada: o modal fica aberto e o próximo Salvar cria só as datas que faltam
            setPendingSeries({ key: formKey, dates: result.pending, total });
            onDataChanged?.();
            notify.error(
              `${total - result.pending.length} de ${total} eventos criados. Os demais não foram gravados ` +
                `(${getErrorMessage(result.failed[0].error, 'erro ao salvar')}): clique em "Criar os que faltam" para tentar só eles.`,
            );
            return;
          }
          notify.success(`${total} eventos criados com sucesso!`);
        } else {
          const response = await axios.post(`${API_URL}/events`, buildEventPayload(), { headers });
          await syncEventPastorals(response.data.id, selectedPastorals, [], token);
          notify.success('Evento criado com sucesso!');
        }

        onSuccess();
        closeAndReset();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar o evento'));
      }
    });
  };

  if (!isOpen) {
    return null;
  }

  return (
    <div className="modal-overlay create-event-modal-overlay" {...dialog.overlayProps}>
      <div className="modal-content create-event-modal" {...dialog.dialogProps}>
        <button className="modal-close" onClick={closeAndReset} type="button" aria-label="Fechar">
          ×
        </button>

        <div className="modal-header">
          <div className="modal-headline">
            <h2 {...dialog.titleProps}>{editingEvent ? 'Editar evento' : 'Novo evento'}</h2>
            <p className="modal-subtitle">
              Organize dados, recorrência e pastorais antes de salvar na agenda.
            </p>
          </div>

          <div className="step-indicator" aria-label="Etapas do formulário">
            {['Dados', 'Detalhes', 'Pastorais'].map((label, index) => {
              const step = index + 1;
              return (
                <div key={label} className={`step ${currentStep >= step ? 'active' : ''}`}>
                  <span className="step-number">{step}</span>
                  <span className="step-label">{label}</span>
                </div>
              );
            })}
          </div>

          <div className="step-progress">
            <div className="step-progress-bar" style={{ width: `${(currentStep / 3) * 100}%` }} />
          </div>
        </div>

        <form ref={formRef} onSubmit={handleSubmit}>
          <div className="form-wrapper">
            <section className={`step-content ${currentStep === 1 ? 'active' : ''}`} data-step="1">
              <div className="form-section">
                <h3>Dados do evento</h3>

                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="evento-titulo">Título *</label>
                    <input
                      id="evento-titulo"
                      type="text"
                      required
                      value={formData.title}
                      onChange={(event) => setFormData({ ...formData, title: event.target.value })}
                      placeholder="Nome do evento"
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="evento-tipo">Tipo *</label>
                    <select
                      id="evento-tipo"
                      required
                      value={formData.type}
                      onChange={(event) => setFormData({ ...formData, type: event.target.value })}
                    >
                      {eventTypes.map((type) => (
                        <option key={type.value} value={type.value}>
                          {type.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="evento-comunidade">Comunidade *</label>
                    <CommunitySearchSelect
                      id="evento-comunidade"
                      value={formData.communityId}
                      onChange={(communityId, community) => {
                        setFormData({ ...formData, communityId });
                        setCommunityLabel(community?.name ?? '');
                        setSelectedPastorals([]);
                        setPastoralSearch('');
                      }}
                      placeholder="Selecione uma comunidade"
                      searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                      selectedLabel={communityLabel || undefined}
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="evento-status">Situação *</label>
                    <select
                      id="evento-status"
                      required
                      value={formData.status}
                      onChange={(event) => setFormData({ ...formData, status: event.target.value })}
                    >
                      {eventStatuses.map((status) => (
                        <option key={status.value} value={status.value}>
                          {status.label}
                        </option>
                      ))}
                    </select>
                    {STATUS_HINTS[formData.status] && (
                      <small className="event-status-hint">{STATUS_HINTS[formData.status]}</small>
                    )}
                  </div>
                </div>

                <div className="form-checkboxes">
                  <label className="checkbox-label">
                    <input type="checkbox" checked={allDay} onChange={(event) => toggleAllDay(event.target.checked)} />
                    <span>Dia inteiro (sem horário, como festa do padroeiro ou retiro)</span>
                  </label>
                </div>

                {allDay ? (
                  <div className="form-row">
                    <div className="form-group">
                      <label htmlFor="evento-inicio">Primeiro dia *</label>
                      <DateInput
                        id="evento-inicio"
                        required
                        value={firstDay}
                        onChange={(day) => setFormData({ ...formData, ...allDayRange(day, lastDay) })}
                      />
                    </div>

                    <div className="form-group">
                      <label htmlFor="evento-fim">Último dia</label>
                      <DateInput
                        id="evento-fim"
                        value={lastDay}
                        min={firstDay || undefined}
                        onChange={(day) => setFormData({ ...formData, ...allDayRange(firstDay, day) })}
                      />
                      <small className="event-status-hint">Deixe vazio se for um dia só.</small>
                    </div>
                  </div>
                ) : (
                  <div className="form-row">
                    <div className="form-group">
                      <label htmlFor="evento-inicio">Data/hora início *</label>
                      <DateTimeInput
                        id="evento-inicio"
                        timeLabel="Hora de início"
                        required
                        value={formData.startDate}
                        onChange={(value) => setFormData({ ...formData, startDate: value })}
                      />
                    </div>

                    <div className="form-group">
                      <label htmlFor="evento-fim">Data/hora fim</label>
                      <DateTimeInput
                        id="evento-fim"
                        timeLabel="Hora de término"
                        value={formData.endDate}
                        onChange={(value) => setFormData({ ...formData, endDate: value })}
                      />
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className={`step-content ${currentStep === 2 ? 'active' : ''}`} data-step="2">
              <div className="form-section">
                <h3>Detalhes e recorrência</h3>

                <div className="form-group">
                  <label htmlFor="evento-descricao">Descrição</label>
                  <textarea
                    id="evento-descricao"
                    value={formData.description}
                    onChange={(event) => setFormData({ ...formData, description: event.target.value })}
                    placeholder="Detalhes sobre o evento"
                    rows={3}
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="evento-local">Local</label>
                  <RoomSelect
                    id="evento-local"
                    communityId={formData.communityId || currentUser?.communityId || undefined}
                    value={formData.location}
                    onChange={(location) => setFormData({ ...formData, location })}
                    placeholder="Local do evento"
                  />
                  <small className="event-status-hint">
                    Aqui só fica registrado o local. Para reservar o espaço e evitar choque de horário, use Espaços.
                  </small>
                </div>

                <div className="form-checkboxes">
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={formData.isPublic}
                      onChange={(event) => setFormData({ ...formData, isPublic: event.target.checked })}
                    />
                    <span>Evento público</span>
                  </label>

                  {!editingEvent && (
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={formData.isRecurring}
                        onChange={(event) =>
                          setFormData({
                            ...formData,
                            isRecurring: event.target.checked,
                            recurrenceType: event.target.checked ? formData.recurrenceType : '',
                          })
                        }
                      />
                      <span>Criar recorrência</span>
                    </label>
                  )}
                </div>

                {formData.isRecurring && !editingEvent && (
                  <RecurrenceForm
                    isRecurring={formData.isRecurring}
                    recurrenceType={formData.recurrenceType}
                    recurrenceInterval={formData.recurrenceInterval}
                    recurrenceDays={formData.recurrenceDays}
                    recurrenceEndDate={formData.recurrenceEndDate}
                    startDate={formData.startDate}
                    onChange={(field, value) => setFormData({ ...formData, [field]: value })}
                  />
                )}
              </div>
            </section>

            <section className={`step-content ${currentStep === 3 ? 'active' : ''}`} data-step="3">
              <div className="form-section">
                <h3>Pastorais envolvidas</h3>
                <p className="section-description">
                  Selecione as pastorais responsáveis ou participantes e informe a quantidade de vagas planejada.
                </p>

                <div className="pastoral-search">
                  <input
                    type="text"
                    placeholder="Buscar pastoral..."
                    aria-label="Buscar pastoral"
                    value={pastoralSearch}
                    onChange={(event) => setPastoralSearch(event.target.value)}
                    className="search-input"
                  />
                </div>

                <div className="pastoral-selection">
                  {availablePastorals.length === 0 ? (
                    <div className="empty-state">
                      <p>
                        {formData.communityId || currentUser?.communityId
                          ? 'Nenhuma pastoral encontrada para esta comunidade'
                          : 'Selecione uma comunidade para listar as pastorais'}
                      </p>
                    </div>
                  ) : (
                    <div className="pastoral-grid">
                      {availablePastorals.map((pastoral) => {
                        const selectedPastoral = selectedPastorals.find((selected) => selected.id === pastoral.id);
                        const isSelected = Boolean(selectedPastoral);

                        return (
                          <div
                            key={pastoral.id}
                            className={`pastoral-card ${isSelected ? 'selected' : ''}`}
                            onClick={() => handlePastoralToggle(pastoral)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                handlePastoralToggle(pastoral);
                              }
                            }}
                          >
                            <div className="pastoral-card-header">
                              <input
                                type="checkbox"
                                aria-label={`Selecionar ${pastoral.name}`}
                                checked={isSelected}
                                onChange={(event) => {
                                  event.stopPropagation();
                                  handlePastoralToggle(pastoral);
                                }}
                              />
                              <h4>{pastoral.name}</h4>
                            </div>

                            {isSelected && (
                              <div className="pastoral-card-config" onClick={(event) => event.stopPropagation()}>
                                <label>
                                  Vagas planejadas
                                  <input
                                    type="number"
                                    min="0"
                                    value={selectedPastoral?.requiredPeople || 0}
                                    onChange={(event) =>
                                      handlePastoralRequirementChange(
                                        pastoral.id,
                                        parseInt(event.target.value, 10) || 0,
                                      )
                                    }
                                  />
                                </label>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {selectedPastorals.length > 0 && (
                  <div className="selected-pastorals-summary">
                    <h4>Selecionadas ({selectedPastorals.length})</h4>
                    <div className="summary-list">
                      {selectedPastorals.map((pastoral) => (
                        <div key={pastoral.id} className="summary-item">
                          <span className="pastoral-name">{pastoral.name}</span>
                          <span className="pastoral-requirement">
                            {pastoral.requiredPeople > 0 ? `${pastoral.requiredPeople} vagas` : 'Sem vagas definidas'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>

          <div className="modal-actions">
            <button type="button" className="btn-cancel" onClick={closeAndReset}>
              Cancelar
            </button>

            {currentStep > 1 && (
              <button type="button" className="btn-secondary" onClick={goToPreviousStep}>
                Anterior
              </button>
            )}

            {currentStep < 3 ? (
              <button key="next" type="button" className="btn-primary" onClick={goToNextStep}>
                Próximo
              </button>
            ) : (
              <button
                key="submit"
                type="submit"
                className="btn-submit"
                disabled={salvar.busy}
                onClick={(clickEvent) => {
                  // Campo recusado numa etapa oculta: volta para ela em vez de o botão parecer quebrado
                  const invalidField = firstInvalidField();
                  if (!invalidField) return;
                  clickEvent.preventDefault();
                  showInvalidField(invalidField);
                }}
              >
                {salvar.busy
                  ? 'Salvando…'
                  : editingEvent
                    ? 'Salvar'
                    : activePending
                      ? `Criar os ${activePending.dates.length} que faltam`
                      : 'Cadastrar'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};

export default CreateEventModal;
