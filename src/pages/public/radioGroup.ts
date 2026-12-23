import type React from 'react';

/**
 * Atributos de um botão com role="radio" dentro de um role="radiogroup", para
 * ele se comportar como rádio de verdade no teclado: só a opção marcada (ou a
 * primeira, se nenhuma estiver) entra no Tab, e as setas trocam a opção e o
 * foco dentro do grupo. Os botões precisam estar no DOM na ordem de `options`.
 */
export function radioOptionProps<T>(options: readonly T[], value: T | null, option: T, onChange: (next: T) => void) {
  const checked = option === value;
  const noneChecked = value === null || !options.includes(value);
  return {
    role: 'radio' as const,
    'aria-checked': checked,
    tabIndex: checked || (noneChecked && option === options[0]) ? 0 : -1,
    onClick: () => onChange(option),
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      const step =
        event.key === 'ArrowRight' || event.key === 'ArrowDown'
          ? 1
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
            ? -1
            : 0;
      if (!step || options.length < 2) return;
      event.preventDefault();
      const index = (options.indexOf(option) + step + options.length) % options.length;
      onChange(options[index]);
      const radios = event.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLElement>('[role="radio"]');
      radios?.[index]?.focus();
    },
  };
}
