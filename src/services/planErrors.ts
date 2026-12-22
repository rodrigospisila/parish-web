import axios from 'axios';
import api from './api';

/**
 * Erros do plano da comunidade (backend: PlanFeatureGuard / MemberLimitGuard).
 *
 * - PLAN_REQUIRED: recurso do plano completo e a comunidade está no plano grátis;
 * - PLAN_SCOPE: id de comunidade/paróquia fora do escopo do usuário;
 * - PLAN_MEMBER_LIMIT: a comunidade atingiu o limite de membros da faixa.
 *
 * O interceptor troca a mensagem técnica por um aviso amigável (as telas que
 * mostram `getErrorMessage` já exibem o texto novo) e avisa o AdminLayout pelo
 * evento `PLAN_REQUIRED_EVENT`, que mostra a faixa explicativa — inclusive nas
 * telas que engolem o 403 em silêncio.
 */
export const PLAN_REQUIRED_EVENT = 'parish:plan-required';

export type PlanErrorCode = 'PLAN_REQUIRED' | 'PLAN_SCOPE' | 'PLAN_MEMBER_LIMIT';

/** Tela "Meu plano" (planos, faturas e contratação da paróquia). */
export const MY_PLAN_PATH = '/admin/meu-plano';
/** Âncora da seção "Faixas e preços" do Meu plano (o "Ver planos" das vitrines leva direto a ela). */
export const MY_PLAN_PRICES_ANCHOR = 'myplan-faixas';

/** Vitrine dos recursos do plano: índice e página de cada recurso. */
export const PLAN_FEATURES_PATH = '/admin/recursos';
export const planFeaturePath = (feature: string) => `${PLAN_FEATURES_PATH}/${encodeURIComponent(feature)}`;

/** Quem abre o "Meu plano" e, por isso, recebe o atalho no aviso (saas-implantacao-07 / eng-acessos-24). */
const PLAN_MANAGER_ROLES = ['PARISH_ADMIN', 'DIOCESAN_ADMIN', 'SYSTEM_ADMIN'];

/** Mensagens para quem NÃO administra o plano (coordenação, voluntários...). */
export const PLAN_MESSAGES: Record<PlanErrorCode, string> = {
  PLAN_REQUIRED:
    'Este recurso faz parte do plano completo e não está ativo nesta comunidade. O cadastro de membros, os horários de missa e confissão (na Agenda fixa) e a localização continuam liberados. Para ativar, peça ao responsável pela paróquia.',
  PLAN_SCOPE: 'Esta comunidade está fora do seu acesso.',
  PLAN_MEMBER_LIMIT:
    'A comunidade atingiu o limite de membros ativos da faixa do plano (conta também quem entrou pelo app). Para mudar de faixa, fale com a coordenação da sua paróquia.',
};

/** Mensagens para a administração da paróquia: o caminho é o "Meu plano". */
export const PLAN_MESSAGES_FOR_MANAGERS: Record<PlanErrorCode, string> = {
  PLAN_REQUIRED:
    'Este recurso faz parte do plano completo e não está ativo nesta comunidade. O cadastro de membros, os horários de missa e confissão (na Agenda fixa) e a localização continuam liberados. Você pode pedir o teste de 30 dias ou contratar em "Meu plano".',
  PLAN_SCOPE: PLAN_MESSAGES.PLAN_SCOPE,
  PLAN_MEMBER_LIMIT:
    'A comunidade atingiu o limite de membros ativos da faixa do plano (conta também quem entrou pelo app). Você pode mudar de faixa em "Meu plano".',
};

/** Papel de quem está logado (do usuário guardado; ilegível = sem papel). */
function storedRole(): string {
  try {
    const stored = JSON.parse(localStorage.getItem('user') || 'null');
    return typeof stored?.role === 'string' ? stored.role : '';
  } catch {
    return '';
  }
}

/** A pessoa logada administra o plano (vê o "Meu plano")? */
export function managesPlan(role: string = storedRole()): boolean {
  return PLAN_MANAGER_ROLES.includes(role);
}

/** Mensagem do aviso conforme o papel de quem está logado. */
export function planMessageFor(code: PlanErrorCode, role: string = storedRole()): string {
  return (managesPlan(role) ? PLAN_MESSAGES_FOR_MANAGERS : PLAN_MESSAGES)[code];
}

export function planErrorCode(error: unknown): PlanErrorCode | null {
  if (!axios.isAxiosError(error) || error.response?.status !== 403) return null;
  const code = (error.response.data as { code?: unknown } | undefined)?.code;
  return code === 'PLAN_REQUIRED' || code === 'PLAN_SCOPE' || code === 'PLAN_MEMBER_LIMIT' ? code : null;
}

export const isPlanRequiredError = (error: unknown) => planErrorCode(error) === 'PLAN_REQUIRED';

/**
 * O texto é um dos avisos de plano deste arquivo (o interceptor já trocou a mensagem
 * do servidor por ele)? As telas repassam esse texto ao toast pelo `getErrorMessage`.
 */
export function planFriendlyCode(message: string): PlanErrorCode | null {
  for (const messages of [PLAN_MESSAGES, PLAN_MESSAGES_FOR_MANAGERS]) {
    const code = (Object.keys(messages) as PlanErrorCode[]).find((key) => message.includes(messages[key]));
    if (code) return code;
  }
  return null;
}

/**
 * Vitrine de recurso aberta NO LUGAR da tela (PlanGate): ela já explica a recusa,
 * então a faixa do AdminLayout e o toast da tela sobram. Guardado aqui (e não só
 * em estado do React) porque o `catch` da tela roda logo depois do interceptor,
 * antes de qualquer redesenho.
 */
export const PLAN_SHOWCASE_EVENT = 'parish:plan-showcase';
let showcaseFeature: string | null = null;

export const currentPlanShowcase = () => showcaseFeature;

export function setPlanShowcase(feature: string | null): void {
  if (showcaseFeature === feature) return;
  showcaseFeature = feature;
  window.dispatchEvent(new CustomEvent<string | null>(PLAN_SHOWCASE_EVENT, { detail: feature }));
}

export interface PlanRequiredDetail {
  code: PlanErrorCode;
  feature: string | null;
  message: string;
  /** Atalho do aviso: a vitrine do recurso (PLAN_REQUIRED) ou o "Meu plano" (quem administra o plano) */
  action?: { label: string; href: string } | null;
}

let installed = false;
/** Erros já tratados: a mesma falha pode passar pelas duas cadeias (api → refresh → axios). */
const handled = new WeakSet<object>();

function onPlanError(error: any) {
  const code = planErrorCode(error);
  if (!code || handled.has(error)) return;
  handled.add(error);
  const data = error.response.data as { message?: unknown; feature?: unknown; friendly?: boolean };
  const role = storedRole();
  const message = planMessageFor(code, role);
  if (!data.friendly) {
    data.message = message;
    data.friendly = true;
  }
  const feature = typeof data.feature === 'string' && data.feature ? data.feature : null;
  // Recurso fora do plano: o aviso leva à vitrine daquele recurso (o que ele faz,
  // teste e planos); sem a chave do recurso, ao índice. Limite de membros: "Meu plano".
  const action =
    code === 'PLAN_REQUIRED'
      ? { label: 'Conhecer este recurso', href: feature ? planFeaturePath(feature) : PLAN_FEATURES_PATH }
      : code === 'PLAN_MEMBER_LIMIT' && managesPlan(role)
        ? { label: 'Ver meu plano', href: MY_PLAN_PATH }
        : null;
  window.dispatchEvent(
    new CustomEvent<PlanRequiredDetail>(PLAN_REQUIRED_EVENT, {
      detail: { code, feature, message, action },
    }),
  );
}

/**
 * Instala uma vez (idempotente) na instância `api` E no axios global — as
 * telas legadas (Escalas, Pastorais, Membros...) ainda chamam o axios direto
 * (eng-qualidade-01 / ux-web-07). Chamado no main.tsx (e pelo AdminLayout,
 * por garantia).
 */
export function installPlanErrorHandler(): void {
  if (installed) return;
  installed = true;
  for (const instance of [api, axios]) {
    instance.interceptors.response.use(
      (response) => response,
      (error) => {
        onPlanError(error);
        return Promise.reject(error);
      },
    );
  }
}
