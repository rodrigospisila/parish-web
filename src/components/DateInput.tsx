import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import './DateInput.css';

/**
 * Campos de data/hora no formato brasileiro, independentes do idioma do
 * navegador: o `<input type="date">` nativo exibe mm/dd/yyyy e AM/PM quando o
 * Windows/Chrome está em inglês. Aqui o usuário digita dd/mm/aaaa (máscara) e
 * o componente entrega/recebe o valor ISO que o resto do sistema já usa
 * (`aaaa-mm-dd`, `HH:mm`, `aaaa-mm-ddTHH:mm`, `aaaa-mm`). O calendário nativo
 * continua disponível pelo ícone, só como atalho de escolha.
 *
 * Texto que não dá para interpretar NÃO é apagado: fica na tela com uma linha
 * de erro (ligada ao campo por aria-describedby) e o navegador recusa o envio
 * do formulário (setCustomValidity) — o formulário não segue com o valor antigo.
 */

const pad = (n: number) => String(n).padStart(2, '0');

const isoToBr = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};

/** dd/mm/aaaa completo e válido → aaaa-mm-dd; senão null */
const brToIso = (text: string): string | null => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
};

/**
 * Máscara por partes ("05/01/2027", "01/2027"). Sem separador digitado, as
 * barras entram sozinhas a cada parte completa; com a barra digitada pela
 * pessoa, dia e mês podem ter um dígito ("5/1/2027").
 */
const maskParts = (raw: string, limits: number[]): string => {
  if (!raw.includes('/')) {
    const digits = raw.replace(/\D/g, '').slice(0, limits.reduce((sum, limit) => sum + limit, 0));
    const parts: string[] = [];
    let position = 0;
    for (const limit of limits) {
      if (position >= digits.length && parts.length > 0) break;
      parts.push(digits.slice(position, position + limit));
      position += limit;
    }
    return parts.join('/');
  }
  const parts: string[] = [];
  let carry = '';
  for (const segment of raw.split('/')) {
    if (parts.length === limits.length) break;
    const limit = limits[parts.length];
    const digits = carry + segment.replace(/\D/g, '');
    parts.push(digits.slice(0, limit));
    carry = digits.slice(limit);
  }
  while (carry && parts.length < limits.length) {
    const limit = limits[parts.length];
    parts.push(carry.slice(0, limit));
    carry = carry.slice(limit);
  }
  return parts.join('/');
};

const maskDate = (raw: string): string => maskParts(raw, [2, 2, 4]);

const maskMonth = (raw: string): string => maskParts(raw, [2, 4]);

/** Máscara hh:mm; hora de um dígito de 3 a 9 ganha o zero ("730" → 07:30) */
const maskTime = (raw: string): string => {
  if (raw.includes(':')) {
    const [hours, ...rest] = raw.split(':');
    return `${hours.replace(/\D/g, '').slice(0, 2)}:${rest.join('').replace(/\D/g, '').slice(0, 2)}`;
  }
  let digits = raw.replace(/\D/g, '').slice(0, 4);
  if (digits.length >= 2 && Number(digits[0]) >= 3) digits = `0${digits}`.slice(0, 4);
  return digits.length <= 2 ? digits : `${digits.slice(0, 2)}:${digits.slice(2)}`;
};

const DATE_INCOMPLETE = 'Data incompleta — use dd/mm/aaaa';
const DATE_INVALID = 'Data inexistente — confira o dia, o mês e o ano';
const TIME_INCOMPLETE = 'Hora incompleta — use hh:mm';
const TIME_INVALID = 'Hora inválida — use de 00:00 a 23:59';
const MONTH_INCOMPLETE = 'Mês incompleto — use mm/aaaa';
const MONTH_INVALID = 'Mês inválido — use mm/aaaa';

const rangeProblem = (iso: string, min?: string, max?: string): string | null => {
  const low = min?.slice(0, 10);
  const high = max?.slice(0, 10);
  if ((!low || iso >= low) && (!high || iso <= high)) return null;
  if (low && high) return `Escolha uma data entre ${isoToBr(low)} e ${isoToBr(high)}`;
  return low ? `A data não pode ser antes de ${isoToBr(low)}` : `A data não pode ser depois de ${isoToBr(high!)}`;
};

/** Texto digitado → aaaa-mm-dd ('' = vazio) ou o problema para mostrar */
const readDate = (text: string, min?: string, max?: string): { iso: string | null; problem: string | null } => {
  if (!text) return { iso: '', problem: null };
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!m) return { iso: null, problem: DATE_INCOMPLETE };
  const iso = brToIso(`${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}`);
  if (!iso) return { iso: null, problem: DATE_INVALID };
  const outOfRange = rangeProblem(iso, min, max);
  return outOfRange ? { iso: null, problem: outOfRange } : { iso, problem: null };
};

/**
 * Texto digitado → HH:mm. Com `complete` (ao sair do campo), completa as formas
 * curtas: "8" → 08:00, "19" → 19:00, "7:30" → 07:30.
 */
const readTime = (text: string, complete: boolean): { time: string | null; problem: string | null } => {
  if (!text) return { time: '', problem: null };
  const full = /^(\d{1,2}):(\d{2})$/.exec(text);
  const short = complete ? /^(\d{1,2}):?$/.exec(text) : null;
  if (!full && !short) return { time: null, problem: TIME_INCOMPLETE };
  const hours = Number((full ?? short)![1]);
  const minutes = full ? Number(full[2]) : 0;
  if (hours > 23 || minutes > 59) return { time: null, problem: TIME_INVALID };
  return { time: `${pad(hours)}:${pad(minutes)}`, problem: null };
};

/** Texto digitado → aaaa-mm (aceita "5/2027") */
const readMonth = (text: string): { iso: string | null; problem: string | null } => {
  if (!text) return { iso: '', problem: null };
  const m = /^(\d{1,2})\/(\d{4})$/.exec(text);
  if (!m) return { iso: null, problem: MONTH_INCOMPLETE };
  const month = Number(m[1]);
  const year = Number(m[2]);
  if (month < 1 || month > 12 || year < 1900 || year > 2100) return { iso: null, problem: MONTH_INVALID };
  return { iso: `${year}-${pad(month)}`, problem: null };
};

/**
 * Abre o seletor nativo no primeiro clique: sem isto, clicar sobre o input
 * invisível só foca um segmento (dia/mês) — o calendário só abria na 2ª vez.
 */
const openNativePicker = (input: HTMLInputElement | null) => {
  if (!input || input.disabled) return;
  const picker = (input as HTMLInputElement & { showPicker?: () => void }).showPicker;
  try {
    if (typeof picker === 'function') picker.call(input);
    else input.focus();
  } catch {
    input.focus();
  }
};

/**
 * Estado de erro comum aos campos: o problema do texto digitado bloqueia o envio
 * na hora (validação do navegador), mas a linha de erro só aparece quando a
 * pessoa sai do campo ou termina de digitar algo impossível.
 */
const useFieldError = (id: string | undefined, problem: string | null, missingMessage?: string, isEmpty?: boolean) => {
  const autoId = useId();
  const errorId = `${id ?? autoId}-erro`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [showProblem, setShowProblem] = useState(false);
  const missing = isEmpty && missingMessage ? missingMessage : null;
  const message = (showProblem ? problem : null) ?? missing;
  const validity = problem ?? missing ?? '';

  useLayoutEffect(() => {
    inputRef.current?.setCustomValidity(validity);
  }, [validity]);

  return {
    inputRef,
    message,
    setShowProblem,
    inputProps: {
      'aria-invalid': message ? true : undefined,
      'aria-describedby': message ? errorId : undefined,
    },
    errorNode: message ? (
      <span id={errorId} className="ui-field-error date-br__error" role="alert">
        {message}
      </span>
    ) : null,
  };
};

interface BaseProps {
  id?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
  placeholder?: string;
  autoFocus?: boolean;
  'aria-label'?: string;
  /** Aviso quando o campo está vazio mas precisa ser preenchido junto de outro (data + hora) */
  missingMessage?: string;
}

interface DateInputProps extends BaseProps {
  /** ISO aaaa-mm-dd ('' = vazio) */
  value: string;
  onChange: (iso: string) => void;
  /** Limites ISO (aplicados ao calendário nativo e à validação do texto digitado) */
  min?: string;
  max?: string;
}

export const DateInput: React.FC<DateInputProps> = ({
  value,
  onChange,
  min,
  max,
  className,
  style,
  placeholder,
  missingMessage,
  ...rest
}) => {
  const [text, setText] = useState(isoToBr(value));
  // Texto digitado pela pessoa (o que veio do valor do formulário não é conferido)
  const [touched, setTouched] = useState(false);
  const nativeRef = useRef<HTMLInputElement>(null);
  const read = touched ? readDate(text, min, max) : null;
  const field = useFieldError(rest.id, read?.problem ?? null, missingMessage, !text);

  // Valor mudou por fora (reset do formulário, carga da edição)
  useEffect(() => {
    setText(isoToBr(value));
    setTouched(false);
    field.setShowProblem(false);
  }, [value]);

  return (
    <span className={`date-br${field.message ? ' is-invalid' : ''}`} style={style}>
      <input
        {...rest}
        {...field.inputProps}
        ref={field.inputRef}
        type="text"
        inputMode="numeric"
        className={className}
        placeholder={placeholder ?? 'dd/mm/aaaa'}
        maxLength={10}
        title="Data no formato dd/mm/aaaa"
        value={text}
        onChange={(e) => {
          const masked = maskDate(e.target.value);
          setText(masked);
          setTouched(true);
          const next = readDate(masked, min, max);
          if (next.iso !== null) {
            field.setShowProblem(false);
            if (next.iso !== value) onChange(next.iso);
            else setText(isoToBr(next.iso));
          } else if (next.problem !== DATE_INCOMPLETE) {
            // Data completa, mas impossível ou fora do período: avisa na hora
            field.setShowProblem(true);
          }
        }}
        onBlur={() => {
          if (touched && read?.problem) field.setShowProblem(true);
        }}
      />
      <span
        className="date-br__pick"
        title="Abrir calendário"
        aria-hidden={rest.disabled ? true : undefined}
        onClick={(e) => {
          e.preventDefault();
          openNativePicker(nativeRef.current);
        }}
      >
        📅
        <input
          ref={nativeRef}
          type="date"
          tabIndex={-1}
          aria-label="Escolher no calendário"
          value={value}
          min={min}
          max={max}
          disabled={rest.disabled}
          onChange={(e) => {
            const iso = e.target.value;
            setText(isoToBr(iso));
            setTouched(false);
            field.setShowProblem(false);
            onChange(iso);
          }}
        />
      </span>
      {field.errorNode}
    </span>
  );
};

interface TimeInputProps extends BaseProps {
  /** HH:mm ('' = vazio) */
  value: string;
  onChange: (time: string) => void;
}

export const TimeInput: React.FC<TimeInputProps> = ({
  value,
  onChange,
  className,
  style,
  placeholder,
  missingMessage,
  ...rest
}) => {
  const [text, setText] = useState(value ?? '');
  const [touched, setTouched] = useState(false);
  const read = touched ? readTime(text, false) : null;
  const field = useFieldError(rest.id, read?.problem ?? null, missingMessage, !text);

  useEffect(() => {
    setText(value ?? '');
    setTouched(false);
    field.setShowProblem(false);
  }, [value]);

  return (
    <span className={`time-br${field.message ? ' is-invalid' : ''}`} style={style}>
      <span className="time-br__field">
        <input
          {...rest}
          {...field.inputProps}
          ref={field.inputRef}
          type="text"
          inputMode="numeric"
          className={className}
          placeholder={placeholder ?? 'hh:mm'}
          maxLength={5}
          title="Horário no formato 24 h (hh:mm)"
          value={text}
          onChange={(e) => {
            const masked = maskTime(e.target.value);
            setText(masked);
            setTouched(true);
            const next = readTime(masked, false);
            if (next.time !== null) {
              field.setShowProblem(false);
              if (next.time !== value) onChange(next.time);
              else setText(next.time);
            } else if (next.problem === TIME_INVALID) {
              field.setShowProblem(true);
            }
          }}
          onBlur={() => {
            if (!touched) return;
            // Ao sair, completa o que dá para entender: "8" → 08:00, "7:30" → 07:30
            const next = readTime(text, true);
            if (next.time === null) {
              field.setShowProblem(true);
              return;
            }
            field.setShowProblem(false);
            setText(next.time);
            setTouched(false);
            if (next.time !== value) onChange(next.time);
          }}
        />
        <span className="time-br__hint" aria-hidden="true">24h</span>
      </span>
      {field.errorNode}
    </span>
  );
};

interface DateTimeInputProps extends BaseProps {
  /** aaaa-mm-ddTHH:mm ('' = vazio) — o mesmo formato do datetime-local */
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  /** Nome da metade da hora para o leitor de tela (o <label htmlFor> aponta para a data) */
  timeLabel?: string;
}

/** Data + hora lado a lado; só emite valor quando as duas partes estão preenchidas. */
export const DateTimeInput: React.FC<DateTimeInputProps> = ({ value, onChange, min, max, required, id, disabled, style, className, timeLabel }) => {
  const [datePart, setDatePart] = useState(value ? value.slice(0, 10) : '');
  const [timePart, setTimePart] = useState(value ? value.slice(11, 16) : '');
  // Limpar só a hora (ou só a data) esvazia o valor do pai; a outra metade
  // precisa continuar na tela para o usuário completar
  const selfCleared = useRef(false);

  useEffect(() => {
    if (value === '' && selfCleared.current) {
      selfCleared.current = false;
      return;
    }
    setDatePart(value ? value.slice(0, 10) : '');
    setTimePart(value ? value.slice(11, 16) : '');
  }, [value]);

  const emit = (date: string, time: string) => {
    const next = date && time ? `${date}T${time}` : '';
    if (next !== value) {
      selfCleared.current = next === '';
      onChange(next);
    }
  };

  return (
    <span className="datetime-br" style={style}>
      <DateInput
        id={id}
        className={className}
        required={required}
        disabled={disabled}
        value={datePart}
        min={min?.slice(0, 10)}
        max={max?.slice(0, 10)}
        // Só a hora preenchida: o valor ainda não vale — avisa em vez de descartar calado
        missingMessage={timePart ? 'Informe também a data' : undefined}
        onChange={(date) => {
          setDatePart(date);
          emit(date, timePart);
        }}
      />
      <TimeInput
        className={className}
        aria-label={timeLabel ?? 'Hora'}
        required={required}
        disabled={disabled}
        value={timePart}
        missingMessage={datePart ? 'Informe também a hora' : undefined}
        onChange={(time) => {
          setTimePart(time);
          emit(datePart, time);
        }}
      />
    </span>
  );
};

interface MonthInputProps extends BaseProps {
  /** aaaa-mm ('' = vazio) */
  value: string;
  onChange: (month: string) => void;
}

export const MonthInput: React.FC<MonthInputProps> = ({
  value,
  onChange,
  className,
  style,
  placeholder,
  missingMessage,
  ...rest
}) => {
  const toBr = (iso: string) => {
    const m = /^(\d{4})-(\d{2})$/.exec(iso ?? '');
    return m ? `${m[2]}/${m[1]}` : '';
  };
  const [text, setText] = useState(toBr(value));
  const [touched, setTouched] = useState(false);
  const nativeRef = useRef<HTMLInputElement>(null);
  const read = touched ? readMonth(text) : null;
  const field = useFieldError(rest.id, read?.problem ?? null, missingMessage, !text);

  useEffect(() => {
    setText(toBr(value));
    setTouched(false);
    field.setShowProblem(false);
  }, [value]);

  return (
    <span className={`date-br${field.message ? ' is-invalid' : ''}`} style={style}>
      <input
        {...rest}
        {...field.inputProps}
        ref={field.inputRef}
        type="text"
        inputMode="numeric"
        className={className}
        placeholder={placeholder ?? 'mm/aaaa'}
        maxLength={7}
        title="Mês no formato mm/aaaa"
        value={text}
        onChange={(e) => {
          const masked = maskMonth(e.target.value);
          setText(masked);
          setTouched(true);
          const next = readMonth(masked);
          if (next.iso !== null) {
            field.setShowProblem(false);
            if (next.iso !== value) onChange(next.iso);
            else setText(toBr(next.iso));
          } else if (next.problem === MONTH_INVALID) {
            field.setShowProblem(true);
          }
        }}
        onBlur={() => {
          if (touched && read?.problem) field.setShowProblem(true);
        }}
      />
      <span
        className="date-br__pick"
        title="Escolher o mês"
        onClick={(e) => {
          e.preventDefault();
          openNativePicker(nativeRef.current);
        }}
      >
        📅
        <input
          ref={nativeRef}
          type="month"
          tabIndex={-1}
          aria-label="Escolher o mês"
          value={value}
          disabled={rest.disabled}
          onChange={(e) => {
            setText(toBr(e.target.value));
            setTouched(false);
            field.setShowProblem(false);
            onChange(e.target.value);
          }}
        />
      </span>
      {field.errorNode}
    </span>
  );
};

export default DateInput;
