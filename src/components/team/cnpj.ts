/**
 * CNPJ da paróquia (cat-gestao-31): máscara e dígitos verificadores.
 * Desde julho de 2026 a Receita emite CNPJ alfanumérico (letras nas 12
 * primeiras posições; IN RFB 2.229/2024); os antigos, só com números, seguem
 * iguais. Mesma regra do backend (br-documents.ts).
 */

/** Os 14 caracteres sem máscara, em maiúsculas: 12 letras/números + 2 dígitos verificadores. */
export const cnpjDigits = (value: string | null | undefined): string => {
  const chars = String(value ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  return (chars.slice(0, 12) + chars.slice(12).replace(/\D/g, '')).slice(0, 14);
};

/** 00.000.000/0000-00 (ou 12.ABC.345/01DE-35) enquanto a pessoa digita. */
export const maskCnpj = (value: string | null | undefined): string => {
  const d = cnpjDigits(value);
  if (d.length <= 2) return d;
  if (d.length <= 5) return `${d.slice(0, 2)}.${d.slice(2)}`;
  if (d.length <= 8) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5)}`;
  if (d.length <= 12) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8)}`;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
};

/** Regra oficial: cada caractere vale o código ASCII − 48 (números valem eles mesmos; A = 17, B = 18...). */
export const isValidCnpj = (value: string | null | undefined): boolean => {
  const d = cnpjDigits(value);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(d) || /^(\d)\1{13}$/.test(d)) return false;
  const check = (length: 12 | 13) => {
    const weights = length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((acc, weight, i) => acc + (d.charCodeAt(i) - 48) * weight, 0);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return check(12) === Number(d[12]) && check(13) === Number(d[13]);
};
