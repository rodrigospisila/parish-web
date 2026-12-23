import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import TitleIcon from '../components/TitleIcon';
import SearchSelect from '../components/SearchSelect';
import { ModalCloseButton, useDialog } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import api, { getErrorMessage } from '../services/api';
import { track, trackOnce } from '../services/analytics';
import { notify } from '../services/notification.service';
import { maskBrPhone, phoneForApi, whatsappNumber } from '../utils/phone';
import { displayEmail } from '../utils/displayEmail';
import { roleLabel } from '../utils/auditLabels';
import { isPagedResponse, useDebouncedValue } from '../utils/useDebouncedValue';
import type { AccessRule } from '../components/accessRules';
import { PlanBadge, brl, dataBR, diasAte, num, UFS } from './platform/platformShared';
import { canOfferTrial, usePlanTrial } from '../hooks/usePlanTrial';
import { reloadPlanEntitlements, usePlanEntitlements } from '../hooks/usePlanEntitlements';
import { MY_PLAN_PRICES_ANCHOR, PLAN_FEATURES_PATH, planFeaturePath } from '../services/planErrors';
import { FEATURE_CATALOG, FREE_PLAN_FAITHFUL_ITEMS, FREE_PLAN_ITEMS, TRIAL_DAYS } from './plan/featureCatalog';
import { TrialConfirmDialog } from './plan/PlanCta';
import { SUPPORT_EMAIL, supportMailto, supportWhatsappUrl } from './public/LandingSupport';
import { limiteMembros } from './public/PricingSection';
import {
  ACCOUNT_STATUS_LABEL,
  ACCOUNT_STATUS_TONE,
  BILLING_TYPE_LABEL,
  type BillingAccount,
  type BillingAccountStatus,
  type BillingCycle,
  type BillingMe,
  accessEnd,
  isPaidExpired,
  isPilot,
  isValidDocument,
  maskCep,
  maskDocument,
  onlyDigits,
  parseBillingMe,
  paymentStatusLabel,
  suggestTier,
  summarizePlans,
  tierPrice,
} from './MyPlanPage.billing';
import './modules/ModulePages.css';
import './MyPlanPage.css';
import './plan/plan.css';

/**
 * "Meu plano" (saas-implantacao-07 / -03, eng-acessos-24): o plano de cada
 * comunidade da paróquia, as cobranças, os dados de faturamento e a
 * contratação online (fatura do Asaas da empresa — Pix, boleto ou cartão).
 * PARISH_ADMIN vê a própria paróquia; DIOCESAN/SYSTEM escolhem a paróquia.
 */

/** Regra de acesso da rota (usada no App.tsx e no menu). */
export const MY_PLAN_ACCESS: AccessRule = { roles: ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN'] };

/** "1 comunidade" / "3 comunidades" (selos da situação do plano). */
const comunidades = (n: number) => `${num(n)} ${n === 1 ? 'comunidade' : 'comunidades'}`;

interface ParishOption {
  id: string;
  name: string;
  city?: string | null;
  state?: string | null;
  diocese?: { name?: string | null } | null;
}

type AccountForm = {
  legalName: string;
  document: string;
  email: string;
  phone: string;
  responsibleName: string;
  municipalRegistration: string;
  zipCode: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
};

const EMPTY_FORM: AccountForm = {
  legalName: '',
  document: '',
  email: '',
  phone: '',
  responsibleName: '',
  municipalRegistration: '',
  zipCode: '',
  street: '',
  number: '',
  complement: '',
  neighborhood: '',
  city: '',
  state: '',
};

const formFromAccount = (a: BillingAccount | null): AccountForm =>
  a
    ? {
        legalName: a.legalName ?? '',
        document: maskDocument(a.document),
        email: a.email ?? '',
        phone: maskBrPhone(a.phone ?? ''),
        responsibleName: a.responsibleName ?? '',
        municipalRegistration: a.municipalRegistration ?? '',
        zipCode: maskCep(a.zipCode),
        street: a.street ?? '',
        number: a.number ?? '',
        complement: a.complement ?? '',
        neighborhood: a.neighborhood ?? '',
        city: a.city ?? '',
        state: a.state ?? '',
      }
    : EMPTY_FORM;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const CYCLE_LABEL: Record<BillingCycle, string> = { MONTHLY: 'mensal', YEARLY: 'anual' };

const MyPlanPage: React.FC = () => {
  const { user } = useAuth();
  const role = user?.role ?? '';
  const escolheParoquia = role === 'SYSTEM_ADMIN' || role === 'DIOCESAN_ADMIN';
  // Contratar, salvar dados e cancelar: PARISH_ADMIN da paróquia ou SYSTEM_ADMIN (diocese só consulta)
  const podeGerir = role === 'PARISH_ADMIN' || role === 'SYSTEM_ADMIN';
  const [searchParams, setSearchParams] = useSearchParams();
  const parishId = escolheParoquia ? searchParams.get('parish') ?? '' : user?.parishId ?? '';

  // ── Seletor de paróquia (DIOCESAN/SYSTEM): busca paginada no escopo ──
  const [busca, setBusca] = useState('');
  const buscaDebounced = useDebouncedValue(busca.trim(), 350);
  const [opcoes, setOpcoes] = useState<ParishOption[]>([]);
  const [escolhida, setEscolhida] = useState<ParishOption | null>(null);
  useEffect(() => {
    if (!escolheParoquia) return;
    let ativo = true;
    api
      .get('/parishes', { params: { page: 1, pageSize: 20, search: buscaDebounced || undefined } })
      .then(({ data }) => {
        if (!ativo) return;
        setOpcoes(isPagedResponse<ParishOption>(data) ? data.items : Array.isArray(data) ? data.slice(0, 200) : []);
      })
      .catch(() => ativo && setOpcoes([]));
    return () => {
      ativo = false;
    };
  }, [escolheParoquia, buscaDebounced]);
  const opcoesSelect = useMemo(() => {
    const list = [...opcoes];
    if (escolhida && !list.some((p) => p.id === escolhida.id)) list.unshift(escolhida);
    return list.map((p) => ({
      value: p.id,
      label: p.name,
      sublabel: [p.city && p.state ? `${p.city}/${p.state}` : p.city, p.diocese?.name].filter(Boolean).join(' · ') || undefined,
    }));
  }, [opcoes, escolhida]);

  // ── Dados do plano ──
  const [dados, setDados] = useState<BillingMe | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState('');

  const carregar = useCallback(async () => {
    if (!parishId) {
      setDados(null);
      return;
    }
    setCarregando(true);
    setErro('');
    try {
      const { data } = await api.get('/billing/me', { params: { parishId } });
      setDados(parseBillingMe(data));
      // O plano pode ter mudado (pagamento, ativação pela plataforma, teste pedido por outra
      // pessoa): o menu e as vitrines leem o /me/entitlements, que precisa vir junto
      reloadPlanEntitlements();
    } catch (e) {
      setDados(null);
      const status = axios.isAxiosError(e) ? e.response?.status : undefined;
      setErro(
        status === 404 && !(axios.isAxiosError(e) && typeof e.response?.data?.message === 'string' && !/^Cannot /.test(e.response.data.message))
          ? 'Esta função ainda não está no ar no servidor. Tente de novo mais tarde.'
          : getErrorMessage(e, 'Não foi possível carregar o plano da paróquia.'),
      );
    } finally {
      setCarregando(false);
    }
  }, [parishId]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => {
    trackOnce('web_billing');
  }, []);

  // ── Teste de 30 dias por pedido (contrato 5): uma vez por paróquia ──
  const { starting: iniciandoTeste, start: iniciarTeste } = usePlanTrial(parishId || null, { autoLoad: false });
  const [confirmarTeste, setConfirmarTeste] = useState(false);
  // Bloqueio por plano (PLAN_ENFORCEMENT): só no modo "on" existe plano grátis de fato.
  // Fora dele ("log"/"off") todos os recursos estão liberados — os textos dizem isso e o
  // teste NÃO é oferecido (clicar gastaria o teste único sem liberar nada).
  const { entitlements } = usePlanEntitlements();
  const periodoLivre = !!entitlements && entitlements.enforcement !== 'on';
  // Mesma regra das vitrines: o teste é pedido por quem administra a paróquia (a diocese só consulta)
  const testeDisponivel = canOfferTrial(entitlements?.enforcement, dados?.trial);
  const podePedirTeste = podeGerir && testeDisponivel;
  const resumo = useMemo(() => summarizePlans(dados?.communities ?? []), [dados]);
  // Mesmo corte do @media de MyPlanPage.css: no celular o comparativo (30 linhas) começa
  // recolhido para não empurrar a contratação para o fim da tela
  const ehCelular = useMemo(() => window.matchMedia('(max-width: 768px)').matches, []);
  const comecarTeste = async () => {
    if (podePedirTeste) await iniciarTeste();
    setConfirmarTeste(false);
    await carregar();
  };

  // ── Contratação: comunidades escolhidas, faixa por comunidade e ciclo ──
  const [ciclo, setCiclo] = useState<BillingCycle>('MONTHLY');
  const [selecao, setSelecao] = useState<Record<string, string>>({}); // communityId -> tierKey
  const contrataveis = useMemo(() => (dados?.communities ?? []).filter((c) => !isPilot(c)), [dados]);

  // Assinatura viva: o checkout ALTERA a assinatura e ela passa a cobrir exatamente as marcadas
  const assinaturaViva = !!dados?.billingAccount && ['PENDING', 'ACTIVE', 'PAST_DUE'].includes(String(dados.billingAccount.status ?? ''));

  // Paróquia e comunidades da última montagem da seleção. Recarregar (salvar o faturamento,
  // "Atualizar", pedir o teste) preserva o que a pessoa marcou; só a troca de paróquia e uma
  // contratação ou um cancelamento concluídos (que zeram isto) refazem a seleção do zero
  const baseSelecao = useRef<{ parishId: string; ids: Set<string> } | null>(null);

  useEffect(() => {
    // Ao montar: com assinatura viva, marca as comunidades que ela já cobre
    // (desmarcar = tirar da assinatura); sem assinatura, marca quem não tem plano pago
    if (!dados) return;
    const contaId = dados.billingAccount?.id ?? null;
    const viva = !!dados.billingAccount && ['PENDING', 'ACTIVE', 'PAST_DUE'].includes(String(dados.billingAccount.status ?? ''));
    const inicial: Record<string, string> = {};
    const ids = new Set<string>();
    for (const c of dados.communities) {
      if (isPilot(c)) continue;
      ids.add(c.id);
      const naAssinatura = !!contaId && c.plan?.billingAccountId === contaId;
      const st = c.plan?.status ?? 'FREE';
      if (viva ? naAssinatura : naAssinatura || st !== 'ACTIVE') {
        inicial[c.id] = suggestTier(dados.tiers, c.plan?.activeMembers, c.plan?.tierKey);
      }
    }
    const parish = dados.parish?.id ?? '';
    const base = baseSelecao.current;
    baseSelecao.current = { parishId: parish, ids };
    if (!parish || !base || base.parishId !== parish) {
      setSelecao(inicial);
      if (dados.billingAccount?.billingCycle === 'YEARLY') setCiclo('YEARLY');
      return;
    }
    // Mesma paróquia: mantém as escolhas; comunidade nova entra pela regra inicial; a que saiu da lista sai
    const faixas = new Set(dados.tiers.map((t) => t.key));
    setSelecao((prev) => {
      const next: Record<string, string> = {};
      for (const c of dados.communities) {
        if (!ids.has(c.id)) continue;
        if (!base.ids.has(c.id)) {
          if (inicial[c.id] !== undefined) next[c.id] = inicial[c.id];
        } else if (prev[c.id] !== undefined) {
          next[c.id] = faixas.has(prev[c.id]) ? prev[c.id] : suggestTier(dados.tiers, c.plan?.activeMembers, c.plan?.tierKey);
        }
      }
      return next;
    });
  }, [dados]);

  const tierByKey = useMemo(() => new Map((dados?.tiers ?? []).map((t) => [t.key, t])), [dados]);
  const itens = Object.entries(selecao).filter(([, k]) => !!k);
  const total = itens.reduce((acc, [, k]) => acc + (tierPrice(tierByKey.get(k), ciclo) ?? 0), 0);
  const algumSemPreco = itens.some(([, k]) => tierPrice(tierByKey.get(k), ciclo) === null);

  // Faixa recusada pelo servidor (400 TIER_TOO_SMALL): a frase fica na linha da comunidade
  const [faixaPequena, setFaixaPequena] = useState<{ communityId: string; message: string; activeMembers: number | null } | null>(null);
  const limparFaixaPequena = (communityId: string) => setFaixaPequena((f) => (f?.communityId === communityId ? null : f));

  const alternar = (communityId: string, activeMembers: number | null | undefined, tierKey: string | null | undefined) => {
    limparFaixaPequena(communityId);
    setSelecao((prev) => {
      const next = { ...prev };
      if (next[communityId] !== undefined) delete next[communityId];
      else next[communityId] = suggestTier(dados?.tiers ?? [], activeMembers, tierKey);
      return next;
    });
  };

  // ── Checkout ──
  const [contratando, setContratando] = useState(false);
  const [fatura, setFatura] = useState<{ invoiceUrl: string; valueCents: number | null; nextDueDate: string | null } | null>(null);
  const [indisponivel, setIndisponivel] = useState(false);
  // Assinatura alterada sem fatura nova: a frase fica no cartão (o aviso some em segundos)
  const [assinaturaAtualizada, setAssinaturaAtualizada] = useState('');
  useEffect(() => {
    setAssinaturaAtualizada('');
    setFaixaPequena(null);
  }, [parishId]);
  // Soube agora (503 ao contratar): o aviso aparece no topo do cartão "Comunidades", acima do botão clicado
  useEffect(() => {
    if (indisponivel) document.getElementById('myplan-indisponivel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [indisponivel]);

  const contratar = async () => {
    if (!dados || !parishId) return;
    if (!dados.billingAccount) {
      // O aviso fixo ao lado do botão explica; aqui só leva ao formulário (logo acima)
      document.getElementById('myplan-faturamento')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (itens.length === 0) {
      notify.warning('Escolha ao menos uma comunidade.');
      return;
    }
    setContratando(true);
    setFatura(null);
    setAssinaturaAtualizada('');
    setFaixaPequena(null);
    track('checkout_started');
    try {
      const { data } = await api.post('/billing/checkout', {
        parishId,
        cycle: ciclo,
        items: itens.map(([communityId, tierKey]) => ({ communityId, tierKey })),
      });
      const url = typeof data?.invoiceUrl === 'string' && /^https:\/\//i.test(data.invoiceUrl) ? data.invoiceUrl : '';
      const avisos: string[] = Array.isArray(data?.warnings) ? data.warnings.filter((w: unknown) => typeof w === 'string') : [];
      avisos.forEach((w) => notify.warning(w));
      if (!url) {
        // Alteração de assinatura sem cobrança em aberto: o novo valor vale na próxima fatura
        const mensagem =
          data?.created === false
            ? `Assinatura atualizada${typeof data?.valueCents === 'number' ? ` para ${brl(data.valueCents)}` : ''}. O novo valor vale a partir da próxima cobrança.`
            : 'Assinatura criada. A fatura aparece em "Cobranças" em instantes; atualize a página se não aparecer.';
        notify.success(mensagem);
        setAssinaturaAtualizada(mensagem);
      } else {
        setFatura({
          invoiceUrl: url,
          valueCents: typeof data?.valueCents === 'number' ? data.valueCents : null,
          nextDueDate: typeof data?.nextDueDate === 'string' ? data.nextDueDate : null,
        });
        // Abre em nova aba (o bloqueador de pop-up pode impedir: o link fica na tela)
        window.open(url, '_blank', 'noopener,noreferrer');
      }
      // A assinatura mudou: a seleção volta a mostrar o que ela cobre agora
      baseSelecao.current = null;
      void carregar();
    } catch (e) {
      const status = axios.isAxiosError(e) ? e.response?.status : undefined;
      const code = axios.isAxiosError(e) ? e.response?.data?.code : undefined;
      const corpo = axios.isAxiosError(e) ? e.response?.data : undefined;
      if (status === 503 && code === 'CHECKOUT_UNAVAILABLE') {
        setIndisponivel(true);
      } else if (status === 400 && code === 'TIER_TOO_SMALL' && typeof corpo?.communityId === 'string') {
        const message =
          typeof corpo.message === 'string' && corpo.message
            ? corpo.message
            : 'A faixa escolhida comporta menos membros do que a comunidade já tem. Escolha uma faixa maior.';
        setFaixaPequena({
          communityId: corpo.communityId,
          message,
          activeMembers: typeof corpo.activeMembers === 'number' ? corpo.activeMembers : null,
        });
        notify.error(message);
      } else {
        notify.error(getErrorMessage(e, 'Não foi possível criar a cobrança.'));
      }
    } finally {
      setContratando(false);
    }
  };

  // ── Dados de faturamento ──
  const [form, setForm] = useState<AccountForm>(EMPTY_FORM);
  const [editandoConta, setEditandoConta] = useState(false);
  const [salvandoConta, setSalvandoConta] = useState(false);
  const [erroConta, setErroConta] = useState('');
  useEffect(() => {
    // Sem conta ainda: começa com o nome, o CNPJ e a cidade da paróquia
    const p = dados?.parish;
    setForm(
      dados?.billingAccount
        ? formFromAccount(dados.billingAccount)
        : {
            ...EMPTY_FORM,
            legalName: p?.name ?? '',
            document: maskDocument(p?.cnpj ?? ''),
            city: p?.city ?? '',
            state: p?.state ?? '',
          },
    );
    setEditandoConta(!dados?.billingAccount);
    setErroConta('');
  }, [dados]);
  const setCampo = (k: keyof AccountForm, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const salvarConta = async (e: React.FormEvent) => {
    e.preventDefault();
    setErroConta('');
    if (form.legalName.trim().length < 3) return setErroConta('Informe a razão social ou o nome do responsável pelo pagamento.');
    if (!isValidDocument(form.document)) return setErroConta('CNPJ ou CPF inválido. Confira os números.');
    if (!EMAIL_RE.test(form.email.trim())) return setErroConta('Informe um e-mail válido para receber as faturas.');
    const cep = onlyDigits(form.zipCode);
    if (cep && cep.length !== 8) return setErroConta('O CEP tem 8 dígitos.');
    const opt = (v: string) => (v.trim() ? v.trim() : undefined);
    setSalvandoConta(true);
    try {
      await api.put('/billing/account', {
        parishId,
        legalName: form.legalName.trim(),
        document: onlyDigits(form.document),
        email: form.email.trim(),
        phone: phoneForApi(form.phone) || undefined,
        responsibleName: opt(form.responsibleName),
        municipalRegistration: opt(form.municipalRegistration),
        zipCode: cep || undefined,
        street: opt(form.street),
        number: opt(form.number),
        complement: opt(form.complement),
        neighborhood: opt(form.neighborhood),
        city: opt(form.city),
        state: form.state || undefined,
      });
      notify.success('Dados de faturamento salvos.');
      await carregar();
    } catch (err) {
      setErroConta(getErrorMessage(err, 'Não foi possível salvar os dados de faturamento.'));
    } finally {
      setSalvandoConta(false);
    }
  };

  // ── Cancelamento ──
  const [cancelarAberto, setCancelarAberto] = useState(false);
  const [entendi, setEntendi] = useState(false);
  const [cancelando, setCancelando] = useState(false);
  const [erroCancelar, setErroCancelar] = useState('');
  const conta = dados?.billingAccount ?? null;
  const contaStatus = (conta?.status ?? 'NONE') as BillingAccountStatus;
  const podeCancelar = !!conta && ['PENDING', 'ACTIVE', 'PAST_DUE'].includes(contaStatus);
  const fecharCancelar = () => {
    if (cancelando) return;
    setCancelarAberto(false);
    setEntendi(false);
    setErroCancelar('');
  };
  const dialogoCancelar = useDialog({ open: cancelarAberto, onClose: fecharCancelar, closeOnOverlay: !cancelando });

  const cancelar = async () => {
    setCancelando(true);
    setErroCancelar('');
    try {
      await api.post('/billing/cancel', { parishId });
      notify.success('Assinatura cancelada. Os planos seguem ativos até o fim do período já pago.');
      setCancelarAberto(false);
      setEntendi(false);
      baseSelecao.current = null;
      await carregar();
    } catch (e) {
      setErroCancelar(getErrorMessage(e, 'Não foi possível cancelar a assinatura.'));
    } finally {
      setCancelando(false);
    }
  };

  // ── Régua de cobrança: até quando vale o acesso pago e a fatura em aberto ──
  const pagas = (dados?.communities ?? []).filter(
    (c) => !isPilot(c) && !isPaidExpired(c) && (c.plan?.status === 'ACTIVE' || c.plan?.status === 'PAST_DUE'),
  );
  const fimsDoAcesso = pagas.map(accessEnd).filter((d): d is string => !!d).sort();
  const faturaEmAberto =
    (dados?.payments ?? [])
      .filter((pg) => ['PENDING', 'OVERDUE'].includes(String(pg.status).toUpperCase()) && !!pg.invoiceUrl && /^https:\/\//i.test(pg.invoiceUrl))
      .sort((a, b) => String(a.dueDate ?? '').localeCompare(String(b.dueDate ?? '')))[0] ?? null;

  const checkoutFechado = indisponivel || dados?.checkoutAvailable === false;
  // Contratação por e-mail ou WhatsApp (checkout fechado): o pedido já vai com as comunidades, faixas e o total simulado
  const nomesComunidades = new Map((dados?.communities ?? []).map((c) => [c.id, c.name]));
  const linhasPedido = itens.map(([communityId, tierKey]) => {
    const faixa = tierByKey.get(tierKey);
    return `- ${nomesComunidades.get(communityId) ?? communityId}: faixa ${faixa?.name ?? tierKey} (${brl(tierPrice(faixa, ciclo))})`;
  });
  const corpoPedido = [
    `Olá! Quero contratar o plano completo do Parish para a ${dados?.parish?.name ?? 'minha paróquia'}.`,
    ...(linhasPedido.length > 0
      ? ['', 'Comunidades:', ...linhasPedido, '', `Ciclo: ${CYCLE_LABEL[ciclo]}`, `Valor do pedido: ${algumSemPreco ? 'sob consulta' : brl(total)}`]
      : []),
  ].join('\n');
  const pedidoPorEmail = supportMailto(
    dados?.parish?.name ? `Contratar o plano completo — ${dados.parish.name}` : 'Contratar o plano completo',
    corpoPedido,
  );
  const whatsSuporte = supportWhatsappUrl(corpoPedido);

  // "Pedir contratação" (checkout fechado): o pedido fica registrado na plataforma (Leads)
  // com as comunidades, as faixas e o ciclo marcados — não depende de a pessoa escrever um e-mail
  const emailRetorno = displayEmail(user?.email);
  const celularRetorno = whatsappNumber(user?.phone) ? phoneForApi(user?.phone) : '';
  const [pedindo, setPedindo] = useState(false);
  const [pedidoEnviado, setPedidoEnviado] = useState(false);
  const [erroPedido, setErroPedido] = useState('');
  useEffect(() => {
    setPedidoEnviado(false);
    setErroPedido('');
  }, [parishId]);
  const pedirContratacao = async () => {
    const paroquia = dados?.parish;
    if (!paroquia || itens.length === 0 || pedindo) return;
    if (!emailRetorno && !celularRetorno) {
      setErroPedido('Sua conta não tem e-mail nem celular para o nosso retorno. Peça pelo e-mail ou pelo WhatsApp do aviso acima.');
      return;
    }
    setPedindo(true);
    setErroPedido('');
    try {
      await api.post('/public/leads', {
        name: (user?.name?.trim() || paroquia.name).slice(0, 120),
        email: emailRetorno || undefined,
        phone: celularRetorno || undefined,
        role: roleLabel(user?.role),
        parishId: paroquia.id,
        parishName: paroquia.name.slice(0, 160),
        city: paroquia.city ? paroquia.city.slice(0, 100) : undefined,
        state: paroquia.state && /^[A-Za-z]{2}$/.test(paroquia.state) ? paroquia.state : undefined,
        source: 'PLAN_REQUEST',
        message: corpoPedido.slice(0, 2000),
        consent: true,
      });
      setPedidoEnviado(true);
    } catch (e) {
      setErroPedido(getErrorMessage(e, 'Não foi possível enviar o pedido. Tente de novo ou peça pelo e-mail do aviso acima.'));
    } finally {
      setPedindo(false);
    }
  };

  // "Ver planos" (vitrines) chega com #myplan-faixas: rola até as faixas quando elas aparecem (uma vez por navegação)
  const location = useLocation();
  const rolouParaFaixas = useRef<string | null>(null);
  useEffect(() => {
    if (!dados || location.hash !== `#${MY_PLAN_PRICES_ANCHOR}` || rolouParaFaixas.current === location.key) return;
    const alvo = document.getElementById(MY_PLAN_PRICES_ANCHOR);
    if (!alvo) return;
    rolouParaFaixas.current = location.key;
    alvo.scrollIntoView({ block: 'start' });
    alvo.focus({ preventScroll: true });
  }, [dados, location.hash, location.key]);

  // Sem dados de faturamento eles são o 1º passo para contratar: o formulário vem antes das
  // comunidades; depois de salvos, voltam para o fim da página, depois das cobranças. Com a
  // contratação online fechada o pedido não depende deles, e o formulário fica no fim
  const faturamentoPrimeiro = !conta && podeGerir && !checkoutFechado;
  const secaoFaturamento = (
    <section className="myplan-card" id="myplan-faturamento" aria-labelledby="myplan-fat-titulo">
      <div className="myplan-card-topo">
        <h2 id="myplan-fat-titulo">Dados de faturamento</h2>
        {conta && !editandoConta && podeGerir && (
          <button type="button" className="btn-secondary" onClick={() => setEditandoConta(true)}>
            Editar
          </button>
        )}
      </div>
      {!conta && !podeGerir ? (
        <p className="myplan-meta">A paróquia ainda não informou os dados de faturamento.</p>
      ) : (conta && !editandoConta) || !podeGerir ? (
        <dl className="myplan-dl">
          <dt>Razão social / nome</dt>
          <dd>{conta?.legalName}</dd>
          <dt>CNPJ / CPF</dt>
          <dd>{maskDocument(conta?.document)}</dd>
          <dt>E-mail das faturas</dt>
          <dd>{conta?.email}</dd>
          {conta?.responsibleName && (
            <>
              <dt>Responsável</dt>
              <dd>{conta.responsibleName}</dd>
            </>
          )}
          {(conta?.city || conta?.street) && (
            <>
              <dt>Endereço</dt>
              <dd>
                {[conta?.street, conta?.number, conta?.complement, conta?.neighborhood].filter(Boolean).join(', ')}
                {conta?.city ? ` — ${conta.city}${conta.state ? `/${conta.state}` : ''}` : ''}
                {conta?.zipCode ? ` · CEP ${maskCep(conta.zipCode)}` : ''}
              </dd>
            </>
          )}
        </dl>
      ) : (
        <form className="myplan-form" onSubmit={salvarConta} noValidate>
          <p className="myplan-meta">
            {faturamentoPrimeiro && 'Primeiro passo para contratar. '}
            Quem paga é a paróquia. Use o CNPJ da paróquia (ou da mitra) e o e-mail que deve receber as faturas.
            {checkoutFechado && !conta && ' Você pode adiantar estes dados agora; eles serão usados quando a contratação online abrir.'}
          </p>
          <div className="myplan-grid">
            <label className="myplan-campo myplan-largo">
              <span>Razão social ou nome *</span>
              <input value={form.legalName} onChange={(e) => setCampo('legalName', e.target.value)} maxLength={150} />
            </label>
            <label className="myplan-campo">
              <span>CNPJ ou CPF *</span>
              <input
                inputMode="numeric"
                value={form.document}
                onChange={(e) => setCampo('document', maskDocument(e.target.value))}
                placeholder="00.000.000/0000-00"
              />
            </label>
            <label className="myplan-campo">
              <span>Inscrição municipal</span>
              <input value={form.municipalRegistration} onChange={(e) => setCampo('municipalRegistration', e.target.value)} maxLength={30} />
            </label>
            <label className="myplan-campo">
              <span>E-mail das faturas *</span>
              <input type="email" value={form.email} onChange={(e) => setCampo('email', e.target.value)} maxLength={160} />
            </label>
            <label className="myplan-campo">
              <span>Telefone</span>
              <input type="tel" value={form.phone} onChange={(e) => setCampo('phone', maskBrPhone(e.target.value))} placeholder="(42) 99999-8888" />
            </label>
            <label className="myplan-campo myplan-largo">
              <span>Responsável (nome)</span>
              <input value={form.responsibleName} onChange={(e) => setCampo('responsibleName', e.target.value)} maxLength={120} />
            </label>
            <label className="myplan-campo">
              <span>CEP</span>
              <input inputMode="numeric" value={form.zipCode} onChange={(e) => setCampo('zipCode', maskCep(e.target.value))} placeholder="00000-000" />
            </label>
            <label className="myplan-campo myplan-largo">
              <span>Rua</span>
              <input value={form.street} onChange={(e) => setCampo('street', e.target.value)} maxLength={150} />
            </label>
            <label className="myplan-campo">
              <span>Número</span>
              <input value={form.number} onChange={(e) => setCampo('number', e.target.value)} maxLength={20} />
            </label>
            <label className="myplan-campo">
              <span>Complemento</span>
              <input value={form.complement} onChange={(e) => setCampo('complement', e.target.value)} maxLength={80} />
            </label>
            <label className="myplan-campo">
              <span>Bairro</span>
              <input value={form.neighborhood} onChange={(e) => setCampo('neighborhood', e.target.value)} maxLength={80} />
            </label>
            <label className="myplan-campo">
              <span>Cidade</span>
              <input value={form.city} onChange={(e) => setCampo('city', e.target.value)} maxLength={80} />
            </label>
            <label className="myplan-campo">
              <span>UF</span>
              <select value={form.state} onChange={(e) => setCampo('state', e.target.value)}>
                <option value="">—</option>
                {UFS.map((uf) => (
                  <option key={uf} value={uf}>
                    {uf}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {erroConta && (
            <p className="myplan-erro" role="alert">
              {erroConta}
            </p>
          )}
          <div className="myplan-acoes">
            {conta && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setForm(formFromAccount(conta));
                  setEditandoConta(false);
                  setErroConta('');
                }}
                disabled={salvandoConta}
              >
                Cancelar
              </button>
            )}
            <button type="submit" className="btn-primary" disabled={salvandoConta}>
              {salvandoConta ? 'Salvando…' : 'Salvar dados de faturamento'}
            </button>
          </div>
        </form>
      )}
    </section>
  );

  return (
    <div className="module-page myplan-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}>
          <TitleIcon name="calice" />
          Meu plano
        </h1>
        <div className="header-actions">
          <button type="button" className="btn-secondary" onClick={() => void carregar()} disabled={carregando || !parishId}>
            {carregando ? 'Atualizando…' : 'Atualizar'}
          </button>
        </div>
      </div>

      {escolheParoquia && (
        <div className="myplan-seletor" role="group" aria-labelledby="myplan-paroquia-rotulo">
          <span className="myplan-rotulo" id="myplan-paroquia-rotulo">
            Paróquia
          </span>
          <SearchSelect
            options={opcoesSelect}
            value={parishId}
            onChange={(id) => {
              setEscolhida(opcoes.find((p) => p.id === id) ?? null);
              const next = new URLSearchParams(searchParams);
              if (id) next.set('parish', id);
              else next.delete('parish');
              setSearchParams(next, { replace: true });
            }}
            placeholder="Escolha a paróquia"
            searchPlaceholder="Buscar paróquia ou cidade..."
            onSearchChange={setBusca}
          />
        </div>
      )}

      {!parishId && (
        <p className="myplan-vazio">
          {escolheParoquia ? 'Escolha uma paróquia para ver os planos.' : 'Sua conta não está ligada a uma paróquia.'}
        </p>
      )}

      {erro && (
        <p className="myplan-erro" role="alert">
          {erro}{' '}
          <button type="button" className="myplan-link" onClick={() => void carregar()}>
            tentar de novo
          </button>
        </p>
      )}
      {carregando && !dados && parishId && <p className="myplan-vazio">Carregando…</p>}

      {dados && (
        <>
          {/* ── Seu plano hoje ── */}
          <section className="myplan-card" aria-labelledby="myplan-hoje">
            <div className="planv-status">
              <div className="planv-status__main">
                <h2 id="myplan-hoje" className="planv-status__title">
                  {periodoLivre
                    ? 'Todos os recursos liberados neste período'
                    : resumo.total === 0
                    ? 'Seu plano hoje'
                    : resumo.free + resumo.expired === resumo.total
                      ? resumo.expired > 0
                        ? 'Plano vencido'
                        : 'Plano grátis'
                      : resumo.free === 0 && resumo.trial === 0 && resumo.expired === 0
                        ? 'Plano completo'
                        : resumo.free === 0 && resumo.paid === 0 && resumo.pilot === 0 && resumo.expired === 0
                          ? `Teste do plano completo${resumo.trialEndsAt ? ` até ${dataBR(resumo.trialEndsAt)}` : ''}`
                          : 'Plano por comunidade'}
                </h2>
                {resumo.total > 0 && !periodoLivre && (
                  <ul className="planv-status__counts" aria-label="Situação das comunidades">
                    {resumo.free > 0 && <li className="planv-badge planv-badge--free">{comunidades(resumo.free)} no plano grátis</li>}
                    {resumo.trial > 0 && (
                      <li className="planv-badge planv-badge--plan">
                        {comunidades(resumo.trial)} em teste{resumo.trialEndsAt ? ` até ${dataBR(resumo.trialEndsAt)}` : ''}
                      </li>
                    )}
                    {resumo.paid > 0 && <li className="planv-badge planv-badge--on">{comunidades(resumo.paid)} com plano completo</li>}
                    {resumo.expired > 0 && <li className="planv-badge planv-badge--plan">{comunidades(resumo.expired)} com o plano vencido</li>}
                    {resumo.pilot > 0 && <li className="planv-badge planv-badge--on">{comunidades(resumo.pilot)} com acesso de piloto</li>}
                  </ul>
                )}
                <p className="planv-status__text">
                  {periodoLivre
                    ? 'Neste período, todos os recursos do Parish estão liberados para as comunidades desta paróquia, sem custo e sem precisar de teste. Quando os planos entrarem em vigor, continuam grátis o cadastro de membros, os horários de missa e confissão e a localização das comunidades; os demais recursos (escalas, catequese, pastorais, eventos, sacramentos, dízimo…) passam a fazer parte do plano completo, contratado por comunidade. Nenhum dado é apagado.'
                    : resumo.free > 0
                    ? 'No plano grátis a equipe cuida do cadastro de membros, dos horários de missa e confissão e da localização das comunidades. Os demais recursos fazem parte do plano completo, contratado por comunidade.'
                    : resumo.trial > 0
                      ? 'Durante o teste, todos os recursos ficam liberados. Quando ele terminar, as comunidades sem plano contratado voltam ao plano grátis — nenhum dado é apagado.'
                      : resumo.expired > 0
                        ? 'O período pago terminou e o prazo para pagar acabou: os recursos do plano completo estão suspensos até o pagamento. O cadastro de membros, os horários de missa e confissão e a localização continuam.'
                        : 'Todos os recursos do Parish estão liberados para as comunidades desta paróquia.'}
                </p>
                {resumo.expired > 0 && (resumo.free > 0 || resumo.trial > 0) && (
                  <p className="myplan-alerta">
                    {resumo.expired === 1 ? 'Uma comunidade está' : `${num(resumo.expired)} comunidades estão`} com o plano
                    vencido: os recursos do plano completo ficam suspensos até o pagamento. Nenhum dado é apagado.
                  </p>
                )}
                {dados.trial && !dados.trial.available && dados.trial.usedAt && resumo.trial === 0 && resumo.free > 0 && (
                  <p className="myplan-meta">
                    O teste de {TRIAL_DAYS} dias desta paróquia já foi usado (pedido em {dataBR(dados.trial.usedAt)}).
                  </p>
                )}
              </div>
              <div className="planv-status__aside">
                {podePedirTeste && (
                  <>
                    <button
                      type="button"
                      className="planv-btn planv-btn--primary"
                      onClick={() => setConfirmarTeste(true)}
                      disabled={iniciandoTeste}
                    >
                      Testar grátis por {TRIAL_DAYS} dias
                    </button>
                    <p className="planv-cta__hint">Sem cartão. Uma vez por paróquia; vale para todas as comunidades.</p>
                  </>
                )}
                {testeDisponivel && !podeGerir && (
                  <p className="planv-cta__hint">O teste de {TRIAL_DAYS} dias é pedido pela administração da paróquia.</p>
                )}
                <Link to={PLAN_FEATURES_PATH} className="planv-btn planv-btn--ghost">
                  Conhecer os recursos
                </Link>
              </div>
            </div>
          </section>

          {/* ── Faixas e preços (piloto não contrata: some quando todas as comunidades são do piloto) ── */}
          {dados.tiers.length > 0 && !(resumo.total > 0 && resumo.pilot === resumo.total) && (
            <section className="myplan-card" id={MY_PLAN_PRICES_ANCHOR} tabIndex={-1} aria-labelledby="myplan-faixas-titulo">
              <h2 id="myplan-faixas-titulo">Faixas e preços do plano completo</h2>
              <p className="myplan-meta">
                O preço é por comunidade e depende da quantidade de membros ativos. No pagamento anual, a paróquia paga 10
                meses.
              </p>
              <ul className="myplan-faixas">
                {dados.tiers.map((t) => {
                  const mensal = tierPrice(t, 'MONTHLY');
                  const anual = tierPrice(t, 'YEARLY');
                  return (
                    <li key={t.key}>
                      <strong className="myplan-faixa-nome">{t.name}</strong>
                      <span className="myplan-sub">{limiteMembros(t.maxMembers)}</span>
                      <span className="myplan-faixa-preco">{mensal === null ? 'Sob consulta' : `${brl(mensal)}/mês`}</span>
                      {anual !== null && <span className="myplan-sub">ou {brl(anual)}/ano</span>}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* ── Grátis × completo: aberto para quem ainda decide (no computador); recolhido para quem já tem plano ── */}
          <section className="myplan-card" aria-labelledby="myplan-comparativo">
            <details className="myplan-comparativo" open={!ehCelular && resumo.paid === 0 && resumo.pilot === 0 && !assinaturaViva}>
              <summary>
                <h2 id="myplan-comparativo">O que cada plano inclui</h2>
              </summary>
              <div className="planv-compare-wrap">
                <table className="planv-compare">
                  <caption>
                    {periodoLivre
                      ? 'Neste período tudo está liberado. A tabela mostra como fica quando os planos entrarem em vigor: o plano completo é contratado por comunidade. O fiel nunca paga.'
                      : 'O plano completo é contratado por comunidade. O fiel nunca paga.'}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Recurso</th>
                      <th scope="col" className="planv-compare__col">
                        Grátis
                      </th>
                      <th scope="col" className="planv-compare__col">
                        Completo
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="planv-compare__group">
                      <th scope="colgroup" colSpan={3}>
                        Equipe da paróquia
                      </th>
                    </tr>
                    {FREE_PLAN_ITEMS.map((item) => (
                      <tr key={item}>
                        <th scope="row">{item}</th>
                        <td className="planv-compare__col">
                          <span className="planv-yes" aria-hidden="true">
                            ✓
                          </span>
                          <span className="planv-sr">incluído</span>
                        </td>
                        <td className="planv-compare__col">
                          <span className="planv-yes" aria-hidden="true">
                            ✓
                          </span>
                          <span className="planv-sr">incluído</span>
                        </td>
                      </tr>
                    ))}
                    {FEATURE_CATALOG.map((feature) => (
                      <tr key={feature.key}>
                        <th scope="row">
                          <Link to={planFeaturePath(feature.key)}>{feature.name}</Link>
                        </th>
                        <td className="planv-compare__col">
                          <span className="planv-no" aria-hidden="true">
                            —
                          </span>
                          <span className="planv-sr">não incluído</span>
                        </td>
                        <td className="planv-compare__col">
                          <span className="planv-yes" aria-hidden="true">
                            ✓
                          </span>
                          <span className="planv-sr">incluído</span>
                        </td>
                      </tr>
                    ))}
                    <tr className="planv-compare__group">
                      <th scope="colgroup" colSpan={3}>
                        Fiéis, no aplicativo
                      </th>
                    </tr>
                    {FREE_PLAN_FAITHFUL_ITEMS.map((item) => (
                      <tr key={item}>
                        <th scope="row">{item}</th>
                        <td className="planv-compare__col">
                          <span className="planv-yes" aria-hidden="true">
                            ✓
                          </span>
                          <span className="planv-sr">incluído</span>
                        </td>
                        <td className="planv-compare__col">
                          <span className="planv-yes" aria-hidden="true">
                            ✓
                          </span>
                          <span className="planv-sr">incluído</span>
                        </td>
                      </tr>
                    ))}
                    <tr>
                      <th scope="row">Escalas, catequese, eventos, avisos, dízimo e mural de orações da comunidade</th>
                        <td className="planv-compare__col">
                          <span className="planv-no" aria-hidden="true">
                            —
                          </span>
                          <span className="planv-sr">não incluído</span>
                        </td>
                        <td className="planv-compare__col">
                          <span className="planv-yes" aria-hidden="true">
                            ✓
                          </span>
                          <span className="planv-sr">incluído</span>
                        </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </details>
          </section>

          {/* ── Assinatura ── */}
          <section className="myplan-card" aria-labelledby="myplan-assinatura">
            <div className="myplan-card-topo">
              <h2 id="myplan-assinatura">Assinatura {dados.parish?.name ? `· ${dados.parish.name}` : ''}</h2>
              <span className={`status-badge ${ACCOUNT_STATUS_TONE[contaStatus] ?? 'gray'}`}>
                {ACCOUNT_STATUS_LABEL[contaStatus] ?? contaStatus}
              </span>
            </div>
            {conta && contaStatus !== 'NONE' ? (
              <dl className="myplan-dl">
                <dt>Ciclo</dt>
                <dd>{conta.billingCycle ? CYCLE_LABEL[conta.billingCycle] : '—'}</dd>
                <dt>Valor por ciclo</dt>
                <dd>{brl(conta.valueCents)}</dd>
                <dt>Próximo vencimento</dt>
                <dd>{dataBR(conta.nextDueDate)}</dd>
              </dl>
            ) : (
              <p className="myplan-meta">
                {periodoLivre ? (
                  <>
                    Nenhuma assinatura contratada. Neste período todos os recursos estão liberados sem assinatura; quando
                    os planos entrarem em vigor, as comunidades sem plano contratado ficam no plano grátis. O teste de{' '}
                    {dados.trialDays} dias fica guardado para esse momento (uma vez por paróquia).
                  </>
                ) : resumo.pilot > 0 && resumo.free + resumo.trial + resumo.expired === 0 ? (
                  <>
                    Nenhuma assinatura contratada. As comunidades estão com acesso de piloto: todos os recursos liberados,
                    sem cobrança.
                  </>
                ) : (
                  <>
                    Nenhuma assinatura contratada: as comunidades ficam no plano grátis até a paróquia contratar. O teste
                    de {dados.trialDays} dias não começa sozinho — é pedido pelo botão, uma vez por paróquia.
                  </>
                )}
              </p>
            )}
            {contaStatus === 'PAST_DUE' && (
              <p className="myplan-alerta">
                Há cobrança vencida. Pague a fatura para manter os recursos do plano
                {fimsDoAcesso.length > 0 ? `: sem o pagamento, eles ficam liberados até ${dataBR(fimsDoAcesso[0])}` : ''}. Nenhum
                dado é apagado.
              </p>
            )}
            {contaStatus === 'CANCELED' && fimsDoAcesso.length > 0 && (
              <p className="myplan-meta">
                A assinatura foi cancelada. O plano completo vale até {dataBR(fimsDoAcesso[fimsDoAcesso.length - 1])}; depois
                disso as comunidades voltam ao plano grátis. Nenhum dado é apagado.
              </p>
            )}
            {/* Comunidade arquivada ou desativada que segue na cobrança (não aparece na lista de comunidades) */}
            {assinaturaViva &&
              dados.outsideCommunitiesInBilling.map((fora) => (
                <p key={fora.id} className="myplan-alerta">
                  A comunidade {fora.name} foi arquivada ou desativada, mas ainda está na sua assinatura
                  {fora.priceCents !== null ? ` (${brl(fora.priceCents)}/${conta?.billingCycle === 'YEARLY' ? 'ano' : 'mês'})` : ''}. Para
                  tirá-la, refaça a contratação só com as comunidades ativas — ou cancele a assinatura, se era a única.
                </p>
              ))}
            {(contaStatus === 'PENDING' || contaStatus === 'PAST_DUE') && faturaEmAberto?.invoiceUrl && (
              <div className="myplan-acoes myplan-pagar">
                <span className="myplan-sub">
                  Fatura de {brl(faturaEmAberto.valueCents)}
                  {faturaEmAberto.dueDate ? `, vencimento ${dataBR(faturaEmAberto.dueDate)}` : ''}
                </span>
                <a className="btn-primary" href={faturaEmAberto.invoiceUrl} target="_blank" rel="noopener noreferrer">
                  Pagar a fatura
                </a>
              </div>
            )}
            {podeCancelar && podeGerir && (
              <div className="myplan-acoes">
                <button type="button" className="btn-small danger" onClick={() => setCancelarAberto(true)}>
                  Cancelar assinatura
                </button>
              </div>
            )}
          </section>

          {faturamentoPrimeiro && secaoFaturamento}

          {/* ── Comunidades ── */}
          <section className="myplan-card" aria-labelledby="myplan-comunidades">
            <h2 id="myplan-comunidades">Comunidades</h2>
            {checkoutFechado && podeGerir && contrataveis.length > 0 && (
              <div className="myplan-indisponivel" id="myplan-indisponivel" role="status">
                <p>
                  <strong>A contratação online abre em breve.</strong> Por enquanto, marque abaixo as comunidades e a
                  faixa de cada uma e toque em "Pedir contratação": o Parish recebe o pedido e entra em contato para ativar
                  o plano.
                </p>
                <div className="myplan-indisponivel-acoes">
                  <a className="planv-btn planv-btn--ghost" href={pedidoPorEmail}>
                    Pedir por e-mail
                  </a>
                  {whatsSuporte && (
                    <a className="planv-btn planv-btn--ghost" href={whatsSuporte} target="_blank" rel="noopener noreferrer">
                      Falar pelo WhatsApp
                    </a>
                  )}
                </div>
                <p className="myplan-sub">Se preferir, o e-mail já vai com as comunidades e as faixas marcadas: {SUPPORT_EMAIL}</p>
              </div>
            )}
            <p className="myplan-meta">
              {checkoutFechado
                ? 'Marque as comunidades do pedido e escolha a faixa de cada uma.'
                : 'Marque as comunidades que vão entrar na assinatura e escolha a faixa de cada uma.'}{' '}
              Membros ativos contam também quem entrou pelo app.
            </p>
            <div className="table-container">
              <table className="data-table myplan-tabela">
                <thead>
                  <tr>
                    <th scope="col">
                      <span className="myplan-sr">Contratar</span>
                    </th>
                    <th scope="col">Comunidade</th>
                    <th scope="col">Situação</th>
                    <th scope="col" className="myplan-num">
                      Membros ativos
                    </th>
                    <th scope="col">Teste até / vencimento</th>
                    <th scope="col">Faixa</th>
                  </tr>
                </thead>
                <tbody>
                  {dados.communities.length === 0 && (
                    <tr>
                      <td colSpan={6} className="myplan-vazio">
                        Nenhuma comunidade ativa nesta paróquia.
                      </td>
                    </tr>
                  )}
                  {dados.communities.map((c) => {
                    const p = c.plan;
                    const piloto = isPilot(c);
                    const marcado = selecao[c.id] !== undefined;
                    const ativos = p?.activeMembers ?? null;
                    const limite = p?.maxMembers ?? null;
                    const passou = limite !== null && ativos !== null && ativos > limite;
                    const dias = p?.status === 'TRIAL' ? diasAte(p.trialEndsAt) : null;
                    // Plano pago: período vencido ainda na carência × acesso já encerrado
                    const vencido = !piloto && isPaidExpired(c);
                    const periodoPassou = !!p?.currentPeriodEnd && new Date(p.currentPeriodEnd).getTime() < Date.now();
                    const fimCarencia = !piloto && !vencido && periodoPassou ? accessEnd(c) : null;
                    const tierEscolhida = tierByKey.get(selecao[c.id] ?? '');
                    const cabe = !tierEscolhida || tierEscolhida.maxMembers === null || ativos === null || ativos <= tierEscolhida.maxMembers;
                    // Recusada pelo servidor: sugere a menor faixa que comporta os membros que ele contou
                    const recusa = faixaPequena?.communityId === c.id ? faixaPequena : null;
                    const faixaMaior = recusa ? tierByKey.get(suggestTier(dados.tiers, recusa.activeMembers ?? ativos)) : undefined;
                    return (
                      <tr key={c.id} className={marcado ? 'myplan-linha-on' : undefined}>
                        <td>
                          <input
                            id={`myplan-incluir-${c.id}`}
                            type="checkbox"
                            aria-label={`Incluir ${c.name} na contratação`}
                            checked={marcado}
                            disabled={piloto || !podeGerir}
                            onChange={() => alternar(c.id, ativos, p?.tierKey)}
                          />
                        </td>
                        <td>
                          {/* O nome também marca a comunidade: área de toque maior que a caixa */}
                          <label htmlFor={`myplan-incluir-${c.id}`} className="myplan-nome">
                            <strong>{c.name}</strong>
                          </label>
                          {p?.tierName && <span className="myplan-sub">Faixa atual: {p.tierName}</span>}
                        </td>
                        <td className="myplan-situacao">
                          {piloto ? (
                            <span className="status-badge green">Acesso de piloto</span>
                          ) : vencido ? (
                            <span className="status-badge red">Vencido</span>
                          ) : (
                            <PlanBadge status={p?.status ?? null} />
                          )}
                        </td>
                        <td className="myplan-num" data-label="Membros ativos">
                          <span className={passou ? 'myplan-urgente' : undefined}>
                            {num(ativos)}
                            {limite !== null ? ` / ${num(limite)}` : ''}
                          </span>
                        </td>
                        <td data-label="Teste até / vencimento">
                          {p?.status === 'TRIAL' ? (
                            <>
                              {dataBR(p.trialEndsAt)}
                              {dias !== null && dias >= 0 && (
                                <span className={`myplan-sub${dias <= 7 ? ' myplan-urgente' : ''}`}>
                                  {dias === 0 ? 'termina hoje' : dias === 1 ? 'falta 1 dia' : `faltam ${dias} dias`}
                                </span>
                              )}
                            </>
                          ) : p?.currentPeriodEnd ? (
                            <>
                              {dataBR(p.currentPeriodEnd)}
                              {vencido ? (
                                <span className="myplan-sub myplan-urgente">
                                  acesso encerrado{p.graceEndsAt ? ` em ${dataBR(p.graceEndsAt)}` : ''}
                                </span>
                              ) : fimCarencia ? (
                                <span className="myplan-sub myplan-urgente">carência até {dataBR(fimCarencia)}</span>
                              ) : null}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td data-label="Faixa">
                          {marcado ? (
                            <>
                              <select
                                aria-label={`Faixa de ${c.name}`}
                                value={selecao[c.id]}
                                onChange={(e) => {
                                  const tierKey = e.target.value;
                                  limparFaixaPequena(c.id);
                                  setSelecao((prev) => ({ ...prev, [c.id]: tierKey }));
                                }}
                              >
                                {/* Preço antes do limite: no celular o fim da opção fica atrás da seta */}
                                {dados.tiers.map((t) => (
                                  <option key={t.key} value={t.key}>
                                    {t.name} · {brl(tierPrice(t, ciclo))}/{ciclo === 'MONTHLY' ? 'mês' : 'ano'} · {limiteMembros(t.maxMembers)}
                                  </option>
                                ))}
                              </select>
                              {recusa ? (
                                <span className="myplan-sub myplan-urgente">
                                  {recusa.message}
                                  {faixaMaior && faixaMaior.key !== selecao[c.id] && (
                                    <>
                                      {' '}
                                      <button
                                        type="button"
                                        className="myplan-link"
                                        onClick={() => {
                                          limparFaixaPequena(c.id);
                                          setSelecao((prev) => ({ ...prev, [c.id]: faixaMaior.key }));
                                        }}
                                      >
                                        Usar a faixa {faixaMaior.name}
                                      </button>
                                    </>
                                  )}
                                </span>
                              ) : (
                                !cabe && <span className="myplan-sub myplan-urgente">A comunidade já passa do limite desta faixa.</span>
                              )}
                            </>
                          ) : piloto ? (
                            <span className="myplan-sub">Sem cobrança</span>
                          ) : (
                            <span className="myplan-sub">{p?.priceCents ? `${brl(p.priceCents)}` : '—'}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* ── Contratar ── */}
            {contrataveis.length > 0 && !podeGerir && (
              <p className="myplan-meta">A contratação é feita pela administração da paróquia.</p>
            )}
            {contrataveis.length > 0 && podeGerir && (
              <div className="myplan-checkout">
                <div className="myplan-ciclo" role="group" aria-label="Ciclo de pagamento">
                  <button type="button" className={ciclo === 'MONTHLY' ? 'on' : ''} aria-pressed={ciclo === 'MONTHLY'} onClick={() => setCiclo('MONTHLY')}>
                    Mensal
                  </button>
                  <button type="button" className={ciclo === 'YEARLY' ? 'on' : ''} aria-pressed={ciclo === 'YEARLY'} onClick={() => setCiclo('YEARLY')}>
                    Anual (paga 10 meses)
                  </button>
                </div>
                <div className="myplan-total" aria-live="polite">
                  <span>
                    {itens.length} {itens.length === 1 ? 'comunidade' : 'comunidades'} ·{' '}
                    {checkoutFechado ? 'valor do pedido' : 'total estimado'} {ciclo === 'MONTHLY' ? 'por mês' : 'por ano'}
                  </span>
                  <strong>{algumSemPreco ? 'sob consulta' : brl(total)}</strong>
                </div>
                {checkoutFechado && !pedidoEnviado && (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void pedirContratacao()}
                    disabled={pedindo || itens.length === 0}
                    aria-busy={pedindo}
                  >
                    {pedindo ? 'Enviando…' : 'Pedir contratação'}
                  </button>
                )}
                {checkoutFechado && pedidoEnviado && (
                  <div className="myplan-fatura" role="status">
                    Recebemos o seu pedido; entraremos em contato.
                  </div>
                )}
                {checkoutFechado && !pedidoEnviado && (
                  <p className="myplan-meta">
                    O pedido vai para a equipe do Parish com as comunidades, as faixas e o ciclo marcados, junto com o seu
                    nome e {emailRetorno ? 'e-mail' : celularRetorno ? 'celular' : 'contato'}, para o retorno. Nada é cobrado agora.
                  </p>
                )}
                {erroPedido && (
                  <p className="myplan-erro" role="alert">
                    {erroPedido}
                  </p>
                )}
                {!checkoutFechado && !conta && (
                  <p className="myplan-alerta" role="note">
                    Para contratar, preencha e salve antes os dados de faturamento, logo acima.
                  </p>
                )}
                {!checkoutFechado && (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void contratar()}
                    disabled={contratando || itens.length === 0}
                    aria-busy={contratando}
                  >
                    {contratando ? 'Gerando a fatura…' : assinaturaViva ? 'Atualizar assinatura' : 'Contratar'}
                  </button>
                )}
                {assinaturaViva && !checkoutFechado && (
                  <p className="myplan-meta">
                    Já existe uma assinatura: ao atualizar, ela passa a cobrir exatamente as comunidades marcadas. Quem
                    for desmarcado segue com o plano até o fim do período já pago.
                  </p>
                )}
                {!checkoutFechado && (
                  <p className="myplan-meta">
                    A fatura abre na página do Asaas, o parceiro de pagamentos do Parish. Dá para pagar por Pix, boleto ou
                    cartão. Quando o pagamento é confirmado, os planos ficam ativos sozinhos (Pix em minutos; boleto em
                    até 3 dias úteis). A cobrança é sempre por aqui, nunca dentro do app.
                  </p>
                )}
                {assinaturaAtualizada && (
                  <div className="myplan-fatura" role="status">
                    <p>{assinaturaAtualizada}</p>
                  </div>
                )}
                {fatura && (
                  <div className="myplan-fatura" role="status">
                    <p>
                      Fatura gerada{fatura.valueCents !== null ? ` de ${brl(fatura.valueCents)}` : ''}
                      {fatura.nextDueDate ? `, vencimento ${dataBR(fatura.nextDueDate)}` : ''}. Se ela não abriu numa
                      nova aba, use o botão:
                    </p>
                    <a className="btn-primary" href={fatura.invoiceUrl} target="_blank" rel="noopener noreferrer">
                      Abrir a fatura
                    </a>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* ── Cobranças ── */}
          <section className="myplan-card" aria-labelledby="myplan-cobrancas">
            <h2 id="myplan-cobrancas">Cobranças</h2>
            {dados.payments.length === 0 ? (
              <p className="myplan-meta">Nenhuma cobrança ainda.</p>
            ) : (
              <div className="table-container">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Vencimento</th>
                      <th scope="col" className="myplan-num">
                        Valor
                      </th>
                      <th scope="col">Situação</th>
                      <th scope="col">Forma</th>
                      <th scope="col">Pago em</th>
                      <th scope="col">Documentos</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dados.payments.map((pg) => {
                      const st = paymentStatusLabel(pg.status);
                      return (
                        <tr key={pg.id}>
                          <td>{dataBR(pg.dueDate)}</td>
                          <td className="myplan-num">{brl(pg.valueCents)}</td>
                          <td>
                            <span className={`status-badge ${st.tone}`}>{st.label}</span>
                          </td>
                          <td>{pg.billingType ? BILLING_TYPE_LABEL[pg.billingType] ?? pg.billingType : '—'}</td>
                          <td>{dataBR(pg.paidAt)}</td>
                          <td className="myplan-docs">
                            {pg.invoiceUrl && /^https:\/\//i.test(pg.invoiceUrl) && (
                              <a href={pg.invoiceUrl} target="_blank" rel="noopener noreferrer">
                                Fatura
                              </a>
                            )}
                            {pg.nfseUrl && /^https:\/\//i.test(pg.nfseUrl) && (
                              <a href={pg.nfseUrl} target="_blank" rel="noopener noreferrer">
                                Nota fiscal
                              </a>
                            )}
                            {!pg.invoiceUrl && !pg.nfseUrl && '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {!faturamentoPrimeiro && secaoFaturamento}
        </>
      )}

      {confirmarTeste && podePedirTeste && (
        <TrialConfirmDialog busy={iniciandoTeste} onConfirm={() => void comecarTeste()} onClose={() => setConfirmarTeste(false)} />
      )}

      {cancelarAberto && (
        <div className="module-modal-overlay" {...dialogoCancelar.overlayProps}>
          <div className="module-modal myplan-modal" {...dialogoCancelar.dialogProps}>
            <ModalCloseButton onClick={fecharCancelar} />
            <h2 {...dialogoCancelar.titleProps}>Cancelar a assinatura?</h2>
            <p>
              As próximas cobranças deixam de ser geradas. As comunidades seguem com o plano até o fim do período já pago
              {conta?.nextDueDate ? ` (próximo vencimento: ${dataBR(conta.nextDueDate)})` : ''}. Depois disso elas voltam ao
              plano grátis: o cadastro de membros, os horários de missa e confissão e a localização continuam; os demais
              recursos (escalas, catequese, pastorais, eventos, dízimo…) ficam suspensos.
            </p>
            <p>
              <strong>Nenhum dado é apagado.</strong> Você pode contratar de novo quando quiser.
            </p>
            <label className="form-check">
              <input type="checkbox" checked={entendi} onChange={(e) => setEntendi(e.target.checked)} />
              Entendi e quero cancelar a assinatura da paróquia.
            </label>
            {erroCancelar && (
              <p className="myplan-erro" role="alert">
                {erroCancelar}
              </p>
            )}
            <div className="modal-actions">
              <button type="button" className="btn-cancel" onClick={fecharCancelar} disabled={cancelando}>
                Voltar
              </button>
              <button type="button" className="btn-submit myplan-btn-perigo" onClick={() => void cancelar()} disabled={!entendi || cancelando}>
                {cancelando ? 'Cancelando…' : 'Cancelar assinatura'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MyPlanPage;
