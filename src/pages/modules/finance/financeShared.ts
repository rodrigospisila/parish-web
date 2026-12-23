import type { CSSProperties } from 'react';
import axios from 'axios';
import Swal from 'sweetalert2';
import api, { getErrorMessage } from '../../../services/api';
import { notify } from '../../../services/notification.service';
import { saveBlob } from '../../../components/ui';

/** Helpers compartilhados pelas abas do Financeiro (FinancePage e CampaignsTab). */

export const formatBRL = (value: number) =>
  value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Dia civil de hoje em Brasília (AAAA-MM-DD): depois das 21h o relógio UTC já está no dia seguinte */
export const todayBR = (): string => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

/** Mês corrente em Brasília (AAAA-MM) */
export const currentMonthBR = (): string => todayBR().slice(0, 7);

/** 'AAAA-MM' → 'Agosto de 2026' */
export const monthLabel = (month: string | null | undefined): string => {
  if (!month) return '—';
  const [year, index] = month.split('-').map(Number);
  if (!year || !index) return month;
  const text = new Date(Date.UTC(year, index - 1, 15)).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export const THROTTLE_MESSAGE = 'Muitas tentativas — aguarde um minuto e tente de novo';
export const THROTTLE_PATTERN = /ThrottlerException|Too Many Requests/i;

export const httpStatus = (error: unknown): number | undefined =>
  typeof error === 'object' && error !== null ? (error as { response?: { status?: number } }).response?.status : undefined;

/**
 * Mensagem de erro amigável: sem resposta do servidor (internet caiu, tempo esgotado) diz o que
 * fazer; 429/throttler vira um aviso claro em vez do texto técnico do Nest
 */
export const friendlyError = (error: unknown, fallback: string): string => {
  if (axios.isAxiosError(error) && !error.response) {
    return error.code === 'ECONNABORTED'
      ? 'A conexão demorou demais. Confira a internet e tente de novo.'
      : 'Sem conexão com o servidor. Confira a internet e tente de novo.';
  }
  const message = getErrorMessage(error, fallback);
  if (httpStatus(error) === 429 || THROTTLE_PATTERN.test(message)) return THROTTLE_MESSAGE;
  return message;
};

export const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Coluna de ações presa à direita: no celular a tabela rola e o botão continua à vista */
export const STICKY_ACTIONS_CELL: CSSProperties = { position: 'sticky', right: 0, background: '#fff', whiteSpace: 'nowrap' };
export const STICKY_ACTIONS_HEAD: CSSProperties = { ...STICKY_ACTIONS_CELL, background: '#f8f9fa' };

/**
 * Pede um motivo em texto livre, já com uma sugestão preenchida (pode ficar vazio), no mesmo
 * visual das confirmações do painel. Devolve null quando a pessoa desiste.
 */
export const askReason = async (options: { title: string; text?: string; label: string; initial: string; confirmLabel: string }): Promise<string | null> => {
  const result = await Swal.fire({
    title: options.title,
    text: options.text,
    icon: 'question',
    input: 'textarea',
    inputLabel: options.label,
    inputValue: options.initial,
    inputAttributes: { maxlength: '300', 'aria-label': options.label },
    showCancelButton: true,
    confirmButtonText: options.confirmLabel,
    cancelButtonText: 'Cancelar',
    reverseButtons: true,
    buttonsStyling: false,
    customClass: {
      container: 'ui-confirm',
      confirmButton: 'ui-btn ui-btn--primary',
      cancelButton: 'ui-btn ui-btn--secondary',
    },
  });
  return result.isConfirmed ? String(result.value ?? '') : null;
};

/** Baixa um arquivo (PDF/CSV) da API; erros que vêm como Blob JSON são traduzidos para o toast */
export const downloadBlob = async (path: string, filename: string, params?: Record<string, string>) => {
  try {
    // PDF/CSV de um ano inteiro pode passar do prazo padrão de 30 s
    const res = await api.get(path, { responseType: 'blob', params, timeout: 120_000 });
    saveBlob(res.data, filename);
  } catch (error: unknown) {
    let message = friendlyError(error, 'Não foi possível gerar o arquivo. Tente de novo.');
    try {
      const data = (error as { response?: { data?: unknown } } | null)?.response?.data;
      if (data instanceof Blob) {
        const parsed = JSON.parse(await data.text());
        if (parsed?.message) message = Array.isArray(parsed.message) ? parsed.message.join(', ') : parsed.message;
      }
    } catch {
      // genérico
    }
    if (httpStatus(error) === 429 || THROTTLE_PATTERN.test(message)) message = THROTTLE_MESSAGE;
    notify.error(message);
  }
};

// Situação no provedor (Asaas/Mercado Pago), traduzida para a tesouraria — usada no Dízimo online e em Visitantes
export const PROVIDER_STATUS_LABEL: Record<string, string> = {
  pending: 'aguardando pagamento',
  confirmed: 'pago no provedor',
  received: 'pago no provedor',
  paid: 'pago no provedor',
  overdue: 'vencido no provedor (ainda pagável)',
  refunded: 'estornado',
  partially_refunded: 'estornado em parte',
  cancelled: 'cancelado no provedor',
  // Cobrança do provedor anterior (a paróquia trocou de provedor, ambiente ou chave): não dá mais para consultar
  provider_changed: 'provedor anterior — confira no extrato',
  mismatch: 'divergência de valor — conciliar',
  in_review: 'cartão em análise',
  disputed: 'estorno ou contestação no cartão em disputa',
};
export const providerStatusLabel = (status: string | null | undefined): string | null =>
  status ? PROVIDER_STATUS_LABEL[status.toLowerCase()] ?? status : null;

/**
 * Meio da contribuição em português. O campo é texto: há códigos (balcão, app,
 * provedor) e valores antigos já gravados em português ("Dinheiro", "PIX").
 */
const CONTRIBUTION_METHOD_LABEL: Record<string, string> = {
  CASH: 'Dinheiro',
  ENVELOPE: 'Envelope',
  POS: 'Maquininha',
  PIX: 'Pix',
  TRANSFER: 'Transferência',
  CHECK: 'Cheque',
  CARD: 'Cartão',
  BOLETO: 'Boleto',
  GATEWAY: 'Provedor',
  MANUAL: 'Lançamento manual',
  GUEST: 'Visitante (página pública)',
  ONLINE: 'Online',
};

export const contributionMethodLabel = (method: string | null | undefined): string =>
  method ? CONTRIBUTION_METHOD_LABEL[method.trim().toUpperCase()] ?? method : '—';
