import React, { useId } from 'react';
import { DateInput } from './DateInput';
import { formatEndDateBR, generateRecurrenceDates, type RecurrenceType } from '../utils/recurrenceHelper';
import './RecurrenceForm.css';

interface RecurrenceFormProps {
  isRecurring: boolean;
  recurrenceType: string;
  recurrenceInterval: number;
  recurrenceDays: string;
  recurrenceEndDate: string;
  /** Início do evento ('AAAA-MM-DDTHH:mm'): para contar quantos eventos a série cria */
  startDate?: string;
  onChange: (field: string, value: any) => void;
}

const recurrenceTypes = [
  { value: 'DAILY', label: 'Diário' },
  { value: 'WEEKLY', label: 'Semanal' },
  { value: 'MONTHLY', label: 'Mensal' },
  { value: 'CUSTOM', label: 'Personalizado' },
];

const weekDays = [
  { value: 0, label: 'Dom' },
  { value: 1, label: 'Seg' },
  { value: 2, label: 'Ter' },
  { value: 3, label: 'Qua' },
  { value: 4, label: 'Qui' },
  { value: 5, label: 'Sex' },
  { value: 6, label: 'Sáb' },
];

const parseSelectedDays = (recurrenceDays: string) => {
  try {
    const days = recurrenceDays ? JSON.parse(recurrenceDays) : [];
    return Array.isArray(days) ? days : [];
  } catch {
    return [];
  }
};

const RecurrenceForm: React.FC<RecurrenceFormProps> = ({
  isRecurring,
  recurrenceType,
  recurrenceInterval,
  recurrenceDays,
  recurrenceEndDate,
  startDate,
  onChange,
}) => {
  const uid = useId();
  const selectedDays = parseSelectedDays(recurrenceDays);
  // Prévia da série: cada data vira um evento separado
  const previewDates =
    startDate && recurrenceType
      ? generateRecurrenceDates(startDate, {
          type: recurrenceType as RecurrenceType,
          interval: recurrenceInterval,
          days: selectedDays,
          endDate: recurrenceEndDate || undefined,
        })
      : [];
  const formatDay = (value: string) => new Date(value).toLocaleDateString('pt-BR');

  const toggleDay = (day: number) => {
    const days = selectedDays.includes(day)
      ? selectedDays.filter((selectedDay: number) => selectedDay !== day)
      : [...selectedDays, day].sort((a, b) => a - b);
    onChange('recurrenceDays', JSON.stringify(days));
  };

  if (!isRecurring) {
    return null;
  }

  return (
    <div className="recurrence-form">
      <div className="recurrence-header">
        <h4>Configurar recorrência</h4>
      </div>

      <div className="form-group">
        <label htmlFor={`${uid}-tipo`}>Tipo de recorrência *</label>
        <select id={`${uid}-tipo`} value={recurrenceType} onChange={(event) => onChange('recurrenceType', event.target.value)} required>
          <option value="">Selecione o tipo</option>
          {recurrenceTypes.map((type) => (
            <option key={type.value} value={type.value}>
              {type.label}
            </option>
          ))}
        </select>
      </div>

      {recurrenceType && recurrenceType !== 'CUSTOM' && (
        <div className="form-group">
          <label htmlFor={`${uid}-intervalo`}>
            Repetir a cada{' '}
            {recurrenceType === 'DAILY' && 'dia(s)'}
            {recurrenceType === 'WEEKLY' && 'semana(s)'}
            {recurrenceType === 'MONTHLY' && 'mês(es)'}
          </label>
          <input
            id={`${uid}-intervalo`}
            type="number"
            min="1"
            max="12"
            value={recurrenceInterval}
            onChange={(event) => onChange('recurrenceInterval', parseInt(event.target.value, 10) || 1)}
            required
          />
        </div>
      )}

      {recurrenceType === 'CUSTOM' && (
        <div className="form-group">
          <label id={`${uid}-dias`}>Dias da semana *</label>
          <div className="weekday-selector" role="group" aria-labelledby={`${uid}-dias`}>
            {weekDays.map((day) => (
              <button
                key={day.value}
                type="button"
                className={`weekday-btn ${selectedDays.includes(day.value) ? 'selected' : ''}`}
                aria-pressed={selectedDays.includes(day.value)}
                onClick={() => toggleDay(day.value)}
              >
                {day.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="form-group">
        <label htmlFor={`${uid}-termino`}>Data de término</label>
        <DateInput id={`${uid}-termino`} value={recurrenceEndDate} onChange={(value) => onChange('recurrenceEndDate', value)} />
      </div>

      <div className="recurrence-summary">
        <strong>Resumo:</strong>{' '}
        {recurrenceType === 'DAILY' && `Repete a cada ${recurrenceInterval} dia(s)`}
        {recurrenceType === 'WEEKLY' && `Repete a cada ${recurrenceInterval} semana(s)`}
        {recurrenceType === 'MONTHLY' && `Repete a cada ${recurrenceInterval} mês(es)`}
        {recurrenceType === 'CUSTOM' &&
          selectedDays.length > 0 &&
          `Repete em: ${selectedDays
            .map((day: number) => weekDays.find((weekDay) => weekDay.value === day)?.label)
            .join(', ')}`}
        {!recurrenceType && 'Selecione uma recorrência'}
        {recurrenceEndDate && ` até ${formatEndDateBR(recurrenceEndDate)}`}
        {previewDates.length > 0 && (
          <p className="recurrence-count">
            {previewDates.length === 1
              ? `Será criado 1 evento, em ${formatDay(previewDates[0])}.`
              : `Serão criados ${previewDates.length} eventos separados, de ${formatDay(previewDates[0])} a ${formatDay(
                  previewDates[previewDates.length - 1],
                )}.`}
            {!recurrenceEndDate && ' Sem data de término, a série para em 52 eventos.'}
          </p>
        )}
        {startDate && recurrenceType && previewDates.length === 0 && (
          <p className="recurrence-count">Nenhuma data cai nessa regra: confira os dias e a data de término.</p>
        )}
      </div>
    </div>
  );
};

export default RecurrenceForm;
