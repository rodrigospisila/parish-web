import React, { useState, useEffect, useCallback, useRef } from 'react';
import TitleIcon from '../../components/TitleIcon';
import { DateInput, MonthInput } from '../../components/DateInput';
import MemberPickerSelect from '../../components/team/MemberPickerSelect';
import {
  useDialog,
  ModalCloseButton,
  useSubmitLock,
  SubmitButton,
  confirmAction,
  useLatestRequest,
  CommunitySearchSelect,
  LoadingState,
  ErrorState,
} from '../../components/ui';
import api, { getErrorMessage } from '../../services/api';
import { notify } from '../../services/notification.service';
import { useAuth } from '../../contexts/AuthContext';
import CampaignsTab from './finance/CampaignsTab';
import PresentialTab from './finance/PresentialTab';
import StatementsTab from './finance/StatementsTab';
import RetentionTab from './finance/RetentionTab';
import GuestsTab from './finance/GuestsTab';
import {
  formatBRL,
  httpStatus,
  friendlyError,
  plural,
  downloadBlob,
  providerStatusLabel,
  contributionMethodLabel,
  askReason,
  todayBR,
  currentMonthBR,
  monthLabel,
  STICKY_ACTIONS_CELL,
  STICKY_ACTIONS_HEAD,
} from './finance/financeShared';
import ParishPicker, { type ParishPickerOption } from './finance/ParishPicker';
import { formatCivilDate } from '../../utils/dateFormat';
import { useDebouncedValue } from '../../utils/useDebouncedValue';
import './ModulePages.css';

interface Transaction {
  id: string;
  type: 'INCOME' | 'EXPENSE';
  category: string;
  amount: number;
  description?: string | null;
  date: string;
  /** Centro de custo (agrupa receitas e despesas no balancete mensal) */
  costCenter?: string | null;
  /** Origem com fluxo próprio (app, campanha, visitante): estorna-se lá, não aqui */
  titheIntentId?: string | null;
  campaignId?: string | null;
  guestGiftId?: string | null;
  /** Preenchido no lançamento inverso: aponta o lançamento estornado */
  reversalOfId?: string | null;
  /** De onde veio o lançamento (ausente em servidor antigo) */
  origin?: TransactionOrigin;
  /** A API aceita o estorno (manual e ainda não estornado); ausente em servidor antigo */
  reversible?: boolean;
}

type TransactionOrigin =
  | 'MANUAL'
  | 'REVERSAL'
  | 'TITHE_APP'
  | 'GUEST_GIFT'
  | 'CAMPAIGN'
  | 'TITHE_CONTRIBUTION'
  | 'CATECHESIS_FEE';

/** Onde se desfaz o lançamento que não é estornado no Financeiro */
const UNDO_ELSEWHERE: Partial<Record<TransactionOrigin, string>> = {
  TITHE_CONTRIBUTION: 'Estorne pela lista de contribuições',
  CATECHESIS_FEE: 'Desfaça o pagamento na catequese',
  CAMPAIGN: 'Estorne pela campanha',
  TITHE_APP: 'Dízimo online: não se estorna aqui',
  GUEST_GIFT: 'Oferta de visitante: não se estorna aqui',
};

/** Explicação (ao passar o mouse) de onde e se o lançamento se desfaz: Pix/cartão do app e oferta confirmados não têm desfazer */
const UNDO_ELSEWHERE_HINT: Partial<Record<TransactionOrigin, string>> = {
  TITHE_APP:
    'Registro presencial: desfaça na aba Dízimo online (situação “Confirmados”) ou, em até 24 h, em Registro presencial. Pix ou cartão pelo app já confirmado não se desfaz pelo painel; no cartão, “Verificar estorno” no Dízimo online traz a devolução feita no provedor. Para outro ajuste, fale com o suporte.',
  GUEST_GIFT: 'Oferta de visitante já confirmada não se desfaz pelo painel. Para corrigir, fale com o suporte.',
};

/** GET /finance/transactions devolve no máximo os 2.000 mais recentes do recorte */
const MAX_TRANSACTIONS_LISTED = 2000;
/** GET /tithe/intents devolve no máximo 300 pagamentos */
const MAX_INTENTS_LISTED = 300;

/** Categoria da taxa do provedor: despesa ligada ao Pix, mas despesa de verdade (não é estorno) */
const PROVIDER_FEE_CATEGORY = 'Taxas de pagamento';

/**
 * Estorno (mesma regra do balancete e do resumo): lançamento inverso de outro, ou saída ligada
 * a um Pix do dízimo fora da taxa do provedor (estorno do provedor / registro presencial desfeito)
 */
const isReversalTx = (tx: Transaction) =>
  !!tx.reversalOfId || (tx.type === 'EXPENSE' && !!tx.titheIntentId && tx.category !== PROVIDER_FEE_CATEGORY);

interface Summary {
  /** Receitas já líquidas dos estornos */
  income: number;
  /** Despesas sem os estornos de receita (e líquidas dos estornos de despesa) */
  expense: number;
  balance: number;
  count: number;
  /** Estornos de receita do período (ausente em servidor antigo) */
  reversals?: { total: number; count: number };
  /** Estornos de despesa do período (ausente em servidor antigo) */
  expenseReversals?: { total: number; count: number };
}

interface Tither {
  id: string;
  /** Alguns retornos trazem só o id do fiel, sem o objeto `member` */
  memberId?: string;
  registrationNumber?: string | null;
  status: string;
  member: { id: string; fullName: string };
  _count?: { contributions: number };
}

interface Contribution {
  contributionId: string;
  member: { id: string; name: string };
  amount: number;
  method: string;
  date: string;
  /** Veio do Pix do app ou do Registro presencial: desfaz-se no Dízimo online (ausente em servidor antigo) */
  fromIntent?: boolean;
}

interface Community {
  id: string;
  name: string;
  parishId?: string;
}

const METHODS = ['Dinheiro', 'PIX', 'Cartão', 'Transferência', 'Envelope'];

type PeriodPreset = 'month' | 'lastMonth' | 'year' | 'all';
const PERIOD_PRESETS: Array<{ key: PeriodPreset; label: string }> = [
  { key: 'month', label: 'Este mês' },
  { key: 'lastMonth', label: 'Mês passado' },
  { key: 'year', label: 'Este ano' },
  { key: 'all', label: 'Tudo' },
];

/** Período de um atalho do filtro (datas AAAA-MM-DD no dia civil de Brasília; '' = sem limite) */
const periodRange = (preset: PeriodPreset): { from: string; to: string } => {
  const today = todayBR();
  const [year, month] = today.split('-').map(Number);
  if (preset === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  if (preset === 'year') return { from: `${year}-01-01`, to: today };
  if (preset === 'lastMonth') {
    const first = new Date(Date.UTC(year, month - 2, 1));
    const last = new Date(Date.UTC(year, month - 1, 0));
    return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
  }
  return { from: '', to: '' };
};

/** Texto do período mostrado acima dos totais */
const periodLabel = (from: string, to: string): string => {
  if (from && to) return `de ${formatCivilDate(from)} a ${formatCivilDate(to)}`;
  if (from) return `desde ${formatCivilDate(from)}`;
  if (to) return `até ${formatCivilDate(to)}`;
  return 'de todo o período';
};

interface ProviderSetupResult {
  pixKeyReady: boolean;
  pixKey?: string | null;
  webhookRegistered: boolean;
  webhookId?: string | null;
  notes: string[];
}

interface OnlineIntent {
  id: string;
  /** id null = oferta anônima (sem fiel vinculado) */
  member: { id: string | null; fullName: string; community: string | null };
  amount: number;
  referenceMonth: string;
  kind: 'TITHE' | 'OFFERING';
  status: 'CREATED' | 'DECLARED' | 'CONFIRMED' | 'CANCELLED';
  txid: string;
  note?: string | null;
  amountPaid?: number | null;
  anonymous?: boolean;
  contestNote?: string | null;
  contestedAt?: string | null;
  canReopen?: boolean;
  declaredAt?: string | null;
  confirmedAt?: string | null;
  createdAt: string;
  /** PIX_STATIC = fiel paga na chave da paróquia e a tesouraria confere; GATEWAY = cobrança no provedor (webhook/consulta confirmam); MANUAL = Registro presencial */
  method: 'PIX_STATIC' | 'GATEWAY' | 'MANUAL';
  providerStatus: string | null;
  providerRef: string | null;
  chargedAmount: number | null;
  feeAmount: number;
  /** Já devolvido ao pagador no provedor (estorno parcial ou total) */
  refundedAmount?: number;
  /** Backend diz se a tesouraria pode confirmar à mão (inclui cobrança morta no provedor já liberada) */
  manualConfirm?: boolean;
  /** Cobrança do provedor morta lá (expirada/apagada): o provedor informa que NÃO recebeu */
  providerNotReceived?: boolean;
  /** Quando a tesouraria liberou a conferência manual (reabriu / "conferir à mão") */
  reopenedAt?: string | null;
  /**
   * Meio escolhido pelo fiel (PIX, CARD, BOLETO; cartão e boleto só com o Asaas) ou, no Registro
   * presencial, o código do balcão (CASH, ENVELOPE, POS, TRANSFER, CHECK)
   */
  paymentMethod: string;
  /** Página de pagamento do Asaas (cartão/boleto); null no Pix e nas ofertas anônimas */
  paymentUrl: string | null;
}

interface ReportRow {
  communityId: string;
  community: string;
  kind: string;
  method: string;
  count: number;
  total: number;
}

interface TitheConfig {
  id: string;
  name: string;
  titheEnabled: boolean;
  pixKey?: string | null;
  pixKeyType?: string | null;
  pixMerchantName?: string | null;
  pixMerchantCity?: string | null;
  titheMessage?: string | null;
  brCodePreview?: string | null;
  lastChange?: { at: string; byName: string | null } | null;
  cancelledOpenIntents?: number;
  // Provedor (D3)
  paymentProvider?: string | null;
  providerEnv?: string | null;
  providerConfigured?: boolean;
  providerWebhookToken?: string | null;
  providerWebhookSecretSet?: boolean;
  /** true = Mercado Pago: a assinatura secreta vem do painel deles, não geramos token */
  providerWebhookSecretByAdmin?: boolean;
  webhookUrl?: string | null;
  paymentsCryptoReady?: boolean;
  /** Motivo exato quando a criptografia das chaves não está pronta (null = ok) */
  paymentsCryptoProblem?: string | null;
  /** Resultado do cadastro automático na conta Asaas (vem no PATCH e na rotação do token) */
  providerSetup?: ProviderSetupResult | null;
  feePolicy?: string;
  feeFixed?: number;
  feePercent?: number;
  /** WhatsApp do dízimo (D4.5): opção da paróquia; só envia se o servidor tiver o Twilio (TWILIO_WHATSAPP_FROM) */
  whatsappEnabled?: boolean;
  whatsappConfigured?: boolean;
}

const INTENT_STATUS: Record<string, { label: string; color: string }> = {
  CREATED: { label: 'Cobrança gerada', color: 'gray' },
  DECLARED: { label: 'Aguardando conferência', color: 'yellow' },
  CONFIRMED: { label: 'Confirmado', color: 'green' },
  CANCELLED: { label: 'Cancelado', color: 'red' },
};

// Situação no provedor (Asaas/Mercado Pago): rótulos em financeShared (providerStatusLabel), compartilhados com a aba Visitantes

// Meio de pagamento no relatório mensal — aceita tanto o rótulo já em pt-BR quanto o código do provedor
const REPORT_METHOD_LABEL: Record<string, string> = {
  CARD: 'Cartão',
  BOLETO: 'Boleto',
};
const reportMethodLabel = (method: string): string => REPORT_METHOD_LABEL[method.toUpperCase()] ?? method;

// Nome do meio para textos curtos ("Pix não localizado", "Cartão · R$ 50,00")
const PAYMENT_METHOD_NAME: Record<string, string> = { PIX: 'Pix', CARD: 'Cartão', BOLETO: 'Boleto' };
const methodName = (intent: OnlineIntent): string => PAYMENT_METHOD_NAME[intent.paymentMethod] ?? 'Pagamento';

const isOpenIntent = (intent: OnlineIntent) => intent.status === 'DECLARED' || intent.status === 'CREATED';
// Provedor apontou pagamento com valor/ref diferente do declarado: só conciliação individual
const isMismatch = (intent: OnlineIntent) => intent.method === 'GATEWAY' && intent.providerStatus === 'mismatch';
// Cobrança do provedor em aberto é confirmada pelo webhook/consulta — a tesouraria só
// mexe manualmente no Pix estático, quando o provedor apontou divergência de valor,
// quando a cobrança morreu no provedor (reaberta depois de expirar) ou quando nem
// chegou a existir lá (sem providerRef). O backend manda `manualConfirm`.
const needsManualCheck = (intent: OnlineIntent) =>
  intent.manualConfirm ??
  (isOpenIntent(intent) &&
    (intent.method !== 'GATEWAY' ||
      isMismatch(intent) ||
      !intent.providerRef ||
      (intent.providerStatus === 'cancelled' && (!!intent.reopenedAt || !!intent.contestedAt))));
// Cobrança do provedor (com referência lá): a confirmação à mão é sempre individual, com o valor digitado
const isProviderCharge = (intent: OnlineIntent) => intent.method === 'GATEWAY' && !!intent.providerRef;
// O provedor informa que não recebeu (cobrança expirada/apagada lá)
const providerNotReceived = (intent: OnlineIntent) =>
  intent.providerNotReceived ?? (isProviderCharge(intent) && intent.providerStatus === 'cancelled');
// Lote só para Pix estático (conferência simples); provedor e divergência exigem olhar item a item
const canBatchConfirm = (intent: OnlineIntent) => needsManualCheck(intent) && !isMismatch(intent) && !isProviderCharge(intent);
// Consulta ao provedor: em aberto (webhook pode ter atrasado) ou já confirmada (detectar estorno ou contestação no cartão)
const canSyncProvider = (intent: OnlineIntent) =>
  intent.method === 'GATEWAY' && !!intent.providerRef && (intent.status === 'CONFIRMED' || (isOpenIntent(intent) && !isMismatch(intent)));

/** Ambiente indicado pelo prefixo da chave do Asaas ($aact_prod_ / $aact_hmlg_); null = sem prefixo conhecido */
const asaasKeyEnv = (key: string): 'production' | 'sandbox' | null => {
  const trimmed = key.trim();
  if (trimmed.startsWith('$aact_prod_')) return 'production';
  if (trimmed.startsWith('$aact_hmlg_')) return 'sandbox';
  return null;
};


const EMPTY_TX_FORM = { type: 'INCOME', category: '', amount: '', description: '', date: '', communityId: '', costCenter: '' };
const EMPTY_CONFIG_FORM = {
  titheEnabled: false,
  pixKeyType: 'CNPJ',
  pixKey: '',
  pixMerchantName: '',
  pixMerchantCity: '',
  titheMessage: '',
};
// Paróquia que cadastra o provedor quer receber de verdade: o ambiente começa em produção
const EMPTY_PROVIDER_FORM = {
  paymentProvider: '',
  providerEnv: 'production',
  providerApiKey: '',
  providerWebhookSecret: '',
  feePolicy: 'ABSORB',
  feeFixed: '1.99',
  feePercent: '0',
};

const FinancePage: React.FC = () => {
  const { user } = useAuth();
  const canConfigureTithe = ['PARISH_ADMIN', 'DIOCESAN_ADMIN', 'SYSTEM_ADMIN'].includes(user?.role ?? '');
  // Admin diocesano/sistema não tem paróquia própria: lançamento sem comunidade vai com a paróquia escolhida (o backend recusa sem paróquia)
  const needsParishForTx = canConfigureTithe && !user?.parishId;
  // Coordenação de comunidade lança só na própria comunidade (a opção "Paróquia" não aparece para ela)
  const emptyTxForm = () => ({ ...EMPTY_TX_FORM, communityId: canConfigureTithe ? '' : user?.communityId ?? '' });
  const [tab, setTab] = useState<'transactions' | 'tithe' | 'presential' | 'online' | 'guests' | 'retention' | 'campaigns' | 'statements'>('transactions');

  // Dízimo online (Pix da paróquia)
  const [onlineIntents, setOnlineIntents] = useState<OnlineIntent[]>([]);
  const [onlineStatus, setOnlineStatus] = useState('DECLARED');
  // Filtros do Dízimo online (a API devolve no máximo 300): mês de referência, comunidade e nome/identificador
  const [onlineMonth, setOnlineMonth] = useState('');
  const [onlineCommunity, setOnlineCommunity] = useState('');
  const [onlineSearch, setOnlineSearch] = useState('');
  const onlineQuery = useDebouncedValue(onlineSearch.trim(), 400);
  const [onlineLoading, setOnlineLoading] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [busyIntent, setBusyIntent] = useState<string | null>(null);
  const [titheConfig, setTitheConfig] = useState<TitheConfig | null>(null);
  const [configForm, setConfigForm] = useState(EMPTY_CONFIG_FORM);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  // Conferência (um ou vários) num modal — nada de window.prompt
  const [confirmTargets, setConfirmTargets] = useState<OnlineIntent[] | null>(null);
  const [confirmForm, setConfirmForm] = useState({ date: '', receiptNumber: '', amountPaid: '', referenceMonth: '' });
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  // Relatório do mês, QR institucional e extrato anual
  const [reportMonth, setReportMonth] = useState(currentMonthBR());
  const [reportCommunity, setReportCommunity] = useState('');
  const [report, setReport] = useState<{ referenceMonth: string; rows: ReportRow[]; totals: { count: number; total: number } } | null>(null);
  const [institutionalQr, setInstitutionalQr] = useState<{ qrDataUrl: string; brCode: string } | null>(null);
  const [statementMember, setStatementMember] = useState('');
  const [statementYear, setStatementYear] = useState(String(new Date().getFullYear()));
  // Troca de chave Pix: senha atual num modal (nunca em texto claro)
  const [pwdModal, setPwdModal] = useState(false);
  const [pwd, setPwd] = useState('');
  const [providerForm, setProviderForm] = useState(EMPTY_PROVIDER_FORM);
  const [providerPwdModal, setProviderPwdModal] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);
  // Resultado do setup automático na conta do provedor (chave Pix + webhook)
  const [providerSetup, setProviderSetup] = useState<ProviderSetupResult | null>(null);
  const [checkingSetup, setCheckingSetup] = useState(false);
  // WhatsApp do dízimo (D4.5): liga/desliga direto no PATCH, sem senha
  const [savingWhatsapp, setSavingWhatsapp] = useState(false);

  // DIOCESAN/SYSTEM_ADMIN não têm paróquia própria: escolhem qual configurar (busca no servidor)
  const [configParish, setConfigParish] = useState<ParishPickerOption | null>(null);
  const [configParishId, setConfigParishId] = useState<string>(user?.parishId ?? '');
  const chooseConfigParish = (parish: ParishPickerOption | null) => {
    setConfigParish(parish);
    setConfigParishId(parish?.id ?? '');
  };
  // Contador de requisição: a resposta atrasada da paróquia/filtro anterior não sobrescreve a atual
  const onlineRequestRef = useRef(0);
  useEffect(() => {
    // Trocar de paróquia zera o que era da anterior (inclusive formulários e seleção)
    setInstitutionalQr(null);
    setTitheConfig(null);
    setConfigError(null);
    setConfigForm(EMPTY_CONFIG_FORM);
    setProviderForm(EMPTY_PROVIDER_FORM);
    setProviderSetup(null);
    setSelectedIds({});
  }, [configParishId]);
  const [loading, setLoading] = useState(true);

  const [summary, setSummary] = useState<Summary | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [financeError, setFinanceError] = useState<string | null>(null);
  // Comunidades da paróquia em foco (abas e lançamento); os filtros buscam no servidor
  const [communities, setCommunities] = useState<Community[]>([]);
  const [communitiesError, setCommunitiesError] = useState<string | null>(null);
  // Abre no mês corrente: sem período a tela somava (e listava) o histórico inteiro
  const [filters, setFilters] = useState(() => ({ communityId: '', ...periodRange('month') }));
  const [reversingId, setReversingId] = useState<string | null>(null);

  const [tithers, setTithers] = useState<Tither[]>([]);
  const [referenceMonth, setReferenceMonth] = useState(currentMonthBR());
  const [contributions, setContributions] = useState<Contribution[]>([]);
  const [titheError, setTitheError] = useState<string | null>(null);

  // Troca rápida de filtro/mês: a resposta atrasada não sobrescreve a do período escolhido
  const latestFinance = useLatestRequest();
  const latestTithe = useLatestRequest();
  const latestIntents = useLatestRequest();

  const [showTxModal, setShowTxModal] = useState(false);
  const [txForm, setTxForm] = useState(emptyTxForm);
  // Centros de custo já usados na paróquia (sugestões do <datalist>; o campo continua livre)
  const [costCenters, setCostCenters] = useState<string[]>([]);

  const [showTitherModal, setShowTitherModal] = useState(false);
  const [titherForm, setTitherForm] = useState({ memberId: '', registrationNumber: '' });

  const [showContributionModal, setShowContributionModal] = useState(false);
  const emptyContributionForm = () => ({
    titherId: '',
    amount: '',
    date: '',
    referenceMonth: currentMonthBR(),
    method: 'PIX',
    receiptNumber: '',
  });
  const [contributionForm, setContributionForm] = useState(emptyContributionForm);

  // Trava de envio: clique duplo não grava o lançamento/contribuição em dobro
  const txSubmit = useSubmitLock();
  const titherSubmit = useSubmitLock();
  const contributionSubmit = useSubmitLock();

  // Fechar pelo fundo não apaga mais o que foi digitado: o formulário só zera no Cancelar/× ou ao salvar
  const closeTxModal = () => {
    setShowTxModal(false);
    setTxForm(emptyTxForm());
  };
  const closeTitherModal = () => {
    setShowTitherModal(false);
    setTitherForm({ memberId: '', registrationNumber: '' });
  };
  const closeContributionModal = () => {
    setShowContributionModal(false);
    setContributionForm(emptyContributionForm());
  };
  const txDirty = JSON.stringify(txForm) !== JSON.stringify(emptyTxForm());
  const titherDirty = !!titherForm.memberId || !!titherForm.registrationNumber;
  const contributionDirty = JSON.stringify(contributionForm) !== JSON.stringify(emptyContributionForm());
  const txDialog = useDialog({ open: showTxModal, onClose: closeTxModal, isDirty: txDirty });
  const titherDialog = useDialog({ open: showTitherModal, onClose: closeTitherModal, isDirty: titherDirty });
  const contributionDialog = useDialog({ open: showContributionModal, onClose: closeContributionModal, isDirty: contributionDirty });

  const fetchFinance = useCallback(async () => {
    const isLatest = latestFinance();
    setFinanceError(null);
    try {
      // 'AAAA-MM-DD': o backend interpreta no dia civil (o `to` cobre o dia inteiro)
      const params = {
        communityId: filters.communityId || undefined,
        from: filters.from || undefined,
        to: filters.to || undefined,
      };
      const [summaryRes, txRes] = await Promise.all([
        api.get('/finance/summary', { params }),
        api.get('/finance/transactions', { params }),
      ]);
      if (!isLatest()) return;
      setSummary(summaryRes.data);
      setTransactions(txRes.data);
    } catch (error) {
      if (!isLatest()) return;
      setFinanceError(friendlyError(error, 'Não foi possível carregar as receitas e despesas'));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [filters, latestFinance]);

  const fetchTithe = useCallback(async () => {
    const isLatest = latestTithe();
    setTitheError(null);
    try {
      const [tithersRes, contributionsRes] = await Promise.all([
        api.get('/finance/tithers'),
        api.get('/finance/tithe/contributions', { params: { referenceMonth } }),
      ]);
      if (!isLatest()) return;
      setTithers(tithersRes.data);
      setContributions(contributionsRes.data);
    } catch (error) {
      if (!isLatest()) return;
      setTitheError(friendlyError(error, 'Não foi possível carregar o dízimo'));
    }
  }, [referenceMonth, latestTithe]);

  useEffect(() => {
    fetchFinance();
  }, [fetchFinance]);

  useEffect(() => {
    if (tab === 'tithe') fetchTithe();
  }, [tab, fetchTithe]);

  /** Lista de pagamentos do Dízimo online com os filtros da tela (no máximo 300 por consulta) */
  const fetchIntents = useCallback(async () => {
    const isLatest = latestIntents();
    setOnlineLoading(true);
    setOnlineError(null);
    try {
      const res = await api.get('/tithe/intents', {
        params: {
          status: onlineStatus,
          referenceMonth: onlineMonth || undefined,
          communityId: onlineCommunity || undefined,
          q: onlineQuery.length >= 2 ? onlineQuery : undefined,
        },
      });
      if (!isLatest()) return;
      setOnlineIntents(res.data ?? []);
    } catch (error) {
      if (!isLatest()) return;
      setOnlineError(friendlyError(error, 'Não foi possível carregar os pagamentos do dízimo online'));
    } finally {
      if (isLatest()) setOnlineLoading(false);
    }
  }, [onlineStatus, onlineMonth, onlineCommunity, onlineQuery, latestIntents]);

  /** Configuração do Pix e do provedor da paróquia (recarregá-la zera o formulário em edição) */
  const fetchConfig = useCallback(async () => {
    if (!canConfigureTithe || !(configParishId || user?.parishId)) return;
    const requestId = ++onlineRequestRef.current;
    const isCurrent = () => requestId === onlineRequestRef.current;
    try {
      const res = await api.get('/tithe/config', { params: configParishId ? { parishId: configParishId } : undefined });
      // Resposta atrasada de outra paróquia: descarta em vez de sobrescrever a atual
      if (!isCurrent()) return;
      const cfg: TitheConfig | null = res.data ?? null;
      if (!cfg) return;
      setConfigError(null);
      setTitheConfig(cfg);
      setConfigForm({
        titheEnabled: !!cfg.titheEnabled,
        pixKeyType: cfg.pixKeyType ?? 'CNPJ',
        pixKey: cfg.pixKey ?? '',
        pixMerchantName: cfg.pixMerchantName ?? '',
        pixMerchantCity: cfg.pixMerchantCity ?? '',
        titheMessage: cfg.titheMessage ?? '',
      });
      setProviderForm({
        paymentProvider: cfg.paymentProvider ?? '',
        providerEnv: cfg.providerEnv ?? 'production',
        providerApiKey: '',
        providerWebhookSecret: '',
        feePolicy: cfg.feePolicy ?? 'ABSORB',
        feeFixed: String(cfg.feeFixed ?? 1.99),
        feePercent: String(cfg.feePercent ?? 0),
      });
    } catch (error) {
      if (!isCurrent()) return;
      setConfigError(friendlyError(error, 'Não foi possível carregar a configuração do Pix'));
      setTitheConfig(null);
    }
  }, [canConfigureTithe, configParishId, user?.parishId]);

  const fetchOnline = useCallback(async () => {
    await Promise.all([fetchIntents(), fetchConfig()]);
  }, [fetchIntents, fetchConfig]);

  useEffect(() => {
    if (tab === 'online') void fetchIntents();
  }, [tab, fetchIntents]);

  useEffect(() => {
    if (tab === 'online') {
      void fetchConfig();
      void fetchTithe();
    }
  }, [tab, fetchConfig, fetchTithe]);

  const loadReport = async () => {
    try {
      const res = await api.get('/tithe/report', {
        params: { referenceMonth: reportMonth, communityId: reportCommunity || undefined },
      });
      setReport(res.data);
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível carregar o relatório. Tente de novo.'));
    }
  };

  const openConfirm = (targets: OnlineIntent[]) => {
    if (!targets.length) return;
    const first = targets[0];
    setConfirmForm({
      date: new Date(first.declaredAt ?? first.createdAt).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }),
      receiptNumber: '',
      // Pix do provedor: o valor que caiu é digitado, nunca o gerado
      amountPaid: targets.length === 1 && !isProviderCharge(first) ? String(first.amount) : '',
      referenceMonth: targets.length === 1 ? first.referenceMonth : '',
    });
    setConfirmTargets(targets);
  };

  const submitConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmTargets) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(confirmForm.date)) {
      notify.error('Informe a data em que o pagamento caiu no extrato');
      return;
    }
    if (confirmTargets.some(isProviderCharge) && (confirmTargets.length !== 1 || !(Number(confirmForm.amountPaid) > 0))) {
      notify.error('Pix do provedor: confirme um a um, informando o valor exato que caiu no extrato');
      return;
    }
    setBusyIntent('batch');
    // Item a item, sem abortar na primeira falha: um Pix que já foi confirmado por
    // outra pessoa (ou pelo webhook) não trava o resto do lote
    let done = 0;
    let alreadyClosed = 0;
    let feeWarning: string | null = null;
    const failures: string[] = [];
    for (const intent of confirmTargets) {
      try {
        const response = await api.post(`/tithe/intents/${intent.id}/confirm`, {
          date: confirmForm.date,
          receiptNumber: confirmForm.receiptNumber.trim() || undefined,
          amountPaid: confirmTargets.length === 1 && confirmForm.amountPaid ? Number(confirmForm.amountPaid) : undefined,
          referenceMonth: confirmForm.referenceMonth || undefined,
        });
        // Conciliação de cobrança paga no provedor sem o líquido: a taxa fica para lançar à mão
        if (typeof response.data?.feeWarning === 'string') feeWarning = response.data.feeWarning;
        done += 1;
      } catch (error) {
        const message = getErrorMessage(error, '');
        if (httpStatus(error) === 400 && /já (foi )?confirmad|cancelad|encerrad/i.test(message)) {
          alreadyClosed += 1;
        } else {
          failures.push(`${intent.member.fullName}: ${friendlyError(error, 'não foi possível confirmar')}`);
        }
      }
    }
    setBusyIntent(null);
    const summary =
      `${done} ${plural(done, 'confirmado', 'confirmados')}; ` +
      `${alreadyClosed} ${plural(alreadyClosed, 'já estava confirmado/encerrado', 'já estavam confirmados/encerrados')}`;
    if (failures.length > 0) {
      notify.error(`${summary}; ${failures.length} com erro — ${failures[0]}`);
    } else if (alreadyClosed === 0) {
      notify.success(done === 1 ? 'Contribuição confirmada e lançada no Financeiro' : `${done} contribuições confirmadas`);
    } else if (done === 0) {
      notify.warning(summary);
    } else {
      notify.success(summary);
    }
    if (feeWarning) notify.warning(feeWarning);
    setConfirmTargets(null);
    setSelectedIds({});
    await fetchIntents();
    if (done > 0) fetchFinance();
  };

  const rejectIntent = async (intent: OnlineIntent) => {
    const mismatch = isMismatch(intent);
    // Divergência: no provedor consta pago — encerrar sem lançar precisa de aviso explícito
    if (
      mismatch &&
      !(await confirmAction({
        title: 'Encerrar sem lançar no Financeiro?',
        text:
          `Atenção: no provedor, este pagamento consta como PAGO${intent.note ? ` (${intent.note})` : ''}. ` +
          'O valor recebido não será contabilizado nesta contribuição.',
        confirmLabel: 'Encerrar sem lançar',
        danger: true,
      }))
    ) {
      return;
    }
    const typed = await askReason({
      title: mismatch ? 'Motivo do encerramento' : `${methodName(intent)} não localizado`,
      text: 'O fiel recebe o aviso e pode contestar.',
      label: 'Motivo',
      initial: mismatch ? 'Divergência de valor com o provedor — encerrado sem lançamento' : `${methodName(intent)} não localizado no extrato`,
      confirmLabel: mismatch ? 'Encerrar' : 'Marcar como não localizado',
    });
    if (typed === null) return;
    setBusyIntent(intent.id);
    try {
      await api.post(`/tithe/intents/${intent.id}/reject`, { reason: typed.trim() || undefined });
      notify.success(mismatch ? 'Encerrado sem lançamento no Financeiro' : `${methodName(intent)} marcado como não localizado`);
      await fetchIntents();
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível registrar. Tente de novo.'));
    } finally {
      setBusyIntent(null);
    }
  };

  const reopenIntent = async (intent: OnlineIntent) => {
    // Ainda aberto: é a liberação da conferência manual de cobrança morta no provedor
    const release = isOpenIntent(intent);
    if (
      release &&
      !(await confirmAction({
        title: 'Liberar a conferência manual?',
        text:
          `O provedor informa que NÃO recebeu este ${methodName(intent)} (a cobrança expirou ou foi apagada lá). ` +
          'Libere só se o valor caiu na conta por fora do provedor — a confirmação vai pedir o valor exato do extrato.',
        confirmLabel: 'Liberar conferência',
      }))
    ) {
      return;
    }
    setBusyIntent(intent.id);
    try {
      const { data } = await api.post(`/tithe/intents/${intent.id}/reopen`, {});
      if (data?.status === 'CONFIRMED') notify.success('O provedor já tinha recebido: confirmado automaticamente');
      else if (release) notify.success('Conferência manual liberada — confirme informando o valor do extrato');
      else notify.success('Contribuição reaberta — volta para a fila de conferência');
      await fetchIntents();
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível reabrir. Tente de novo.'));
    } finally {
      setBusyIntent(null);
    }
  };

  /**
   * Cobrança do provedor: consulta a situação lá e troca o item da lista pelo retorno.
   * Em aberto, cobre webhook atrasado; já confirmada, detecta estorno ou contestação no cartão (o backend reverte a contribuição).
   */
  const syncIntent = async (intent: OnlineIntent) => {
    setBusyIntent(intent.id);
    try {
      const res = await api.post(`/tithe/intents/${intent.id}/sync`, {});
      const updated: OnlineIntent | undefined = res.data && res.data.id ? res.data : undefined;
      if (!updated) {
        await fetchIntents();
        return;
      }
      setOnlineIntents((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      const wasConfirmed = intent.status === 'CONFIRMED';
      const providerStatus = updated.providerStatus?.toLowerCase() ?? null;
      if (updated.status === 'CANCELLED' && providerStatus === 'refunded') {
        notify.warning('Estornado pelo provedor — contribuição revertida');
        fetchFinance();
      } else if (updated.status === 'CONFIRMED' && providerStatus === 'disputed') {
        notify.warning('Estorno ou contestação no cartão em disputa no provedor — se for concluído, a contribuição será revertida');
      } else if (updated.status === 'CONFIRMED') {
        if (wasConfirmed) {
          notify.info('Sem estorno — pagamento segue confirmado no provedor');
        } else {
          notify.success('Pago no provedor — confirmado');
          fetchFinance();
        }
      } else if (updated.status === 'CANCELLED') {
        notify.warning(updated.note ? `Encerrado no provedor — ${updated.note}` : 'Encerrado no provedor');
        if (wasConfirmed) fetchFinance();
      } else if (providerStatus === 'mismatch') {
        notify.warning(
          updated.note ? `Divergência de valor no provedor (${updated.note}) — concilie manualmente` : 'Divergência de valor no provedor — concilie manualmente',
        );
      } else if (providerStatus === 'in_review') {
        notify.info('Cartão em análise de risco no provedor — aguarde a liberação');
      } else if (providerStatus === 'provider_changed') {
        notify.warning('Cobrança do provedor anterior, que não pode mais ser consultada — use “Conferir à mão” e confirme só se o valor caiu na conta');
      } else {
        notify.info('Ainda aguardando pagamento no provedor');
      }
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível consultar o provedor. Tente de novo.'));
    } finally {
      setBusyIntent(null);
    }
  };

  const submitConfig = async (currentPassword?: string) => {
    setSavingConfig(true);
    try {
      const res = await api.patch('/tithe/config', {
        parishId: configParishId || undefined,
        currentPassword,
        titheEnabled: configForm.titheEnabled,
        pixKeyType: configForm.pixKeyType,
        pixKey: configForm.pixKey.trim() || null,
        pixMerchantName: configForm.pixMerchantName.trim() || null,
        pixMerchantCity: configForm.pixMerchantCity.trim() || null,
        titheMessage: configForm.titheMessage.trim() || null,
      });
      setTitheConfig(res.data);
      setConfigForm((current) => ({
        ...current,
        pixKey: res.data?.pixKey ?? '',
        pixKeyType: res.data?.pixKeyType ?? current.pixKeyType,
        pixMerchantName: res.data?.pixMerchantName ?? '',
        pixMerchantCity: res.data?.pixMerchantCity ?? '',
      }));
      notify.success(res.data?.titheEnabled ? 'Dízimo pelo app ATIVO para os fiéis' : 'Configuração salva (dízimo pelo app desativado)');
      if (res.data?.cancelledOpenIntents > 0) {
        notify.success(`${res.data.cancelledOpenIntents} Pix em aberto foram cancelados — os fiéis geram um novo código`);
      }
      setPwdModal(false);
      setPwd('');
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível salvar a configuração. Tente de novo.'));
    } finally {
      setSavingConfig(false);
    }
  };

  const submitProvider = async (currentPassword?: string) => {
    setSavingProvider(true);
    try {
      const res = await api.patch('/tithe/config', {
        parishId: configParishId || undefined,
        currentPassword,
        paymentProvider: providerForm.paymentProvider || null,
        providerEnv: providerForm.providerEnv,
        providerApiKey: providerForm.providerApiKey.trim() || undefined,
        feePolicy: providerForm.feePolicy,
        feeFixed: Number(providerForm.feeFixed) || 0,
        feePercent: Number(providerForm.feePercent) || 0,
        // Assinatura secreta só existe no Mercado Pago (gerada no painel deles)
        providerWebhookSecret:
          providerForm.paymentProvider === 'MERCADOPAGO' && providerForm.providerWebhookSecret.trim()
            ? providerForm.providerWebhookSecret.trim()
            : undefined,
      });
      const saved: TitheConfig | null = res.data ?? null;
      const setup = saved?.providerSetup ?? null;
      setTitheConfig(saved);
      setProviderSetup(setup);
      setProviderForm((current) => ({ ...current, providerApiKey: '', providerWebhookSecret: '' }));
      if (!saved?.providerConfigured) {
        notify.success('Configuração do provedor salva');
      } else if (saved.paymentProvider !== 'ASAAS' || (setup?.pixKeyReady && setup?.webhookRegistered)) {
        notify.success('Provedor configurado — confirmação automática ativa');
      } else {
        // O bloco de status abaixo do formulário mostra o detalhe de cada pendência
        const pending = [setup?.pixKeyReady ? null : 'chave Pix', setup?.webhookRegistered ? null : 'confirmação automática'].filter(Boolean);
        notify.warning(`Provedor salvo, mas a conta Asaas ainda tem pendência: ${pending.join(' e ')} — veja os detalhes abaixo`);
      }
      setProviderPwdModal(false);
      setPwd('');
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível salvar o provedor. Tente de novo.'));
    } finally {
      setSavingProvider(false);
    }
  };

  const saveProvider = (e: React.FormEvent) => {
    e.preventDefault();
    // Chave do Asaas de um ambiente com o outro escolhido: a confirmação automática não funcionaria
    const keyEnv = providerForm.paymentProvider === 'ASAAS' ? asaasKeyEnv(providerForm.providerApiKey) : null;
    if (keyEnv && keyEnv !== providerForm.providerEnv) {
      notify.error(
        keyEnv === 'production'
          ? 'Esta chave do Asaas é da conta real, mas o ambiente escolhido é o de testes. Escolha "Produção (conta real)" e salve de novo.'
          : 'Esta chave do Asaas é de testes, mas o ambiente escolhido é o de produção. Use a chave da conta real ou escolha "Testes".',
      );
      return;
    }
    // Chave, assinatura, provedor ou ambiente: o backend exige a senha atual em todos (testes → produção inclusive)
    const sensitive =
      providerForm.providerApiKey.trim().length > 0 ||
      providerForm.providerWebhookSecret.trim().length > 0 ||
      (providerForm.paymentProvider || null) !== (titheConfig?.paymentProvider ?? null) ||
      providerForm.providerEnv !== (titheConfig?.providerEnv ?? 'production');
    if (sensitive) {
      setPwd('');
      setProviderPwdModal(true);
      return;
    }
    void submitProvider();
  };

  const checkProviderSetup = async () => {
    if (checkingSetup) return;
    setCheckingSetup(true);
    try {
      const res = await api.post('/tithe/config/provider-setup', { parishId: configParishId || undefined });
      setProviderSetup(res.data);
      notify.success(res.data?.pixKeyReady && res.data?.webhookRegistered ? 'Conta do provedor pronta para receber' : 'Verificação concluída — veja as pendências abaixo');
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível verificar a conta do provedor. Tente de novo.'));
    } finally {
      setCheckingSetup(false);
    }
  };

  const rotateWebhookToken = async () => {
    if (rotatingToken) return;
    const ok = await confirmAction({
      title: 'Gerar um novo código de segurança?',
      text: 'O código anterior deixa de valer. Com o Asaas, o Parish atualiza o aviso automático de pagamento na conta sozinho.',
      confirmLabel: 'Gerar novo código',
    });
    if (!ok) return;
    setRotatingToken(true);
    try {
      const res = await api.post('/tithe/config/webhook-token', { parishId: configParishId || undefined });
      const setup: ProviderSetupResult | null = res.data?.providerSetup ?? null;
      setTitheConfig((current) => (current ? { ...current, providerWebhookToken: res.data.providerWebhookToken, providerSetup: setup } : current));
      setProviderSetup(setup);
      if (setup?.webhookRegistered) {
        notify.success('Novo código gerado e confirmação automática do Asaas atualizada');
      } else {
        notify.warning('Código gerado, mas não foi possível atualizar a confirmação automática no Asaas — use “Verificar conta no Asaas”');
      }
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível gerar o código. Tente de novo.'));
    } finally {
      setRotatingToken(false);
    }
  };

  /** Liga/desliga o WhatsApp do dízimo da paróquia (não mexe em chave nem provedor: sem senha) */
  const toggleWhatsapp = async (enabled: boolean) => {
    if (savingWhatsapp) return;
    setSavingWhatsapp(true);
    try {
      const res = await api.patch('/tithe/config', { parishId: configParishId || undefined, whatsappEnabled: enabled });
      const saved: Partial<TitheConfig> = res.data ?? {};
      setTitheConfig((current) => (current ? { ...current, ...saved, whatsappEnabled: saved.whatsappEnabled ?? enabled } : current));
      const serverReady = saved.whatsappConfigured ?? titheConfig?.whatsappConfigured;
      if (!enabled) {
        notify.success('WhatsApp do dízimo desligado');
      } else if (serverReady === false) {
        notify.warning('WhatsApp do dízimo ligado. O envio por WhatsApp ainda não está disponível no Parish: começa a funcionar quando for liberado.');
      } else {
        notify.success('WhatsApp do dízimo ligado — os fiéis ativam a opção no app');
      }
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível salvar o WhatsApp do dízimo. Tente de novo.'));
    } finally {
      setSavingWhatsapp(false);
    }
  };

  const saveTitheConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    // Desligar tira a opção do app de todos os fiéis e cancela os Pix gerados e ainda não pagos (não se desfaz)
    if (titheConfig?.titheEnabled && !configForm.titheEnabled) {
      const ok = await confirmAction({
        title: 'Desativar o dízimo pelo app?',
        text: 'Os fiéis deixam de ver a opção no app e os Pix gerados e ainda não pagos serão cancelados.',
        confirmLabel: 'Desativar',
        danger: true,
      });
      if (!ok) return;
    }
    // Mesma regra da API: mudar a chave (inclusive a primeira) pede a senha atual; mudar só o tipo,
    // só quando há chave antes ou depois (sem chave nenhuma, salva a mensagem e o recebedor direto)
    const savedKey = titheConfig?.pixKey ?? '';
    const newKey = configForm.pixKey.trim();
    const typeChanged = configForm.pixKeyType !== (titheConfig?.pixKeyType ?? null);
    const keyChanged = newKey !== savedKey || (typeChanged && (!!newKey || !!savedKey));
    if (keyChanged) {
      setPwd('');
      setPwdModal(true);
      return;
    }
    void submitConfig();
  };

  const closePwdModals = () => {
    setPwdModal(false);
    setProviderPwdModal(false);
    setPwd('');
  };

  // Esc, × e clique no fundo fecham os modais de senha (e descartam a senha digitada)
  const providerPwdDialog = useDialog({ open: providerPwdModal, onClose: closePwdModals });
  const pixPwdDialog = useDialog({ open: pwdModal, onClose: closePwdModals });
  const closeConfirmModal = () => setConfirmTargets(null);
  const confirmDialog = useDialog({ open: !!confirmTargets, onClose: closeConfirmModal });

  const isMercadoPago = providerForm.paymentProvider === 'MERCADOPAGO';
  // Só o que está na lista atual E pode ir em lote conta na seleção (divergências de valor ficam de fora)
  const selectedTargets = onlineIntents.filter((intent) => selectedIds[intent.id] && canBatchConfirm(intent));

  // Só as comunidades da paróquia em foco: para a administração diocesana e a plataforma, a lista
  // inteira do escopo seria a diocese ou o país (os filtros usam a busca no servidor)
  const latestCommunities = useLatestRequest();
  const loadCommunities = useCallback(async () => {
    const isLatest = latestCommunities();
    setCommunitiesError(null);
    if (canConfigureTithe && !configParishId) {
      setCommunities([]);
      return;
    }
    try {
      const res = canConfigureTithe ? await api.get('/communities', { params: { parishId: configParishId } }) : await api.get('/communities');
      if (!isLatest()) return;
      setCommunities(Array.isArray(res.data) ? res.data : []);
    } catch (error) {
      if (!isLatest()) return;
      setCommunities([]);
      setCommunitiesError(friendlyError(error, 'Confira a sua conexão com a internet e tente de novo.'));
    }
  }, [canConfigureTithe, configParishId, latestCommunities]);

  useEffect(() => {
    void loadCommunities();
  }, [loadCommunities]);

  // Sugestões de centro de custo: carrega ao abrir o formulário (um centro novo entra na lista na próxima abertura)
  const fetchCostCenters = useCallback(async () => {
    try {
      const res = await api.get('/finance/statements/cost-centers', { params: { parishId: configParishId || undefined } });
      setCostCenters(Array.isArray(res.data) ? res.data : []);
    } catch {
      // sugestões são opcionais: o campo continua aceitando texto livre
    }
  }, [configParishId]);

  useEffect(() => {
    if (showTxModal) void fetchCostCenters();
  }, [showTxModal, fetchCostCenters]);

  const handleCreateTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    await txSubmit.run(async () => {
      if (!txForm.communityId && needsParishForTx && !configParishId) {
        notify.error('Escolha a paróquia do lançamento (ou uma comunidade)');
        return;
      }
      try {
        await api.post('/finance/transactions', {
          type: txForm.type,
          category: txForm.category,
          amount: Number(txForm.amount),
          description: txForm.description || undefined,
          // 'AAAA-MM-DD': o backend normaliza para o dia civil (sem o fuso do navegador)
          date: txForm.date,
          communityId: txForm.communityId || undefined,
          parishId: !txForm.communityId && needsParishForTx ? configParishId || undefined : undefined,
          costCenter: txForm.costCenter.trim() || undefined,
        });
        notify.success('Lançamento registrado!');
        closeTxModal();
        fetchFinance();
      } catch (error) {
        notify.error(friendlyError(error, 'Não foi possível registrar o lançamento. Tente de novo.'));
      }
    });
  };

  const handleRegisterTither = async (e: React.FormEvent) => {
    e.preventDefault();
    await titherSubmit.run(async () => {
      if (!titherForm.memberId) {
        notify.error('Escolha o membro');
        return;
      }
      try {
        await api.post('/finance/tithers', {
          memberId: titherForm.memberId,
          registrationNumber: titherForm.registrationNumber || undefined,
        });
        notify.success('Dizimista cadastrado!');
        closeTitherModal();
        fetchTithe();
      } catch (error) {
        notify.error(friendlyError(error, 'Não foi possível cadastrar o dizimista. Tente de novo.'));
      }
    });
  };

  const handleAddContribution = async (e: React.FormEvent) => {
    e.preventDefault();
    await contributionSubmit.run(async () => {
      try {
        await api.post('/finance/tithe/contributions', {
          titherId: contributionForm.titherId,
          amount: Number(contributionForm.amount),
          // 'AAAA-MM-DD': o backend normaliza para o dia civil
          date: contributionForm.date,
          referenceMonth: contributionForm.referenceMonth,
          method: contributionForm.method,
          receiptNumber: contributionForm.receiptNumber || undefined,
        });
        notify.success('Contribuição lançada e registrada como receita no Financeiro');
        closeContributionModal();
        fetchTithe();
        fetchFinance();
      } catch (error) {
        notify.error(friendlyError(error, 'Não foi possível lançar a contribuição. Tente de novo.'));
      }
    });
  };

  // Estorno = lançamento inverso com a data de hoje; o original fica no histórico (mês já prestado não muda)
  const reverseTransaction = async (tx: Transaction) => {
    if (reversingId) return;
    const ok = await confirmAction({
      title: 'Estornar este lançamento?',
      text:
        `${tx.type === 'INCOME' ? 'Receita' : 'Despesa'} de ${formatBRL(tx.amount)} em ${formatCivilDate(tx.date)} (${tx.category}). ` +
        'Será lançado o valor inverso com a data de hoje; o lançamento original continua no histórico.',
      confirmLabel: 'Estornar',
      danger: true,
    });
    if (!ok) return;
    setReversingId(tx.id);
    try {
      await api.post(`/finance/transactions/${tx.id}/reverse`, {});
      notify.success('Lançamento estornado — o valor inverso entrou com a data de hoje');
      fetchFinance();
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível estornar o lançamento'));
    } finally {
      setReversingId(null);
    }
  };

  const reverseContribution = async (contribution: Contribution) => {
    if (reversingId) return;
    const ok = await confirmAction({
      title: 'Estornar esta contribuição?',
      text:
        `${formatBRL(contribution.amount)} de ${contribution.member.name} em ${formatCivilDate(contribution.date)}. ` +
        'A contribuição sai do histórico do dizimista e a receita é estornada no Financeiro com a data de hoje.',
      confirmLabel: 'Estornar',
      danger: true,
    });
    if (!ok) return;
    setReversingId(contribution.contributionId);
    try {
      await api.post(`/finance/tithe/contributions/${contribution.contributionId}/reverse`, {});
      notify.success('Contribuição estornada');
      fetchTithe();
      fetchFinance();
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível estornar a contribuição'));
    } finally {
      setReversingId(null);
    }
  };

  // Registro presencial já confirmado: a administração paroquial desfaz qualquer um, sem prazo
  const undoPresential = async (intent: OnlineIntent) => {
    const ok = await confirmAction({
      title: 'Desfazer este registro presencial?',
      text: `${formatBRL(intent.amount)} de ${intent.member.fullName}. A contribuição é cancelada e a receita sai do Financeiro.`,
      confirmLabel: 'Desfazer',
      danger: true,
    });
    if (!ok) return;
    setBusyIntent(intent.id);
    try {
      await api.post(`/tithe/agent/contributions/${intent.id}/undo`, {});
      notify.success('Registro presencial desfeito');
      await fetchIntents();
      fetchFinance();
    } catch (error) {
      notify.error(friendlyError(error, 'Não foi possível desfazer o registro'));
    } finally {
      setBusyIntent(null);
    }
  };

  // Data civil (lançamento/pagamento): lida pela parte AAAA-MM-DD, sem escorregar pelo fuso
  const formatDate = (value: string) => formatCivilDate(value);
  const monthTotal = contributions.reduce((sum, c) => sum + c.amount, 0);
  // Lançamentos que já têm estorno na lista (o 409 da API cobre o estorno fora do período filtrado)
  const reversedIds = new Set(transactions.map((tx) => tx.reversalOfId).filter((id): id is string => !!id));
  // Só lançamento manual: a API diz em `reversible`; sem o campo (servidor antigo), a regra local
  const canReverseTx = (tx: Transaction) =>
    typeof tx.reversible === 'boolean'
      ? tx.reversible
      : !tx.titheIntentId && !tx.campaignId && !tx.guestGiftId && !tx.reversalOfId && !reversedIds.has(tx.id);
  // Manual não estornável = já estornado, ainda que o estorno esteja fora do período filtrado
  const isReversedTx = (tx: Transaction) =>
    reversedIds.has(tx.id) || (tx.origin === 'MANUAL' && tx.reversible === false);
  // Estornos de receita e de despesa do período (já descontados dos totais pelo servidor)
  const summaryReversals = {
    total: (summary?.reversals?.total ?? 0) + (summary?.expenseReversals?.total ?? 0),
    count: (summary?.reversals?.count ?? 0) + (summary?.expenseReversals?.count ?? 0),
  };
  const onlineFiltered = !!(onlineMonth || onlineCommunity || onlineQuery);
  const clearOnlineFilters = () => {
    setOnlineMonth('');
    setOnlineCommunity('');
    setOnlineSearch('');
  };
  /** Abre o Dízimo online nos confirmados, já buscando pelo nome do fiel */
  const openConfirmedOnline = (name: string) => {
    setOnlineStatus('CONFIRMED');
    setOnlineMonth('');
    setOnlineCommunity('');
    // A busca da API aceita até 80 caracteres (mesmo limite do campo)
    setOnlineSearch(name.slice(0, 80));
    setTab('online');
  };

  if (loading) return <div className="module-page"><LoadingState label="Carregando o Financeiro…" /></div>;

  return (
    <div className="module-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="dizimo" /> Financeiro</h1>
        <div className="header-actions">
          {tab === 'transactions' ? (
            <button className="btn-primary" onClick={() => setShowTxModal(true)}>+ Lançamento</button>
          ) : tab === 'campaigns' || tab === 'presential' || tab === 'statements' || tab === 'retention' || tab === 'guests' ? null : (
            <>
              <button className="btn-secondary" onClick={() => setShowTitherModal(true)}>+ Dizimista</button>
              <button className="btn-primary" onClick={() => setShowContributionModal(true)}>+ Contribuição</button>
            </>
          )}
        </div>
      </div>

      <div className="privacy-note">
        Gestão pastoral de receitas e despesas — não substitui a contabilidade oficial da paróquia.
        Dados individuais de dízimo são restritos à coordenação (LGPD).
      </div>

      <div className="module-tabs" role="tablist" aria-label="Seções do Financeiro">
        <button type="button" role="tab" aria-selected={tab === 'transactions'} className={`tab-btn ${tab === 'transactions' ? 'active' : ''}`} onClick={() => setTab('transactions')}>
          Receitas e despesas
        </button>
        <button type="button" role="tab" aria-selected={tab === 'tithe'} className={`tab-btn ${tab === 'tithe' ? 'active' : ''}`} onClick={() => setTab('tithe')}>
          Dízimo
        </button>
        <button type="button" role="tab" aria-selected={tab === 'presential'} className={`tab-btn ${tab === 'presential' ? 'active' : ''}`} onClick={() => setTab('presential')}>
          Registro presencial
        </button>
        <button type="button" role="tab" aria-selected={tab === 'online'} className={`tab-btn ${tab === 'online' ? 'active' : ''}`} onClick={() => setTab('online')}>
          Dízimo online
        </button>
        {canConfigureTithe && (
          <button type="button" role="tab" aria-selected={tab === 'guests'} className={`tab-btn ${tab === 'guests' ? 'active' : ''}`} onClick={() => setTab('guests')}>
            Visitantes
          </button>
        )}
        <button type="button" role="tab" aria-selected={tab === 'retention'} className={`tab-btn ${tab === 'retention' ? 'active' : ''}`} onClick={() => setTab('retention')}>
          Retenção
        </button>
        <button type="button" role="tab" aria-selected={tab === 'campaigns'} className={`tab-btn ${tab === 'campaigns' ? 'active' : ''}`} onClick={() => setTab('campaigns')}>
          Campanhas
        </button>
        <button type="button" role="tab" aria-selected={tab === 'statements'} className={`tab-btn ${tab === 'statements' ? 'active' : ''}`} onClick={() => setTab('statements')}>
          Balancete
        </button>
      </div>

      {communitiesError && (
        <ErrorState compact title="Não foi possível carregar as comunidades da paróquia" message={communitiesError} onRetry={() => void loadCommunities()} />
      )}

      {tab === 'transactions' && (
        <>
          <div className="filters" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '0 1 280px' }}>
              <CommunitySearchSelect
                value={filters.communityId}
                onChange={(id) => setFilters((current) => ({ ...current, communityId: id }))}
                placeholder="Todas as comunidades"
                allOption
                searchPlaceholder="Buscar comunidade pelo nome ou cidade"
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', flex: '0 1 190px' }}>
              <label htmlFor="finance-filter-from" style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--parish-text-muted)' }}>De</label>
              <DateInput id="finance-filter-from" className="filter-input" value={filters.from} onChange={(value) => setFilters({ ...filters, from: value })} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', flex: '0 1 190px' }}>
              <label htmlFor="finance-filter-to" style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--parish-text-muted)' }}>Até</label>
              <DateInput id="finance-filter-to" className="filter-input" value={filters.to} onChange={(value) => setFilters({ ...filters, to: value })} />
            </div>
            <div role="group" aria-label="Atalhos de período" style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              {PERIOD_PRESETS.map((preset) => {
                const range = periodRange(preset.key);
                const active = filters.from === range.from && filters.to === range.to;
                return (
                  <button
                    key={preset.key}
                    type="button"
                    className="btn-small"
                    style={active ? { background: 'var(--parish-btn-primary-bg)', color: '#fff' } : undefined}
                    aria-pressed={active}
                    onClick={() => setFilters({ ...filters, ...range })}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {financeError ? (
            <ErrorState title="Não foi possível carregar as receitas e despesas" message={financeError} onRetry={() => void fetchFinance()} />
          ) : (
          <>
          {summary && (
            <p style={{ margin: '0 0 0.6rem', fontSize: '0.9rem', color: 'var(--parish-text-muted)' }}>
              Totais {periodLabel(filters.from, filters.to)}
            </p>
          )}
          {summary && (
            <div className="summary-cards">
              <div className="summary-card"><div className="label">Receitas</div><div className="value positive">{formatBRL(summary.income)}</div></div>
              <div className="summary-card"><div className="label">Despesas</div><div className="value negative">{formatBRL(summary.expense)}</div></div>
              {summaryReversals.count > 0 && (
                <div className="summary-card" title="Estornos do período: já descontados das receitas e das despesas (mesma regra do balancete)">
                  <div className="label">Estornos</div>
                  <div className="value">{formatBRL(summaryReversals.total)}</div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--parish-text-muted)' }}>
                    {summaryReversals.count} {plural(summaryReversals.count, 'estorno já descontado', 'estornos já descontados')} dos totais
                  </div>
                </div>
              )}
              <div className="summary-card"><div className="label">Saldo</div><div className={`value ${summary.balance >= 0 ? 'positive' : 'negative'}`}>{formatBRL(summary.balance)}</div></div>
              <div className="summary-card"><div className="label">Lançamentos</div><div className="value">{summary.count}</div></div>
            </div>
          )}

          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Valor</th>
                  <th>Tipo</th>
                  <th>Categoria</th>
                  <th>Centro de custo</th>
                  <th>Descrição</th>
                  <th style={STICKY_ACTIONS_HEAD}>Ações</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((tx) => (
                  <tr key={tx.id}>
                    <td>{formatDate(tx.date)}</td>
                    <td style={{ fontWeight: 600, color: tx.type === 'INCOME' ? '#0f5132' : '#842029', whiteSpace: 'nowrap' }}>
                      {tx.type === 'INCOME' ? '+' : '−'} {formatBRL(tx.amount)}
                    </td>
                    <td>
                      {isReversalTx(tx)
                        ? <span className="ui-badge ui-badge--warning">Estorno</span>
                        : tx.type === 'INCOME'
                          ? <span className="status-badge green">Receita</span>
                          : <span className="status-badge red">Despesa</span>}
                    </td>
                    <td>{tx.category}</td>
                    <td>{tx.costCenter ? <span className="status-badge gray">{tx.costCenter}</span> : '—'}</td>
                    <td>{tx.description || '—'}</td>
                    <td style={STICKY_ACTIONS_CELL}>
                      {canReverseTx(tx) ? (
                        <button
                          type="button"
                          className="btn-small"
                          disabled={reversingId !== null}
                          aria-label={`Estornar ${tx.type === 'INCOME' ? 'receita' : 'despesa'} de ${formatBRL(tx.amount)} em ${formatDate(tx.date)}`}
                          onClick={() => void reverseTransaction(tx)}
                        >
                          {reversingId === tx.id ? 'Estornando…' : 'Estornar'}
                        </button>
                      ) : isReversedTx(tx) ? (
                        <span style={{ fontSize: '0.8rem', color: 'var(--parish-text-muted)' }}>Estornado</span>
                      ) : !isReversalTx(tx) && tx.origin && UNDO_ELSEWHERE[tx.origin] ? (
                        <span style={{ fontSize: '0.8rem', color: 'var(--parish-text-muted)' }} title={UNDO_ELSEWHERE_HINT[tx.origin]}>
                          {UNDO_ELSEWHERE[tx.origin]}
                        </span>
                      ) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {transactions.length === 0 && <div className="empty-state">Nenhum lançamento no período.</div>}
          </div>
          {transactions.length >= MAX_TRANSACTIONS_LISTED && (
            <p style={{ fontSize: '0.85rem', color: 'var(--parish-text-muted)', marginTop: '0.6rem' }}>
              Mostrando os 2.000 lançamentos mais recentes — use o filtro de datas para ver os anteriores.
            </p>
          )}
          </>
          )}
        </>
      )}

      {tab === 'online' && (
        <>
          {canConfigureTithe && (
            <div className="detail-panel" style={{ marginTop: 0, marginBottom: '1.5rem' }}>
              <h4 style={{ margin: '0 0 0.3rem', color: '#555', textTransform: 'uppercase', fontSize: '0.9rem' }}>
                Pix da paróquia {titheConfig ? `· ${titheConfig.name}` : ''}
              </h4>
              {!user?.parishId && (
                <div className="form-group" style={{ maxWidth: 420 }}>
                  <label htmlFor="pix-config-parish">Paróquia</label>
                  <ParishPicker id="pix-config-parish" value={configParishId} selected={configParish} onChange={chooseConfigParish} />
                </div>
              )}
              {configError && (
                <ErrorState compact title="Não foi possível carregar a configuração do Pix" message={configError} onRetry={() => void fetchConfig()} />
              )}
              {!titheConfig && !configError && (configParishId || user?.parishId) && (
                <p style={{ color: '#666', fontSize: '0.85rem' }}>Carregando a configuração...</p>
              )}
              <p style={{ fontSize: '0.85rem', color: '#666', margin: '0 0 0.8rem' }}>
                O app gera um Pix “copia e cola” com a chave abaixo, o valor e um identificador. O fiel paga no próprio
                banco e avisa; você confere no extrato e confirma aqui. Sem intermediário e sem taxa.
              </p>
              {titheConfig && (
              <form onSubmit={(e) => void saveTitheConfig(e)}>
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="pix-key-type">Tipo da chave</label>
                    <select id="pix-key-type" className="filter-select" value={configForm.pixKeyType} onChange={(e) => setConfigForm({ ...configForm, pixKeyType: e.target.value })}>
                      <option value="CNPJ">CNPJ da paróquia</option>
                      <option value="CPF">CPF (conta pessoal — evite)</option>
                      <option value="EMAIL">E-mail</option>
                      <option value="PHONE">Telefone (+55…)</option>
                      <option value="RANDOM">Chave aleatória</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="pix-key">Chave Pix</label>
                    <input id="pix-key" type="text" maxLength={77} autoCapitalize="off" autoCorrect="off" spellCheck={false} value={configForm.pixKey} onChange={(e) => setConfigForm({ ...configForm, pixKey: e.target.value })} placeholder="CPF só números · CNPJ pode ter letras · e-mail em minúsculas" />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="pix-merchant-name">Nome do recebedor (até 25, sem acento)</label>
                    <input id="pix-merchant-name" type="text" maxLength={25} value={configForm.pixMerchantName} onChange={(e) => setConfigForm({ ...configForm, pixMerchantName: e.target.value })} placeholder="PAROQUIA SANTA RITA" />
                  </div>
                  <div className="form-group">
                    <label htmlFor="pix-merchant-city">Cidade (até 15)</label>
                    <input id="pix-merchant-city" type="text" maxLength={15} value={configForm.pixMerchantCity} onChange={(e) => setConfigForm({ ...configForm, pixMerchantCity: e.target.value })} placeholder="PONTA GROSSA" />
                  </div>
                </div>
                <div className="form-group">
                  <label htmlFor="pix-message">Mensagem ao fiel (opcional)</label>
                  <input id="pix-message" type="text" maxLength={500} value={configForm.titheMessage} onChange={(e) => setConfigForm({ ...configForm, titheMessage: e.target.value })} placeholder="Seu dízimo sustenta a missão da paróquia…" />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem', marginBottom: '0.6rem' }}>
                  <input type="checkbox" checked={configForm.titheEnabled} onChange={(e) => setConfigForm({ ...configForm, titheEnabled: e.target.checked })} />
                  Ativar o dízimo pelo app para os fiéis desta paróquia
                </label>
                <button type="submit" className="btn-small success" disabled={savingConfig}>{savingConfig ? 'Salvando...' : 'Salvar configuração'}</button>
                {titheConfig?.lastChange && (
                  <p style={{ fontSize: '0.8rem', color: '#666', marginTop: '0.6rem' }}>
                    🔐 Última troca da chave: {new Date(titheConfig.lastChange.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    {titheConfig.lastChange.byName ? ` por ${titheConfig.lastChange.byName}` : ''}. Não reconhece? Desative o dízimo agora e fale com a diocese.
                  </p>
                )}
                {titheConfig?.brCodePreview && (
                  <details style={{ fontSize: '0.8rem', color: 'var(--parish-text-muted)', marginTop: '0.6rem' }}>
                    <summary style={{ cursor: 'pointer' }}>Ver o Pix “copia e cola” que o app vai gerar (para conferência)</summary>
                    <p style={{ margin: '0.4rem 0 0', wordBreak: 'break-all' }}>{titheConfig.brCodePreview}</p>
                  </details>
                )}
              </form>
              )}
              {titheConfig?.titheEnabled && (
                <div style={{ marginTop: '0.8rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="btn-small"
                    onClick={async () => {
                      try {
                        const res = await api.get('/tithe/config/institutional-qr', { params: configParishId ? { parishId: configParishId } : undefined });
                        setInstitutionalQr(res.data);
                      } catch (error) {
                        notify.error(friendlyError(error, 'Não foi possível gerar o QR. Tente de novo.'));
                      }
                    }}
                  >
                    📱 Ver QR da paróquia (sem valor)
                  </button>
                  <button
                    type="button"
                    className="btn-small"
                    onClick={() => downloadBlob('/tithe/config/institutional-qr.pdf', 'pix-paroquia.pdf', configParishId ? { parishId: configParishId } : undefined)}
                  >
                    🖨 Cartaz do QR (PDF)
                  </button>
                  {institutionalQr && (
                    <img src={institutionalQr.qrDataUrl} alt="QR Pix da paróquia" style={{ width: 160, height: 160, borderRadius: 8, border: '1px solid #e2e8f0' }} />
                  )}
                </div>
              )}

              {titheConfig && (
                <div style={{ marginTop: '1.4rem', borderTop: '1px solid #e2e8f0', paddingTop: '1rem' }}>
                  <h4 style={{ margin: '0 0 0.3rem', color: '#555', textTransform: 'uppercase', fontSize: '0.9rem' }}>
                    Provedor de pagamento (confirmação automática e dízimo automático)
                  </h4>
                  <p style={{ fontSize: '0.85rem', color: '#666', margin: '0 0 0.8rem' }}>
                    Com um provedor, o Pix do fiel é confirmado sozinho (sem conferir extrato) e o dízimo pode ser
                    automático (Pix Automático). Recomendado: <strong>Asaas</strong> (CNPJ da paróquia, sem mensalidade).
                    {titheConfig.paymentsCryptoReady === false && (
                      <span style={{ color: '#b91c1c' }}>
                        {' '}O servidor ainda não está pronto para guardar a chave com segurança. Fale com o suporte do Parish antes de cadastrar.
                        {/* O detalhe técnico só ajuda a administração da plataforma */}
                        {user?.role === 'SYSTEM_ADMIN' && titheConfig.paymentsCryptoProblem ? ` (${titheConfig.paymentsCryptoProblem})` : ''}
                      </span>
                    )}
                  </p>
                  <p style={{ fontSize: '0.85rem', color: '#666', margin: '0 0 0.8rem' }}>
                    Com o Asaas, o fiel também pode pagar por cartão (página segura do Asaas) e boleto — taxas do Asaas
                    por meio; a taxa informada abaixo é uma estimativa única para os três.
                  </p>
                  <form onSubmit={saveProvider}>
                    <div className="form-row">
                      <div className="form-group">
                        <label htmlFor="provider-name">Provedor</label>
                        <select id="provider-name" className="filter-select" value={providerForm.paymentProvider} onChange={(e) => setProviderForm({ ...providerForm, paymentProvider: e.target.value })}>
                          <option value="">Nenhum (só Pix estático)</option>
                          <option value="ASAAS">Asaas</option>
                          <option value="MERCADOPAGO">Mercado Pago (só cobrança avulsa)</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="provider-env">Ambiente</label>
                        <select id="provider-env" className="filter-select" value={providerForm.providerEnv} onChange={(e) => setProviderForm({ ...providerForm, providerEnv: e.target.value })}>
                          <option value="production">Produção (conta real)</option>
                          <option value="sandbox">Testes (sem dinheiro de verdade)</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="provider-api-key">Chave de API {titheConfig.providerConfigured ? '(já cadastrada — preencha só para trocar)' : ''}</label>
                        <input
                          id="provider-api-key"
                          type="password"
                          autoComplete="off"
                          value={providerForm.providerApiKey}
                          onChange={(e) => {
                            const providerApiKey = e.target.value;
                            // A chave do Asaas diz o ambiente no começo: o seletor acompanha sozinho
                            const keyEnv = providerForm.paymentProvider === 'ASAAS' ? asaasKeyEnv(providerApiKey) : null;
                            setProviderForm({ ...providerForm, providerApiKey, providerEnv: keyEnv ?? providerForm.providerEnv });
                          }}
                          placeholder={titheConfig.providerConfigured ? '••••••••' : 'Cole a chave do painel do provedor'}
                        />
                      </div>
                    </div>
                    {isMercadoPago && (
                      <div className="form-group">
                        <label htmlFor="provider-webhook-secret">
                          Assinatura secreta do webhook {titheConfig.providerWebhookSecretSet ? '(já cadastrada — preencha só para trocar)' : ''}
                        </label>
                        <input
                          id="provider-webhook-secret"
                          type="password"
                          autoComplete="off"
                          value={providerForm.providerWebhookSecret}
                          onChange={(e) => setProviderForm({ ...providerForm, providerWebhookSecret: e.target.value })}
                          placeholder={titheConfig.providerWebhookSecretSet ? '••••••••' : 'Cole a assinatura secreta do painel do Mercado Pago'}
                        />
                        <div style={{ fontSize: '0.78rem', color: '#666', marginTop: '0.25rem' }}>
                          Copie em Mercado Pago → Suas integrações → Webhooks → Assinatura secreta
                        </div>
                      </div>
                    )}
                    <div className="form-row">
                      <div className="form-group">
                        <label htmlFor="provider-fee-policy">Taxa do provedor</label>
                        <select id="provider-fee-policy" className="filter-select" value={providerForm.feePolicy} onChange={(e) => setProviderForm({ ...providerForm, feePolicy: e.target.value })}>
                          <option value="ABSORB">A paróquia absorve</option>
                          <option value="PASS_THROUGH">O fiel cobre a taxa (soma ao Pix)</option>
                        </select>
                      </div>
                      <div className="form-group">
                        <label htmlFor="provider-fee-fixed">Taxa fixa por Pix (R$)</label>
                        <input id="provider-fee-fixed" type="number" step="0.01" min="0" max="50" value={providerForm.feeFixed} onChange={(e) => setProviderForm({ ...providerForm, feeFixed: e.target.value })} />
                      </div>
                      <div className="form-group">
                        <label htmlFor="provider-fee-percent">Taxa percentual (%)</label>
                        <input id="provider-fee-percent" type="number" step="0.01" min="0" max="10" value={providerForm.feePercent} onChange={(e) => setProviderForm({ ...providerForm, feePercent: e.target.value })} />
                      </div>
                    </div>
                    <button type="submit" className="btn-small success" disabled={savingProvider || titheConfig.paymentsCryptoReady === false}>
                      {savingProvider ? 'Salvando...' : 'Salvar provedor'}
                    </button>
                  </form>
                  {titheConfig.providerConfigured && titheConfig.webhookUrl && (
                    <div style={{ marginTop: '0.8rem', fontSize: '0.85rem', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '0.7rem 0.9rem' }}>
                      {/* Decide pelo provedor salvo (config), não pelo formulário ainda não salvo */}
                      {titheConfig.providerWebhookSecretByAdmin ? (
                        <>
                          <div>
                            <strong>Confirmação automática de pagamento</strong> — cadastre este endereço no painel do Mercado Pago:
                          </div>
                          <div style={{ wordBreak: 'break-all' }}>Endereço: <code>{titheConfig.webhookUrl}</code></div>
                          <div style={{ marginTop: '0.3rem', fontWeight: 600, color: titheConfig.providerWebhookSecretSet ? '#0f6e56' : '#b45309' }}>
                            {titheConfig.providerWebhookSecretSet ? 'Assinatura cadastrada ✓' : 'Assinatura pendente — os pagamentos não são confirmados sozinhos até cadastrar'}
                          </div>
                          <div style={{ color: '#666', marginTop: '0.3rem' }}>
                            Mercado Pago: Suas integrações → Webhooks → endereço acima, evento “Pagamentos”; a assinatura secreta que o painel gera vai no campo “Assinatura secreta do webhook” acima.
                          </div>
                        </>
                      ) : (
                        <>
                          <div>
                            <strong>Confirmação automática de pagamento</strong> — o Parish cadastra sozinho na conta Asaas a chave Pix e o
                            aviso de pagamento ao salvar a chave de API. Não é preciso fazer nada no painel do Asaas.
                          </div>
                          {providerSetup && (
                            <div style={{ marginTop: '0.4rem' }}>
                              <div style={{ fontWeight: 600, color: providerSetup.pixKeyReady ? '#0f6e56' : '#b45309' }}>
                                {providerSetup.pixKeyReady
                                  ? `Chave Pix na conta Asaas ✓${providerSetup.pixKey ? ` (${providerSetup.pixKey})` : ''}`
                                  : 'Chave Pix da conta Asaas pendente — sem ela o QR não é emitido'}
                              </div>
                              <div style={{ fontWeight: 600, color: providerSetup.webhookRegistered ? '#0f6e56' : '#b45309' }}>
                                {providerSetup.webhookRegistered
                                  ? 'Confirmação automática cadastrada no Asaas ✓'
                                  : 'Confirmação automática ainda não cadastrada no Asaas'}
                              </div>
                              {providerSetup.notes?.length ? (
                                <div style={{ color: '#666', marginTop: '0.2rem' }}>Detalhe informado pelo provedor: {providerSetup.notes.join(' · ')}</div>
                              ) : null}
                            </div>
                          )}
                          <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem', flexWrap: 'wrap' }}>
                            <button type="button" className="btn-small" disabled={checkingSetup} onClick={() => void checkProviderSetup()}>
                              {checkingSetup ? 'Verificando...' : 'Verificar conta no Asaas'}
                            </button>
                          </div>
                          {/* Para o suporte: o Parish cadastra e atualiza isto sozinho na conta Asaas */}
                          <details style={{ marginTop: '0.6rem' }}>
                            <summary style={{ cursor: 'pointer', color: 'var(--parish-text-muted)' }}>Detalhes técnicos</summary>
                            <div style={{ wordBreak: 'break-all', marginTop: '0.4rem' }}>Endereço do aviso de pagamento: <code>{titheConfig.webhookUrl}</code></div>
                            <div style={{ wordBreak: 'break-all' }}>Código de segurança: <code>{titheConfig.providerWebhookToken ?? '—'}</code></div>
                            <button type="button" className="btn-small" style={{ marginTop: '0.5rem' }} disabled={rotatingToken} onClick={() => void rotateWebhookToken()}>
                              {rotatingToken ? 'Gerando...' : 'Gerar novo código de segurança'}
                            </button>
                          </details>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}

              {titheConfig && (
                <div style={{ marginTop: '1.4rem', borderTop: '1px solid #e2e8f0', paddingTop: '1rem' }}>
                  <h4 style={{ margin: '0 0 0.3rem', color: '#555', textTransform: 'uppercase', fontSize: '0.9rem' }}>
                    WhatsApp do dízimo
                  </h4>
                  <p style={{ fontSize: '0.85rem', color: '#666', margin: '0 0 0.8rem' }}>
                    Com o canal ligado, o fiel que ativar a opção no app recebe o Pix do mês pelo WhatsApp, responde <strong>PAGUEI</strong> para
                    avisar o pagamento e recebe o agradecimento quando a tesouraria confirma. O fiel precisa ter celular no cadastro; quem não
                    ativar no app continua só com o app.
                  </p>
                  {titheConfig.whatsappConfigured === false && (
                    <p style={{ fontSize: '0.85rem', color: '#b45309', fontWeight: 600, margin: '0 0 0.8rem' }}>
                      ⚠ O envio por WhatsApp ainda não está disponível no Parish. Você pode deixar ligado: começa a funcionar quando for liberado.
                    </p>
                  )}
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem' }}>
                    <input
                      type="checkbox"
                      checked={!!titheConfig.whatsappEnabled}
                      disabled={savingWhatsapp}
                      onChange={(e) => void toggleWhatsapp(e.target.checked)}
                    />
                    📲 WhatsApp do dízimo (Pix do mês por WhatsApp, PAGUEI e agradecimento)
                    {savingWhatsapp && <span style={{ fontSize: '0.8rem', color: '#888' }}>Salvando...</span>}
                  </label>
                </div>
              )}
            </div>
          )}

          <div className="filters" style={{ alignItems: 'center' }}>
            {selectedTargets.length > 0 && (
              <button
                className="btn-small success"
                disabled={busyIntent !== null}
                onClick={() => openConfirm(selectedTargets)}
              >
                ✓ Confirmar selecionados ({selectedTargets.length})
              </button>
            )}
            <select className="filter-select" aria-label="Situação do pagamento" value={onlineStatus} onChange={(e) => setOnlineStatus(e.target.value)}>
              <option value="DECLARED">Aguardando conferência</option>
              <option value="CREATED">Gerados (não informados)</option>
              <option value="CONFIRMED">Confirmados</option>
              <option value="CANCELLED">Cancelados / não localizados</option>
              <option value="ALL">Todos</option>
            </select>
            <MonthInput className="filter-input" aria-label="Mês de referência" placeholder="Mês (mm/aaaa)" value={onlineMonth} onChange={setOnlineMonth} />
            <div style={{ flex: '0 1 260px' }}>
              <CommunitySearchSelect
                value={onlineCommunity}
                onChange={(id) => setOnlineCommunity(id)}
                placeholder="Todas as comunidades"
                allOption
                searchPlaceholder="Buscar comunidade pelo nome ou cidade"
              />
            </div>
            <input
              type="search"
              className="filter-input"
              aria-label="Buscar pelo nome do fiel ou código do pagamento"
              placeholder="Nome do fiel ou código do pagamento"
              maxLength={80}
              value={onlineSearch}
              onChange={(e) => setOnlineSearch(e.target.value)}
            />
            {onlineFiltered && (
              <button type="button" className="btn-small" onClick={clearOnlineFilters}>Limpar filtros</button>
            )}
            <button className="btn-small" onClick={() => void fetchOnline()} disabled={onlineLoading}>↻ Atualizar</button>
          </div>

          {!onlineLoading && !onlineError && onlineIntents.length > 0 && (
            <p style={{ fontSize: '0.85rem', color: 'var(--parish-text-muted)', margin: '0 0 0.6rem' }} role="status">
              {onlineIntents.length >= MAX_INTENTS_LISTED
                ? `Mostrando os ${MAX_INTENTS_LISTED} pagamentos mais recentes — filtre por mês, comunidade ou nome para ver os demais.`
                : `${onlineIntents.length} ${plural(onlineIntents.length, 'pagamento', 'pagamentos')}`}
            </p>
          )}
          {onlineLoading && <LoadingState compact label="Carregando os pagamentos…" />}
          {!onlineLoading && onlineError && (
            <ErrorState title="Não foi possível carregar os pagamentos" message={onlineError} onRetry={() => void fetchIntents()} />
          )}
          {!onlineLoading && !onlineError && onlineIntents.length === 0 && (
            <p style={{ color: '#666' }}>
              {onlineFiltered
                ? 'Nenhum pagamento com esses filtros.'
                : onlineStatus === 'DECLARED'
                  ? 'Nenhum pagamento aguardando conferência.'
                  : 'Nada por aqui.'}
            </p>
          )}
          {!onlineLoading && !onlineError && onlineIntents.length > 0 && (
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        aria-label="Selecionar todos os pagamentos que podem ser confirmados em lote"
                        title="Selecionar todos os aguardando conferência manual (cobranças do provedor e divergências de valor ficam de fora)"
                        onChange={(e) => {
                          const next: Record<string, boolean> = {};
                          if (e.target.checked) onlineIntents.filter(canBatchConfirm).forEach((i) => { next[i.id] = true; });
                          setSelectedIds(next);
                        }}
                      />
                    </th>
                    <th>Ações</th>
                    <th>Fiel</th>
                    <th>Comunidade</th>
                    <th>Tipo</th>
                    <th>Referência</th>
                    <th>Valor</th>
                    <th>Código do pagamento</th>
                    <th>Informado em</th>
                    <th>Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {onlineIntents.map((intent) => (
                    <tr key={intent.id} style={isMismatch(intent) ? { background: '#fffbeb' } : undefined}>
                      <td>
                        {canBatchConfirm(intent) && (
                          <input
                            type="checkbox"
                            aria-label={`Selecionar pagamento de ${intent.member.fullName}`}
                            checked={!!selectedIds[intent.id]}
                            onChange={(e) => setSelectedIds({ ...selectedIds, [intent.id]: e.target.checked })}
                          />
                        )}
                      </td>
                      <td className="actions-cell">
                        {needsManualCheck(intent) && (
                          <>
                            <button className="btn-small success" disabled={busyIntent !== null} onClick={() => openConfirm([intent])}>Confirmar</button>
                            <button
                              className="btn-small"
                              disabled={busyIntent !== null}
                              title={isMismatch(intent) ? 'No provedor consta pago com outro valor; encerra sem lançar no Financeiro' : undefined}
                              onClick={() => void rejectIntent(intent)}
                            >
                              {isMismatch(intent) ? 'Encerrar sem lançar' : 'Não localizado'}
                            </button>
                          </>
                        )}
                        {canSyncProvider(intent) && (
                          <button
                            className="btn-small"
                            disabled={busyIntent !== null}
                            title={
                              intent.status === 'CONFIRMED'
                                ? 'Consulta o provedor para ver se houve estorno ou contestação no cartão; se houver, a contribuição é revertida'
                                : 'A confirmação é automática; consulte se estiver demorando'
                            }
                            onClick={() => void syncIntent(intent)}
                          >
                            {busyIntent === intent.id ? 'Consultando...' : intent.status === 'CONFIRMED' ? 'Verificar estorno' : 'Consultar provedor'}
                          </button>
                        )}
                        {/* Reabrir: a regra vem do backend (canReopen), sem condição local extra */}
                        {intent.canReopen && (
                          <button
                            className="btn-small"
                            disabled={busyIntent !== null}
                            title={
                              !isOpenIntent(intent)
                                ? undefined
                                : intent.providerStatus === 'provider_changed'
                                  ? 'Cobrança do provedor anterior, que não pode mais ser consultada; libera a confirmação manual com o valor do extrato'
                                  : 'O provedor informa que não recebeu; libera a confirmação manual com o valor do extrato'
                            }
                            onClick={() => void reopenIntent(intent)}
                          >
                            {isOpenIntent(intent) ? 'Conferir à mão' : 'Reabrir'}
                          </button>
                        )}
                        {intent.method === 'MANUAL' && intent.status === 'CONFIRMED' && canConfigureTithe && (
                          <button
                            type="button"
                            className="btn-small danger"
                            disabled={busyIntent !== null}
                            title="Registro presencial: cancela a contribuição e tira a receita do Financeiro"
                            onClick={() => void undoPresential(intent)}
                          >
                            {busyIntent === intent.id ? 'Desfazendo…' : 'Desfazer'}
                          </button>
                        )}
                        {intent.status === 'CONFIRMED' && intent.member.id && (
                          <button aria-label="Baixar comprovante" title="Baixar comprovante" className="btn-small" onClick={() => downloadBlob(`/tithe/intents/${intent.id}/receipt.pdf`, 'comprovante.pdf')}>🧾</button>
                        )}
                      </td>
                      <td>
                        {intent.member.fullName}
                        {intent.contestNote && <div style={{ fontSize: '0.78rem', color: '#b45309' }}>💬 Contestação: {intent.contestNote}</div>}
                      </td>
                      <td>{intent.member.community ?? '—'}</td>
                      <td>{intent.kind === 'TITHE' ? 'Dízimo' : 'Oferta'}</td>
                      <td>{monthLabel(intent.referenceMonth)}</td>
                      <td>
                        {formatBRL(intent.amount)}
                        {intent.amountPaid != null && intent.amountPaid !== intent.amount && (
                          <div style={{ fontSize: '0.78rem', color: '#666' }}>pago {formatBRL(intent.amountPaid)}</div>
                        )}
                        {!!intent.refundedAmount && intent.refundedAmount > 0 && (
                          <div style={{ fontSize: '0.78rem', color: '#b45309' }}>estornado {formatBRL(intent.refundedAmount)}</div>
                        )}
                        {intent.chargedAmount != null && Math.round(intent.chargedAmount * 100) !== Math.round(intent.amount * 100) && (
                          <div style={{ fontSize: '0.78rem', color: '#666' }}>
                            cobrado {formatBRL(intent.chargedAmount)} (taxa {formatBRL(intent.feeAmount ?? Math.max(0, intent.chargedAmount - intent.amount))})
                          </div>
                        )}
                      </td>
                      <td>
                        <code>{intent.txid}</code>
                        {intent.paymentMethod && intent.paymentMethod !== 'PIX' && (
                          <div style={{ fontSize: '0.72rem', color: '#555' }}>
                            {contributionMethodLabel(intent.paymentMethod)}
                            {/* Oferta anônima (sem fiel) não tem página de cobrança para reabrir */}
                            {intent.paymentUrl && intent.member.id && isOpenIntent(intent) ? (
                              <>
                                {' · '}
                                <a href={intent.paymentUrl} target="_blank" rel="noreferrer">abrir cobrança</a>
                              </>
                            ) : null}
                          </div>
                        )}
                        {intent.method === 'GATEWAY' && (
                          <div style={{ fontSize: '0.72rem', color: intent.providerStatus === 'mismatch' || intent.providerStatus === 'provider_changed' ? '#b45309' : '#0f6e56' }}>
                            via provedor
                            {providerStatusLabel(intent.providerStatus) ? ` · ${providerStatusLabel(intent.providerStatus)}` : ''}
                            {intent.providerRef ? <span style={{ color: '#888' }}> · ref. {intent.providerRef}</span> : null}
                          </div>
                        )}
                      </td>
                      <td>{intent.declaredAt ? new Date(intent.declaredAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'}</td>
                      <td>
                        <span className={`status-badge ${INTENT_STATUS[intent.status]?.color ?? 'gray'}`}>{INTENT_STATUS[intent.status]?.label ?? intent.status}</span>
                        {intent.note && intent.status === 'CANCELLED' ? <div style={{ fontSize: '0.75rem', color: '#888' }}>{intent.note}</div> : null}
                        {isMismatch(intent) && intent.note ? (
                          <div style={{ fontSize: '0.75rem', color: '#b45309', fontWeight: 600 }}>⚠ Provedor informou: {intent.note}</div>
                        ) : null}
                        {isOpenIntent(intent) && providerNotReceived(intent) ? (
                          <div style={{ fontSize: '0.75rem', color: '#b45309', fontWeight: 600 }}>⚠ O provedor informa que não recebeu</div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h4 style={{ color: '#555', textTransform: 'uppercase', fontSize: '0.9rem', marginTop: '1.6rem' }}>Relatório do mês por comunidade</h4>
          <div className="filters" style={{ alignItems: 'center' }}>
            <MonthInput className="filter-input" aria-label="Mês do relatório" value={reportMonth} onChange={(value) => setReportMonth(value)} />
            <div style={{ flex: '0 1 260px' }}>
              <CommunitySearchSelect
                value={reportCommunity}
                onChange={(id) => setReportCommunity(id)}
                placeholder="Todas as comunidades"
                allOption
                searchPlaceholder="Buscar comunidade pelo nome ou cidade"
              />
            </div>
            <button className="btn-small" onClick={() => void loadReport()}>Gerar</button>
            <button className="btn-small" onClick={() => downloadBlob('/tithe/report.csv', `dizimo-${reportMonth}.csv`, { referenceMonth: reportMonth, ...(reportCommunity ? { communityId: reportCommunity } : {}) })}>⬇ CSV</button>
          </div>
          {report && (
            <div className="table-container">
              <table className="data-table">
                <thead><tr><th>Comunidade</th><th>Tipo</th><th>Forma de pagamento</th><th>Quantidade</th><th>Total</th></tr></thead>
                <tbody>
                  {report.rows.map((r) => (
                    <tr key={`${r.communityId}-${r.kind}-${r.method}`}><td>{r.community}</td><td>{r.kind}</td><td>{reportMethodLabel(r.method)}</td><td>{r.count}</td><td>{formatBRL(r.total)}</td></tr>
                  ))}
                  <tr><td colSpan={3}><strong>Total de {monthLabel(report.referenceMonth)}</strong></td><td><strong>{report.totals.count}</strong></td><td><strong>{formatBRL(report.totals.total)}</strong></td></tr>
                </tbody>
              </table>
            </div>
          )}

          <h4 style={{ color: '#555', textTransform: 'uppercase', fontSize: '0.9rem', marginTop: '1.6rem' }}>Extrato anual do dizimista</h4>
          <div className="filters" style={{ alignItems: 'center' }}>
            <select className="filter-select" aria-label="Dizimista do extrato" value={statementMember} onChange={(e) => setStatementMember(e.target.value)}>
              <option value="">Escolha o dizimista...</option>
              {tithers.map((t) => (
                <option key={t.id} value={t.member?.id ?? t.memberId ?? ''}>{t.member?.fullName ?? t.memberId ?? '—'}</option>
              ))}
            </select>
            <input type="number" className="filter-input" aria-label="Ano do extrato" style={{ flex: '0 0 120px', minWidth: 0 }} value={statementYear} onChange={(e) => setStatementYear(e.target.value)} />
            <button className="btn-small" disabled={!statementMember} onClick={() => downloadBlob(`/tithe/tithers/${statementMember}/statement.pdf`, `extrato-${statementYear}.pdf`, { year: statementYear })}>🖨 Extrato (PDF)</button>
          </div>

          {providerPwdModal && (
            <div className="module-modal-overlay" {...providerPwdDialog.overlayProps}>
              <div className="module-modal" {...providerPwdDialog.dialogProps} style={{ maxWidth: 440 }}>
                <ModalCloseButton onClick={closePwdModals} />
                <h2 {...providerPwdDialog.titleProps}>🔐 Confirmar provedor de pagamento</h2>
                <p style={{ fontSize: '0.88rem', color: '#666' }}>
                  Trocar o provedor, o ambiente ou a chave de API muda para onde o dinheiro do dízimo vai. Trocar provedor ou
                  ambiente encerra as cobranças e dízimos automáticos em aberto no provedor anterior. Confirme com a sua senha atual.
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!pwd.trim()) {
                      notify.error('Informe sua senha atual');
                      return;
                    }
                    void submitProvider(pwd);
                  }}
                >
                  <div className="form-group">
                    <label htmlFor="provider-pwd-input">Senha atual</label>
                    <input id="provider-pwd-input" type="password" autoComplete="current-password" autoFocus value={pwd} onChange={(e) => setPwd(e.target.value)} />
                  </div>
                  <div className="modal-actions ui-modal-footer">
                    <button type="button" className="btn-cancel" onClick={closePwdModals}>Cancelar</button>
                    <button type="submit" className="btn-submit" disabled={savingProvider}>{savingProvider ? 'Salvando...' : 'Confirmar e salvar'}</button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {pwdModal && (
            <div className="module-modal-overlay" {...pixPwdDialog.overlayProps}>
              <div className="module-modal" {...pixPwdDialog.dialogProps} style={{ maxWidth: 440 }}>
                <ModalCloseButton onClick={closePwdModals} />
                <h2 {...pixPwdDialog.titleProps}>🔐 Confirmar troca da chave Pix</h2>
                <p style={{ fontSize: '0.88rem', color: '#666' }}>
                  Você está alterando a chave Pix da paróquia. Os Pix ainda não informados serão cancelados e os outros
                  administradores serão avisados. Confirme com a sua senha atual.
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!pwd.trim()) {
                      notify.error('Informe sua senha atual');
                      return;
                    }
                    void submitConfig(pwd);
                  }}
                >
                  <div className="form-group">
                    <label htmlFor="pix-pwd-input">Senha atual</label>
                    <input id="pix-pwd-input" type="password" autoComplete="current-password" autoFocus value={pwd} onChange={(e) => setPwd(e.target.value)} />
                  </div>
                  <div className="modal-actions ui-modal-footer">
                    <button type="button" className="btn-cancel" onClick={closePwdModals}>Cancelar</button>
                    <button type="submit" className="btn-submit" disabled={savingConfig}>{savingConfig ? 'Salvando...' : 'Confirmar e salvar'}</button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {confirmTargets && (
            <div className="module-modal-overlay" {...confirmDialog.overlayProps}>
              <div className="module-modal" {...confirmDialog.dialogProps} style={{ maxWidth: 520 }}>
                <ModalCloseButton onClick={closeConfirmModal} />
                <h2 {...confirmDialog.titleProps}>{confirmTargets.length === 1 ? 'Confirmar pagamento' : `Confirmar ${confirmTargets.length} pagamentos`}</h2>
                <p style={{ fontSize: '0.85rem', color: '#666' }}>
                  {confirmTargets.length === 1
                    ? `${confirmTargets[0].member.fullName} · ${methodName(confirmTargets[0])} · ${formatBRL(confirmTargets[0].amount)} · código ${confirmTargets[0].txid}`
                    : 'A mesma data vale para todos; valor pago e mês só podem ser ajustados um a um.'}
                </p>
                {confirmTargets.length === 1 && isMismatch(confirmTargets[0]) && confirmTargets[0].note ? (
                  <p style={{ fontSize: '0.85rem', color: '#b45309', fontWeight: 600 }}>
                    ⚠ Provedor informou: {confirmTargets[0].note} — confira o valor que caiu antes de lançar.
                  </p>
                ) : null}
                {confirmTargets.length === 1 && providerNotReceived(confirmTargets[0]) ? (
                  <p style={{ fontSize: '0.85rem', color: '#b45309', fontWeight: 600 }}>
                    ⚠ O provedor informa que não recebeu este pagamento (a cobrança expirou ou foi apagada lá). Confirme só se o valor caiu
                    na conta por fora do provedor, e informe o valor exato do extrato.
                  </p>
                ) : null}
                <form onSubmit={submitConfirm}>
                  <div className="form-row">
                    <div className="form-group">
                      <label htmlFor="confirm-date">Data em que caiu no extrato *</label>
                      <DateInput id="confirm-date" required value={confirmForm.date} onChange={(value) => setConfirmForm({ ...confirmForm, date: value })} />
                    </div>
                    <div className="form-group">
                      <label htmlFor="confirm-receipt">Nº no extrato (opcional)</label>
                      <input id="confirm-receipt" type="text" value={confirmForm.receiptNumber} onChange={(e) => setConfirmForm({ ...confirmForm, receiptNumber: e.target.value })} />
                    </div>
                  </div>
                  {confirmTargets.length === 1 && (
                    <div className="form-row">
                      <div className="form-group">
                        <label htmlFor="confirm-amount">Valor que caiu (R$){isProviderCharge(confirmTargets[0]) ? ' *' : ''}</label>
                        <input
                          id="confirm-amount"
                          type="number"
                          step="0.01"
                          min="1"
                          required={isProviderCharge(confirmTargets[0])}
                          value={confirmForm.amountPaid}
                          onChange={(e) => setConfirmForm({ ...confirmForm, amountPaid: e.target.value })}
                        />
                      </div>
                      <div className="form-group">
                        <label htmlFor="confirm-month">Mês de referência</label>
                        <MonthInput id="confirm-month" value={confirmForm.referenceMonth} onChange={(value) => setConfirmForm({ ...confirmForm, referenceMonth: value })} />
                      </div>
                    </div>
                  )}
                  <div className="modal-actions ui-modal-footer">
                    <button type="button" className="btn-cancel" onClick={closeConfirmModal}>Cancelar</button>
                    <button type="submit" className="btn-submit" disabled={busyIntent !== null}>{busyIntent ? 'Confirmando...' : 'Confirmar e lançar'}</button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'campaigns' && (
        <>
          {canConfigureTithe && !user?.parishId && (
            <div className="filters" style={{ marginBottom: '1rem' }}>
              <ParishPicker ariaLabel="Paróquia" value={configParishId} selected={configParish} onChange={chooseConfigParish} />
            </div>
          )}
          <CampaignsTab
            communities={communities}
            parishIdParam={configParishId}
            parishReady={!!(configParishId || user?.parishId)}
            userRole={user?.role ?? ''}
            userCommunityId={user?.communityId}
            onDataChanged={fetchFinance}
          />
        </>
      )}

      {tab === 'statements' && (
        <>
          {canConfigureTithe && !user?.parishId && (
            <div className="filters" style={{ marginBottom: '1rem' }}>
              <ParishPicker ariaLabel="Paróquia" value={configParishId} selected={configParish} onChange={chooseConfigParish} />
            </div>
          )}
          <StatementsTab
            communities={communities}
            parishIdParam={configParishId}
            parishReady={!!(configParishId || user?.parishId)}
            userRole={user?.role ?? ''}
            userCommunityId={user?.communityId}
          />
        </>
      )}

      {tab === 'retention' && (
        <>
          {canConfigureTithe && !user?.parishId && (
            <div className="filters" style={{ marginBottom: '1rem' }}>
              <ParishPicker ariaLabel="Paróquia" value={configParishId} selected={configParish} onChange={chooseConfigParish} />
            </div>
          )}
          <RetentionTab
            communities={communities}
            parishIdParam={configParishId}
            parishReady={!!(configParishId || user?.parishId)}
            wideScope={canConfigureTithe && !user?.parishId}
            userRole={user?.role ?? ''}
            userCommunityId={user?.communityId}
          />
        </>
      )}

      {tab === 'guests' && canConfigureTithe && (
        <>
          {!user?.parishId && (
            <div className="filters" style={{ marginBottom: '1rem' }}>
              <ParishPicker ariaLabel="Paróquia" value={configParishId} selected={configParish} onChange={chooseConfigParish} />
            </div>
          )}
          <GuestsTab parishId={configParishId || user?.parishId || ''} onDataChanged={fetchFinance} />
        </>
      )}

      {tab === 'presential' && (
        <PresentialTab parishIdParam={configParishId} onDataChanged={fetchFinance} />
      )}

      {tab === 'tithe' && titheError && (
        <ErrorState title="Não foi possível carregar o dízimo" message={titheError} onRetry={() => void fetchTithe()} />
      )}

      {tab === 'tithe' && !titheError && (
        <>
          <div className="summary-cards">
            <div className="summary-card"><div className="label">Dizimistas cadastrados</div><div className="value">{tithers.length}</div></div>
            <div className="summary-card"><div className="label">Contribuições em {monthLabel(referenceMonth)}</div><div className="value">{contributions.length}</div></div>
            <div className="summary-card"><div className="label">Total do mês</div><div className="value positive">{formatBRL(monthTotal)}</div></div>
          </div>

          <div className="filters">
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#555' }}>
              Mês de referência:
              <MonthInput className="filter-input" value={referenceMonth} onChange={(value) => setReferenceMonth(value)} />
            </label>
          </div>

          <div className="detail-section" style={{ marginBottom: '1.5rem' }}>
            <h4 style={{ color: '#555', textTransform: 'uppercase', fontSize: '0.9rem' }}>Contribuições de {monthLabel(referenceMonth)}</h4>
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr><th>Dizimista</th><th>Valor</th><th>Forma</th><th>Data</th><th style={STICKY_ACTIONS_HEAD}>Ações</th></tr>
                </thead>
                <tbody>
                  {contributions.map((c) => (
                    <tr key={c.contributionId}>
                      <td><strong>{c.member.name}</strong></td>
                      <td>{formatBRL(c.amount)}</td>
                      <td>{contributionMethodLabel(c.method)}</td>
                      <td>{formatDate(c.date)}</td>
                      <td style={STICKY_ACTIONS_CELL}>
                        {c.fromIntent ? (
                          <button
                            type="button"
                            className="ui-link-button"
                            title="Veio do Dízimo online. Registro presencial: use “Desfazer” lá. Pix ou cartão pelo app já confirmado não se desfaz pelo painel; para corrigir, fale com o suporte."
                            aria-label={`Ver no Dízimo online a contribuição de ${formatBRL(c.amount)} de ${c.member.name}`}
                            onClick={() => openConfirmedOnline(c.member.name)}
                          >
                            Ver no Dízimo online
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn-small"
                            disabled={reversingId !== null}
                            title="Lançada à mão: o estorno tira a contribuição do histórico do dizimista e lança a saída no Financeiro"
                            aria-label={`Estornar contribuição de ${formatBRL(c.amount)} de ${c.member.name}`}
                            onClick={() => void reverseContribution(c)}
                          >
                            {reversingId === c.contributionId ? 'Estornando…' : 'Estornar'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {contributions.length === 0 && <div className="empty-state">Nenhuma contribuição lançada neste mês.</div>}
            </div>
          </div>

          <div className="detail-section">
            <h4 style={{ color: '#555', textTransform: 'uppercase', fontSize: '0.9rem' }}>Dizimistas</h4>
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr><th>Nome</th><th>Registro/Envelope</th><th>Situação</th><th>Contribuições</th></tr>
                </thead>
                <tbody>
                  {tithers.map((tither) => (
                    <tr key={tither.id}>
                      <td><strong>{tither.member.fullName}</strong></td>
                      <td>{tither.registrationNumber || '—'}</td>
                      <td>
                        {tither.status === 'ACTIVE'
                          ? <span className="status-badge green">Ativo</span>
                          : <span className="status-badge gray">Inativo</span>}
                      </td>
                      <td>{tither._count?.contributions ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {tithers.length === 0 && <div className="empty-state">Nenhum dizimista cadastrado.</div>}
            </div>
          </div>
        </>
      )}

      {showTxModal && (
        <div className="module-modal-overlay" {...txDialog.overlayProps}>
          <div className="module-modal" {...txDialog.dialogProps}>
            <ModalCloseButton onClick={closeTxModal} />
            <h2 {...txDialog.titleProps}>Novo lançamento</h2>
            <form onSubmit={handleCreateTransaction}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="tx-type">Tipo *</label>
                  <select id="tx-type" value={txForm.type} onChange={(e) => setTxForm({ ...txForm, type: e.target.value })}>
                    <option value="INCOME">Receita</option>
                    <option value="EXPENSE">Despesa</option>
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="tx-amount">Valor (R$) *</label>
                  <input id="tx-amount" type="number" step="0.01" min="0.01" required value={txForm.amount} onChange={(e) => setTxForm({ ...txForm, amount: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="tx-category">Categoria *</label>
                  <input id="tx-category" type="text" required placeholder="Ex.: Coleta, Festa, Energia" value={txForm.category} onChange={(e) => setTxForm({ ...txForm, category: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="tx-date">Data *</label>
                  <DateInput id="tx-date" required value={txForm.date} onChange={(value) => setTxForm({ ...txForm, date: value })} />
                </div>
              </div>
              {needsParishForTx && (
                <div className="form-group">
                  <label htmlFor="tx-parish">Paróquia {txForm.communityId ? '' : '*'}</label>
                  <ParishPicker id="tx-parish" value={configParishId} selected={configParish} onChange={chooseConfigParish} />
                  <small style={{ color: '#888' }}>Lançamento sem comunidade entra na paróquia escolhida</small>
                </div>
              )}
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="tx-community">{canConfigureTithe ? 'Comunidade (opcional)' : 'Comunidade *'}</label>
                  <select id="tx-community" required={!canConfigureTithe} value={txForm.communityId} onChange={(e) => setTxForm({ ...txForm, communityId: e.target.value })}>
                    {canConfigureTithe ? <option value="">Paróquia</option> : <option value="" disabled>Escolha a comunidade...</option>}
                    {communities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="tx-cost-center">Centro de custo (opcional)</label>
                  <input
                    id="tx-cost-center"
                    type="text"
                    list="tx-cost-center-options"
                    maxLength={60}
                    autoComplete="off"
                    placeholder="Ex.: Pastoral, Manutenção, Secretaria"
                    value={txForm.costCenter}
                    onChange={(e) => setTxForm({ ...txForm, costCenter: e.target.value })}
                  />
                  <datalist id="tx-cost-center-options">
                    {costCenters.map((name) => <option key={name} value={name} />)}
                  </datalist>
                  <small style={{ color: '#888' }}>Agrupa receitas e despesas no balancete mensal</small>
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="tx-description">Descrição</label>
                <input id="tx-description" type="text" value={txForm.description} onChange={(e) => setTxForm({ ...txForm, description: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeTxModal}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={txSubmit.busy} busyLabel="Registrando…">Registrar</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showTitherModal && (
        <div className="module-modal-overlay" {...titherDialog.overlayProps}>
          <div className="module-modal" {...titherDialog.dialogProps}>
            <ModalCloseButton onClick={closeTitherModal} />
            <h2 {...titherDialog.titleProps}>Cadastrar dizimista</h2>
            <form onSubmit={handleRegisterTither}>
              <div className="form-group">
                <label>Membro *</label>
                <MemberPickerSelect
                  serverSearch
                  localOptions={[]}
                  value={titherForm.memberId}
                  onChange={(memberId) => setTitherForm({ ...titherForm, memberId })}
                  placeholder="Escolha o membro"
                />
              </div>
              <div className="form-group">
                <label htmlFor="tither-registration">Nº de registro / envelope</label>
                <input id="tither-registration" type="text" value={titherForm.registrationNumber} onChange={(e) => setTitherForm({ ...titherForm, registrationNumber: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeTitherModal}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={titherSubmit.busy} busyLabel="Cadastrando…">Cadastrar</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showContributionModal && (
        <div className="module-modal-overlay" {...contributionDialog.overlayProps}>
          <div className="module-modal" {...contributionDialog.dialogProps}>
            <ModalCloseButton onClick={closeContributionModal} />
            <h2 {...contributionDialog.titleProps}>Lançar contribuição</h2>
            <div className="privacy-note" style={{ marginBottom: '1rem' }}>
              Atendendo o fiel no balcão? Use o <strong>Registro presencial</strong>: busca por nome, nº de dizimista, CPF ou telefone,
              comprovante em PDF e opção de desfazer em até 24 h.{' '}
              <button
                type="button"
                className="btn-small"
                style={{ marginLeft: '0.4rem' }}
                onClick={() => {
                  closeContributionModal();
                  setTab('presential');
                }}
              >
                Ir para o Registro presencial
              </button>
            </div>
            <form onSubmit={handleAddContribution}>
              <div className="form-group">
                <label htmlFor="contribution-tither">Dizimista *</label>
                <select id="contribution-tither" required value={contributionForm.titherId} onChange={(e) => setContributionForm({ ...contributionForm, titherId: e.target.value })}>
                  <option value="">Selecione</option>
                  {tithers.map((t) => <option key={t.id} value={t.id}>{t.member.fullName}{t.registrationNumber ? ` (${t.registrationNumber})` : ''}</option>)}
                </select>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="contribution-amount">Valor (R$) *</label>
                  <input id="contribution-amount" type="number" step="0.01" min="0.01" required value={contributionForm.amount} onChange={(e) => setContributionForm({ ...contributionForm, amount: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="contribution-date">Data *</label>
                  <DateInput id="contribution-date" required value={contributionForm.date} onChange={(value) => setContributionForm({ ...contributionForm, date: value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="contribution-month">Mês de referência *</label>
                  <MonthInput id="contribution-month" required value={contributionForm.referenceMonth} onChange={(value) => setContributionForm({ ...contributionForm, referenceMonth: value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="contribution-method">Forma de pagamento *</label>
                  <select id="contribution-method" value={contributionForm.method} onChange={(e) => setContributionForm({ ...contributionForm, method: e.target.value })}>
                    {METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="contribution-receipt">Nº do recibo (opcional)</label>
                <input id="contribution-receipt" type="text" value={contributionForm.receiptNumber} onChange={(e) => setContributionForm({ ...contributionForm, receiptNumber: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeContributionModal}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={contributionSubmit.busy} busyLabel="Lançando…">Lançar</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default FinancePage;
