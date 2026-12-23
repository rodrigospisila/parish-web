import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import TitleIcon from '../../components/TitleIcon';
import { StatTile } from '../../components/charts/Charts';
import { ModalCloseButton, confirmAction, useDialog } from '../../components/ui';
import api from '../../services/api';
import { notify } from '../../services/notification.service';
import {
  O_QUE_O_PLANO_LIBERA,
  PLAN_STATUSES,
  PLAN_STATUS_LABEL,
  PlanBadge,
  UFS,
  brl,
  campoParaCentavos,
  centavosParaCampo,
  dataBR,
  dataHoraBR,
  diasAte,
  hojeMais,
  mensagemDeErro,
  num,
  type PlanStatus,
} from './platformShared';
import '../modules/ModulePages.css';
import './PlatformPages.css';

/**
 * Planos por comunidade (SYSTEM_ADMIN). O plano é da COMUNIDADE: libera os
 * módulos de gestão para a equipe dela. Aqui se vê quem paga, quem está em
 * teste e quem atrasou, e se faz a gestão manual (teste, ativação, suspensão,
 * cancelamento, extensão), com o histórico de cada mudança. A aba "Faixas e
 * preços" edita a tabela de preços por tamanho de comunidade.
 */

type Cycle = 'MONTHLY' | 'YEARLY';
type Action = 'START_TRIAL' | 'ACTIVATE' | 'SUSPEND' | 'REACTIVATE' | 'CANCEL' | 'SET_FREE' | 'EXTEND';

interface Plan {
  status: PlanStatus;
  tierKey: string | null;
  billingCycle: Cycle | null;
  priceCents: number | null;
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  graceDays: number | null;
  notes: string | null;
  /** Período pago vencido (ACTIVE/PAST_DUE) — backend novo */
  periodOverdue?: boolean;
  /** Fim da carência (currentPeriodEnd + graceDays) */
  graceEndsAt?: string | null;
  /** Assinatura da paróquia que paga este plano (live = ainda cobra) — backend novo */
  subscription?: { billingAccountId: string; status: string; nextDueDate: string | null; live: boolean } | null;
}

interface PlanRow {
  communityId: string;
  name: string;
  city: string;
  state: string;
  parish: { id: string; name: string } | null;
  diocese: { id: string; name: string } | null;
  membersWithAccount: number;
  /** Membros ativos (só quando a faixa tem limite) */
  activeMembers?: number | null;
  /** Acima do limite de membros da faixa */
  overTierLimit?: boolean;
  plan: Plan | null;
  paidAccess: boolean;
  /** Paróquia do piloto: acesso completo pelo piloto, não pelo plano (backend novo) */
  pilot?: boolean;
}

interface Summary {
  byStatus: Partial<Record<PlanStatus, number>>;
  trialsEndingIn15d: number;
  pastDue: number;
  mrrCents: number;
  /** ACTIVE/PAST_DUE com o período vencido (backend novo) */
  periodOverdue?: number;
  /** Receita dos vencidos ainda na carência (fora do MRR) */
  overdueMrrCents?: number;
  /** ACTIVE com preço efetivo > 0 (backend novo) */
  activePaying?: number;
  /** ACTIVE com preço 0: piloto e cortesia (backend novo) */
  activeCourtesy?: number;
}

interface Tier {
  key: string;
  name: string;
  description: string | null;
  maxMembers: number | null;
  monthlyPriceCents: number;
  yearlyPriceCents: number;
  isActive: boolean;
  sortOrder: number;
}

interface PlanEvent {
  id: string;
  action: string;
  fromStatus: string | null;
  toStatus: string | null;
  byUserId: string | null;
  /** Nome de quem fez (null = sistema/Asaas) */
  byUserName?: string | null;
  note: string | null;
  createdAt: string;
}

const LIMITE = 25;

const ACTION_LABEL: Record<Action, string> = {
  START_TRIAL: 'Iniciar teste',
  ACTIVATE: 'Ativar',
  SUSPEND: 'Suspender',
  REACTIVATE: 'Reativar',
  CANCEL: 'Cancelar',
  SET_FREE: 'Voltar ao grátis',
  EXTEND: 'Estender',
};

/** Histórico: ações manuais (ACTION_LABEL) e as gravadas pela paróquia, pelo Asaas ou pelas rotinas. */
const EVENTO_LABEL: Record<string, string> = {
  TRIAL_REQUESTED: 'Teste pedido pela paróquia',
  TRIAL_EXPIRED: 'Teste terminou',
  TRIAL_INHERITED: 'Teste herdado da paróquia (comunidade nova)',
  CHECKOUT: 'Contratação pelo painel',
  BILLING: 'Pagamento ou cobrança no Asaas',
  BILLING_CANCEL: 'Assinatura cancelada',
  AUTO_PAST_DUE: 'Período vencido (automático)',
  MARK_PAST_DUE: 'Marcado como em atraso',
  PILOT_FULL_ACCESS: 'Acesso completo do piloto',
};

/** O que cada ação faz, em uma frase (aparece no formulário da ação). */
const ACTION_HELP: Record<Action, string> = {
  START_TRIAL: 'Libera os recursos do plano completo até a data escolhida, sem cobrança.',
  ACTIVATE: 'Plano pago: escolha a faixa, o ciclo e o preço combinado.',
  SUSPEND: 'Bloqueia os recursos do plano completo (os dados ficam guardados). Use em atraso prolongado.',
  REACTIVATE: 'Devolve o acesso de um plano suspenso ou em atraso.',
  CANCEL: 'Encerra o plano. Os recursos do plano completo deixam de estar disponíveis.',
  SET_FREE:
    'Volta ao grátis: ficam membros, horários de missa e de confissão, localização, mapa, liturgia e santos; o resto (inclusive eventos e notícias) deixa de estar disponível.',
  EXTEND: 'Empurra a data de fim (do teste ou do período pago).',
};

/** Ações que fazem sentido em cada situação (o servidor valida de novo). */
const ACOES_POR_STATUS: Record<PlanStatus, Action[]> = {
  FREE: ['START_TRIAL', 'ACTIVATE'],
  TRIAL: ['ACTIVATE', 'EXTEND', 'SET_FREE', 'CANCEL'],
  ACTIVE: ['EXTEND', 'ACTIVATE', 'SUSPEND', 'CANCEL', 'SET_FREE'],
  PAST_DUE: ['REACTIVATE', 'ACTIVATE', 'EXTEND', 'SUSPEND', 'CANCEL'],
  SUSPENDED: ['REACTIVATE', 'START_TRIAL', 'CANCEL', 'SET_FREE'],
  CANCELED: ['START_TRIAL', 'ACTIVATE', 'SET_FREE'],
};

const ACOES_PERIGOSAS: Action[] = ['SUSPEND', 'CANCEL', 'SET_FREE'];

/** "Ativar" num plano já pago serve para trocar faixa, ciclo ou preço. */
const rotuloDaAcao = (a: Action, status: PlanStatus) =>
  a === 'ACTIVATE' && (status === 'ACTIVE' || status === 'PAST_DUE') ? 'Mudar faixa/preço' : ACTION_LABEL[a];

/** Plano pago em dia mantém o período ao trocar faixa/preço (sem data); vencido começa um período novo. */
const ajudaDaAcao = (a: Action, status: PlanStatus, plano: Plan | null) => {
  if (a !== 'ACTIVATE' || (status !== 'ACTIVE' && status !== 'PAST_DUE')) return ACTION_HELP[a];
  const fim = plano?.currentPeriodEnd ? new Date(plano.currentPeriodEnd) : null;
  return status === 'ACTIVE' && fim && fim.getTime() > Date.now()
    ? `Troca a faixa, o ciclo ou o preço sem mexer no período pago, que continua até ${dataBR(plano?.currentPeriodEnd)}. Escolha uma data só se quiser mudar o fim.`
    : 'Troca a faixa, o ciclo ou o preço e começa um período pago novo a partir de hoje (ou até a data escolhida).';
};

/** Comunidade do piloto: o acesso vem do piloto, e o plano dela pode ser o que marca o piloto da paróquia. */
const AVISO_PILOTO =
  'Esta comunidade é de paróquia do piloto, que tem acesso completo. Mudar o plano dela pode não mudar nada no acesso ou, se for o plano que marca o piloto, tirar o acesso completo das comunidades da paróquia.';

/** Fim do dia escolhido no horário de Brasília (o <input type="date"> só dá o dia). */
const fimDoDia = (dia: string) => `${dia}T23:59:59-03:00`;

/** Situação da assinatura (conta de faturamento da paróquia). */
const ASSINATURA_LABEL: Record<string, string> = {
  NONE: 'sem assinatura',
  PENDING: 'aguardando o 1º pagamento',
  ACTIVE: 'ativa',
  PAST_DUE: 'com pagamento em atraso',
  CANCELED: 'cancelada',
};

/** Suspender/cancelar/voltar ao grátis aqui NÃO cancela a cobrança da assinatura. */
const AVISO_ASSINATURA_VIVA =
  'Esta comunidade está numa assinatura ativa: a cobrança continua e o próximo pagamento reativa o plano. Para parar a cobrança, cancele a assinatura em Plano e assinatura.';

const CYCLE_LABEL: Record<Cycle, string> = { MONTHLY: 'mensal', YEARLY: 'anual' };

const statusDe = (row: PlanRow): PlanStatus => (row.plan?.status && row.plan.status in PLAN_STATUS_LABEL ? row.plan.status : 'FREE');

/** Próximo marco do plano: fim do teste ou do período pago. */
const Marco: React.FC<{ plan: Plan | null }> = ({ plan }) => {
  if (!plan || plan.status === 'FREE' || plan.status === 'CANCELED') return <span className="pf-mudo">—</span>;
  const data = plan.status === 'TRIAL' ? plan.trialEndsAt : plan.currentPeriodEnd;
  if (!data) return <span className="pf-mudo">—</span>;
  const dias = diasAte(data);
  if (plan.status === 'SUSPENDED') return <span className="pf-mudo">período terminou em {dataBR(data)}</span>;
  if (plan.status === 'PAST_DUE' || plan.periodOverdue) {
    return (
      <span className="pf-urgente">
        período vencido em {dataBR(data)}
        {plan.graceEndsAt && <small className="pf-sub">carência até {dataBR(plan.graceEndsAt)}</small>}
      </span>
    );
  }
  const prefixo = plan.status === 'TRIAL' ? 'teste até' : 'período até';
  const urgente = dias != null && dias >= 0 && dias <= 15;
  return (
    <span className={urgente ? 'pf-urgente' : undefined}>
      {prefixo} {dataBR(data)}
      {urgente && <small className="pf-sub">{dias === 0 ? 'vence hoje' : dias === 1 ? 'falta 1 dia' : `faltam ${dias} dias`}</small>}
    </span>
  );
};

// ---------------------------------------------------------------------------
// "Bloqueios de acesso" — contagem dos enforcements (contrato 6)
// ---------------------------------------------------------------------------

interface EnforcementTotal {
  kind: string;
  feature: string | null;
  mode: string;
  count: number;
}

interface EnforcementRow {
  day: string;
  kind: string;
  feature: string | null;
  communityId: string | null;
  communityName: string | null;
  mode: string;
  count: number;
}

/** Soma do período inteiro por comunidade × tipo × recurso × modo, agrupada no banco (backend novo). */
interface EnforcementCommunityRow {
  communityId: string | null;
  communityName: string | null;
  kind: string;
  feature: string | null;
  mode: string;
  count: number;
  lastDay: string | null;
}

interface EnforcementHits {
  days: number;
  totals: EnforcementTotal[];
  rows: EnforcementRow[];
  /** null = API antiga: a tabela por comunidade soma `rows` */
  byCommunity: EnforcementCommunityRow[] | null;
  /** A lista que alimenta "Por comunidade" parou no teto do servidor */
  cortada: boolean;
}

const ENFORCEMENT_DIAS = 30;
const ENFORCEMENT_COMUNIDADES_VISIVEIS = 10;

const KIND_LABEL: Record<string, string> = {
  PLAN_FEATURE: 'Recurso do plano',
  PLAN_MEMBER_LIMIT: 'Limite de membros da faixa',
  TERMS: 'Aceite dos termos',
  PASSWORD_CHANGE: 'Troca de senha obrigatória',
};

const KIND_ORDER = ['PLAN_FEATURE', 'PLAN_MEMBER_LIMIT', 'TERMS', 'PASSWORD_CHANGE'];

const FEATURE_LABEL: Record<string, string> = {
  pastorals: 'Pastorais',
  schedules: 'Escalas',
  swaps: 'Trocas de escala',
  catechesis: 'Catequese',
  formation: 'Formação',
  rooms: 'Espaços',
  visitation: 'Visitação',
  documents: 'Documentos',
  events: 'Eventos',
  news: 'Notícias e avisos',
  'prayer-requests': 'Mural de orações',
  'clergy-messages': 'Palavra pastoral',
  planning: 'Planejamento',
  sacraments: 'Sacramentos',
  'sacrament-processes': 'Processos de sacramento',
  finance: 'Financeiro',
  tithe: 'Dízimo',
  dashboard: 'Painel da coordenação',
};

const MODE_LABEL: Record<string, string> = {
  log: 'só registrado',
  on: 'bloqueado',
  off: 'desligado',
};

/** Dia da contagem (data sem hora, gravada em UTC): dd/mm/aaaa sem fuso. */
const diaBR = (day: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day ?? '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '—';
};

const rotuloBloqueio = (kind: string, feature: string | null) => {
  const tipo = KIND_LABEL[kind] ?? kind;
  return kind === 'PLAN_FEATURE' && feature ? `${tipo}: ${FEATURE_LABEL[feature] ?? feature}` : tipo;
};

const ordemBloqueio = (a: { kind: string; feature: string | null }, b: { kind: string; feature: string | null }) => {
  const ka = KIND_ORDER.indexOf(a.kind);
  const kb = KIND_ORDER.indexOf(b.kind);
  if (ka !== kb) return (ka < 0 ? 99 : ka) - (kb < 0 ? 99 : kb);
  return (a.feature ?? '').localeCompare(b.feature ?? '');
};

/**
 * Quantas pessoas esbarraram (modo "on") ou só teriam esbarrado (modo "log")
 * em cada bloqueio nos últimos 30 dias, no total e por comunidade. Cada
 * número conta uma pessoa por dia.
 */
const BloqueiosCard: React.FC = () => {
  const [dados, setDados] = useState<EnforcementHits | null>(null);
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(true);
  const [todas, setTodas] = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro('');
    try {
      const { data } = await api.get('/platform/enforcement-hits', { params: { days: ENFORCEMENT_DIAS } });
      const byCommunity = Array.isArray(data?.byCommunity) ? data.byCommunity : null;
      setDados({
        days: Number(data?.days) || ENFORCEMENT_DIAS,
        totals: Array.isArray(data?.totals) ? data.totals : [],
        rows: Array.isArray(data?.rows) ? data.rows : [],
        byCommunity,
        cortada: byCommunity ? data?.byCommunityTruncated === true : data?.rowsTruncated === true,
      });
    } catch (e) {
      setDados(null);
      setErro(mensagemDeErro(e, 'Não foi possível carregar a contagem dos bloqueios.'));
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const totais = useMemo(() => [...(dados?.totals ?? [])].sort(ordemBloqueio), [dados]);

  // Por comunidade: soma do período (agrupada no servidor; na API antiga, soma das linhas por dia),
  // com o detalhe por tipo/modo
  const comunidades = useMemo(() => {
    const mapa = new Map<string, { id: string | null; nome: string; total: number; ultimoDia: string; itens: Map<string, number> }>();
    const linhas = dados?.byCommunity
      ? dados.byCommunity.map((c) => ({ ...c, day: c.lastDay ?? '' }))
      : dados?.rows ?? [];
    for (const r of linhas) {
      const chave = r.communityId ?? '—';
      const atual =
        mapa.get(chave) ??
        {
          id: r.communityId,
          nome: r.communityName || (r.communityId ? 'Comunidade sem nome' : 'Sem comunidade (conta da pessoa)'),
          total: 0,
          ultimoDia: r.day,
          itens: new Map<string, number>(),
        };
      atual.total += Number(r.count) || 0;
      if (r.day > atual.ultimoDia) atual.ultimoDia = r.day;
      const rotulo = `${rotuloBloqueio(r.kind, r.feature)} (${MODE_LABEL[r.mode] ?? r.mode})`;
      atual.itens.set(rotulo, (atual.itens.get(rotulo) ?? 0) + (Number(r.count) || 0));
      mapa.set(chave, atual);
    }
    return [...mapa.values()].sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome));
  }, [dados]);

  const visiveis = todas ? comunidades : comunidades.slice(0, ENFORCEMENT_COMUNIDADES_VISIVEIS);
  const dias = dados?.days ?? ENFORCEMENT_DIAS;

  return (
    <section className="pf-caixa pf-bloqueios" aria-label="Bloqueios de acesso">
      <div className="pf-secao-cabeca">
        <div>
          <h2 className="pf-secao-titulo">Bloqueios de acesso</h2>
          <p className="pf-meta">
            Últimos {num(dias)} dias. Cada número conta uma pessoa por dia. “Bloqueado”: a pessoa foi barrada. “Só
            registrado”: nada foi bloqueado, a regra estava só registrando.
          </p>
        </div>
        <button type="button" className="pf-btn pf-btn-mini" onClick={() => void carregar()} disabled={carregando}>
          Atualizar
        </button>
      </div>

      {erro && (
        <p className="pf-erro">
          {erro}{' '}
          <button type="button" className="pf-link" onClick={() => void carregar()}>
            tentar de novo
          </button>
        </p>
      )}
      {carregando && !dados && <p className="pf-mudo">Carregando…</p>}

      {dados && totais.length === 0 && <p className="pf-vazio">Nenhum bloqueio registrado no período.</p>}

      {totais.length > 0 && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Bloqueio</th>
                <th>Modo</th>
                <th className="pf-num">Pessoas-dia</th>
              </tr>
            </thead>
            <tbody>
              {totais.map((t) => (
                <tr key={`${t.kind}-${t.feature ?? ''}-${t.mode}`}>
                  <td>{rotuloBloqueio(t.kind, t.feature)}</td>
                  <td>{MODE_LABEL[t.mode] ?? t.mode}</td>
                  <td className="pf-num">{num(t.count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {comunidades.length > 0 && (
        <>
          <h3 className="pf-bloqueios-sub">Por comunidade</h3>
          {dados?.cortada && (
            <p className="pf-alerta">
              {dados.byCommunity
                ? 'Lista muito grande: as combinações com menos pessoas-dia ficaram de fora.'
                : 'Lista muito grande: mostrando só os dias mais recentes, por isso a soma pode ficar abaixo dos totais acima.'}
            </p>
          )}
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Comunidade</th>
                  <th>O que travou</th>
                  <th className="pf-num">Pessoas-dia</th>
                  <th>Último dia</th>
                </tr>
              </thead>
              <tbody>
                {visiveis.map((c) => (
                  <tr key={c.id ?? '—'}>
                    <td>
                      <strong className="pf-nome">{c.nome}</strong>
                    </td>
                    <td>
                      {[...c.itens.entries()].map(([rotulo, n]) => (
                        <small key={rotulo} className="pf-sub">
                          {rotulo}: {num(n)}
                        </small>
                      ))}
                    </td>
                    <td className="pf-num">{num(c.total)}</td>
                    <td>{diaBR(c.ultimoDia)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {comunidades.length > ENFORCEMENT_COMUNIDADES_VISIVEIS && (
            <button type="button" className="pf-link" onClick={() => setTodas((v) => !v)}>
              {todas ? 'mostrar menos' : `ver todas (${num(comunidades.length)})`}
            </button>
          )}
        </>
      )}
    </section>
  );
};

// ---------------------------------------------------------------------------
// Painel lateral: gestão do plano de uma comunidade
// ---------------------------------------------------------------------------

interface PainelProps {
  row: PlanRow;
  tiers: Tier[];
  onClose: () => void;
  onChanged: (row: PlanRow) => void;
}

const PainelDoPlano: React.FC<PainelProps> = ({ row, tiers, onClose, onChanged }) => {
  const [atual, setAtual] = useState<PlanRow>(row);
  const [eventos, setEventos] = useState<PlanEvent[] | null>(null);
  const [erroEventos, setErroEventos] = useState('');
  const [acao, setAcao] = useState<Action | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erroAcao, setErroAcao] = useState('');
  // Campos do formulário da ação
  const [tierKey, setTierKey] = useState('');
  const [ciclo, setCiclo] = useState<Cycle>('MONTHLY');
  const [preco, setPreco] = useState('');
  const [ate, setAte] = useState('');
  const [nota, setNota] = useState('');

  useEffect(() => setAtual(row), [row]);

  const carregarEventos = useCallback(async () => {
    setErroEventos('');
    try {
      const { data } = await api.get(`/platform/plans/${row.communityId}/events`);
      setEventos(Array.isArray(data) ? data : []);
    } catch (e) {
      setEventos([]);
      setErroEventos(mensagemDeErro(e, 'Não foi possível carregar o histórico.'));
    }
  }, [row.communityId]);

  useEffect(() => {
    setEventos(null);
    setAcao(null);
    void carregarEventos();
  }, [carregarEventos]);

  // Diálogo acessível: foco dentro do painel, Tab preso, Esc fecha (pergunta se há nota digitada)
  const dialog = useDialog({ open: true, onClose, isDirty: !!acao && !!nota.trim(), closeOnOverlay: !salvando });

  const tiersAtivos = tiers.filter((t) => t.isActive || t.key === atual.plan?.tierKey);
  const tierDe = (key: string | null | undefined) => tiers.find((t) => t.key === key);
  const status = statusDe(atual);
  // Teste pedido pela paróquia nasce sem faixa e sem ciclo: para reativar, o servidor precisa dos dois
  const reativaSemFaixa = acao === 'REACTIVATE' && (!atual.plan?.tierKey || !atual.plan?.billingCycle);
  const pedeFaixaEPreco = acao === 'ACTIVATE' || reativaSemFaixa;

  /** Preço sugerido: o da faixa no ciclo escolhido. */
  const precoDaFaixa = (key: string, c: Cycle) => {
    const t = tierDe(key);
    return t ? centavosParaCampo(c === 'YEARLY' ? t.yearlyPriceCents : t.monthlyPriceCents) : '';
  };

  const escolherAcao = (a: Action) => {
    setErroAcao('');
    setAcao(a);
    setNota('');
    const plano = atual.plan;
    const key = plano?.tierKey ?? tiersAtivos[0]?.key ?? '';
    const c: Cycle = plano?.billingCycle ?? 'MONTHLY';
    setTierKey(key);
    setCiclo(c);
    setPreco(plano?.priceCents != null ? centavosParaCampo(plano.priceCents) : precoDaFaixa(key, c));
    if (a === 'START_TRIAL') setAte(hojeMais(30));
    else if (a === 'EXTEND') {
      const base = status === 'TRIAL' ? plano?.trialEndsAt : plano?.currentPeriodEnd;
      const d = base ? new Date(base) : null;
      const inicio = d && !Number.isNaN(d.getTime()) && d.getTime() > Date.now() ? d.getTime() : Date.now();
      const alvo = new Date(inicio + 30 * 86_400_000);
      setAte(`${alvo.getFullYear()}-${String(alvo.getMonth() + 1).padStart(2, '0')}-${String(alvo.getDate()).padStart(2, '0')}`);
    } else setAte('');
  };

  const executar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!acao) return;
    setErroAcao('');
    const body: Record<string, unknown> = { action: acao };
    if (nota.trim()) body.note = nota.trim();
    if (acao === 'START_TRIAL') {
      if (!ate) return setErroAcao('Informe até quando vai o teste.');
      body.until = fimDoDia(ate);
      if (tierKey) body.tierKey = tierKey;
    }
    if (acao === 'EXTEND') {
      if (!ate) return setErroAcao('Informe a nova data de fim.');
      body.until = fimDoDia(ate);
    }
    if (pedeFaixaEPreco) {
      if (!tierKey) return setErroAcao('Escolha a faixa do plano.');
      const cents = campoParaCentavos(preco);
      if (cents == null) return setErroAcao('Informe o preço em reais (ex.: 49,90).');
      body.tierKey = tierKey;
      body.billingCycle = ciclo;
      body.priceCents = cents;
      if (ate) body.until = fimDoDia(ate);
    }
    const rotulo = rotuloDaAcao(acao, status);
    const perigosa = ACOES_PERIGOSAS.includes(acao);
    if (perigosa || atual.pilot) {
      const explicacao = perigosa && atual.plan?.subscription?.live ? AVISO_ASSINATURA_VIVA : ajudaDaAcao(acao, status, atual.plan);
      const ok = await confirmAction({
        title: `${rotulo}?`,
        text: `${atual.name}: ${atual.pilot ? `${AVISO_PILOTO} ` : ''}${explicacao}`,
        confirmLabel: rotulo,
        cancelLabel: 'Voltar',
        danger: true,
      });
      if (!ok) return;
    }
    setSalvando(true);
    try {
      const { data } = await api.patch(`/platform/plans/${atual.communityId}`, body);
      // A resposta pode ser a linha inteira ({ plan, paidAccess, ... }) ou só o plano
      let novo: PlanRow = atual;
      if (data && typeof data === 'object') {
        if ('plan' in data || 'paidAccess' in data) novo = { ...atual, ...data };
        else if ('status' in data) novo = { ...atual, plan: { ...(atual.plan ?? ({} as Plan)), ...data } };
      }
      setAtual(novo);
      onChanged(novo);
      notify.success(`${rotulo}: feito.`);
      setAcao(null);
      void carregarEventos();
    } catch (err) {
      setErroAcao(mensagemDeErro(err, 'Não foi possível aplicar a ação.'));
    } finally {
      setSalvando(false);
    }
  };

  const plano = atual.plan;
  const tier = tierDe(plano?.tierKey);
  const assinatura = plano?.subscription ?? null;

  return (
    <div className="pf-drawer-fundo" {...dialog.overlayProps}>
      <aside className="pf-drawer" {...dialog.dialogProps}>
        <header className="pf-drawer-header">
          <div>
            <h2 {...dialog.titleProps}>{atual.name}</h2>
            <small>
              {atual.city}/{atual.state}
              {atual.parish ? ` · ${atual.parish.name}` : ''}
              {atual.diocese ? ` · ${atual.diocese.name}` : ''}
            </small>
          </div>
          <button type="button" className="pf-drawer-fechar" onClick={onClose} aria-label="Fechar">
            ×
          </button>
        </header>

        <div className="pf-drawer-corpo">
          <section className="pf-caixa">
            <h3>Plano atual</h3>
            <div className="pf-plano-linha">
              <PlanBadge status={status} />
              {atual.pilot && <span className="ui-badge ui-badge--info">Piloto</span>}
              {atual.paidAccess ? (
                <span className="pf-acesso on">recursos do plano completo liberados</span>
              ) : (
                <span className="pf-acesso">só o grátis</span>
              )}
            </div>
            <dl className="pf-dl">
              <dt>Faixa</dt>
              <dd>{tier ? tier.name : plano?.tierKey ?? '—'}</dd>
              <dt>Ciclo e preço</dt>
              <dd>
                {plano?.priceCents != null ? `${brl(plano.priceCents)}${plano.billingCycle ? ` · ${CYCLE_LABEL[plano.billingCycle]}` : ''}` : '—'}
              </dd>
              {plano?.trialEndsAt && (
                <>
                  <dt>Teste até</dt>
                  <dd>{dataBR(plano.trialEndsAt)}</dd>
                </>
              )}
              {plano?.currentPeriodEnd && (
                <>
                  <dt>Período pago até</dt>
                  <dd>{dataBR(plano.currentPeriodEnd)}</dd>
                </>
              )}
              {plano?.graceDays != null && (
                <>
                  <dt>Carência</dt>
                  <dd>{plano.graceDays} dia(s)</dd>
                </>
              )}
              {assinatura && (
                <>
                  <dt>Assinatura no Asaas</dt>
                  <dd>
                    {ASSINATURA_LABEL[assinatura.status] ?? assinatura.status}
                    {assinatura.live && assinatura.nextDueDate ? `, próxima cobrança ${dataBR(assinatura.nextDueDate)}` : ''}
                    {atual.parish && (
                      <small className="pf-sub">
                        <Link to={`/admin/meu-plano?parish=${encodeURIComponent(atual.parish.id)}`}>Ver em Plano e assinatura</Link>
                      </small>
                    )}
                  </dd>
                </>
              )}
              <dt>Contas vinculadas</dt>
              <dd>
                {num(atual.membersWithAccount)}
                {tier?.maxMembers
                  ? ` (limite da faixa: ${num(tier.maxMembers)} membros ativos, inclui quem entrou pelo app${
                      atual.activeMembers != null ? `; hoje ${num(atual.activeMembers)}` : ''
                    })`
                  : ''}
                {atual.overTierLimit && (
                  <small className="pf-sub pf-urgente">
                    acima da faixa: {num(atual.activeMembers ?? 0)} membros ativos
                  </small>
                )}
              </dd>
              {plano?.notes && (
                <>
                  <dt>Observações</dt>
                  <dd>{plano.notes}</dd>
                </>
              )}
            </dl>
          </section>

          <section className="pf-caixa">
            <h3>Ações</h3>
            <div className="pf-acoes-plano">
              {ACOES_POR_STATUS[status].map((a) => (
                <button
                  key={a}
                  type="button"
                  className={`pf-btn pf-btn-mini${acao === a ? ' on' : ''}${ACOES_PERIGOSAS.includes(a) ? ' pf-btn-perigo' : ''}`}
                  onClick={() => escolherAcao(a)}
                  aria-pressed={acao === a}
                >
                  {rotuloDaAcao(a, status)}
                </button>
              ))}
            </div>

            {acao && (
              <form className="pf-form-acao" onSubmit={executar}>
                <p className="pf-meta">{ajudaDaAcao(acao, status, plano)}</p>
                {reativaSemFaixa && (
                  <p className="pf-alerta">Este plano não tem faixa nem ciclo de cobrança gravados (veio de um teste). Escolha os dois para reativar.</p>
                )}
                {atual.pilot && <p className="pf-alerta">{AVISO_PILOTO}</p>}
                {assinatura?.live && ACOES_PERIGOSAS.includes(acao) && <p className="pf-alerta">{AVISO_ASSINATURA_VIVA}</p>}
                {(pedeFaixaEPreco || acao === 'START_TRIAL') && (
                  <label className="pf-campo">
                    Faixa{acao === 'START_TRIAL' ? ' (opcional)' : ''}
                    <select
                      value={tierKey}
                      onChange={(e) => {
                        setTierKey(e.target.value);
                        if (pedeFaixaEPreco) setPreco(precoDaFaixa(e.target.value, ciclo));
                      }}
                    >
                      {acao === 'START_TRIAL' && <option value="">— sem faixa —</option>}
                      {tiersAtivos.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.name} · {brl(t.monthlyPriceCents)}/mês · {brl(t.yearlyPriceCents)}/ano
                        </option>
                      ))}
                    </select>
                    {tiersAtivos.length === 0 && <small className="pf-urgente">Nenhuma faixa cadastrada: crie em “Faixas e preços”.</small>}
                  </label>
                )}
                {pedeFaixaEPreco && (
                  <div className="pf-form-linha">
                    <label className="pf-campo">
                      Ciclo
                      <select
                        value={ciclo}
                        onChange={(e) => {
                          const c = e.target.value as Cycle;
                          setCiclo(c);
                          setPreco(precoDaFaixa(tierKey, c));
                        }}
                      >
                        <option value="MONTHLY">Mensal</option>
                        <option value="YEARLY">Anual</option>
                      </select>
                    </label>
                    <label className="pf-campo">
                      Preço (R$)
                      <input value={preco} onChange={(e) => setPreco(e.target.value)} inputMode="decimal" placeholder="49,90" />
                    </label>
                  </div>
                )}
                {(acao === 'START_TRIAL' || acao === 'EXTEND' || pedeFaixaEPreco) && (
                  <label className="pf-campo">
                    {acao === 'START_TRIAL' ? 'Teste até' : acao === 'EXTEND' ? 'Nova data de fim' : 'Período pago até (opcional)'}
                    <input type="date" value={ate} min={hojeMais(0)} onChange={(e) => setAte(e.target.value)} />
                  </label>
                )}
                <label className="pf-campo">
                  Nota (opcional, fica no histórico)
                  <textarea value={nota} onChange={(e) => setNota(e.target.value)} rows={2} maxLength={500} placeholder="Ex.: combinado com o pároco por telefone" />
                </label>
                {erroAcao && <p className="pf-erro">{erroAcao}</p>}
                <div className="pf-acoes">
                  <button type="button" className="pf-btn" onClick={() => setAcao(null)} disabled={salvando}>
                    Voltar
                  </button>
                  <button
                    type="submit"
                    className={`pf-btn ${ACOES_PERIGOSAS.includes(acao) ? 'pf-btn-perigo-cheio' : 'pf-btn-primario'}`}
                    disabled={salvando}
                  >
                    {salvando ? 'Aplicando…' : rotuloDaAcao(acao, status)}
                  </button>
                </div>
              </form>
            )}
          </section>

          <section className="pf-caixa">
            <h3>Histórico</h3>
            {eventos === null && <p className="pf-mudo">Carregando…</p>}
            {erroEventos && <p className="pf-erro">{erroEventos}</p>}
            {eventos && eventos.length === 0 && !erroEventos && <p className="pf-mudo">Nenhuma mudança registrada.</p>}
            {eventos && eventos.length > 0 && (
              <ol className="pf-historico">
                {eventos.map((ev) => (
                  <li key={ev.id}>
                    <div className="pf-historico-topo">
                      <strong>{ACTION_LABEL[ev.action as Action] ?? EVENTO_LABEL[ev.action] ?? ev.action}</strong>
                      <span className="pf-mudo">{dataHoraBR(ev.createdAt)}</span>
                    </div>
                    {(ev.fromStatus || ev.toStatus) && (
                      <div className="pf-historico-status">
                        <PlanBadge status={ev.fromStatus} /> <span aria-hidden="true">→</span> <PlanBadge status={ev.toStatus} />
                      </div>
                    )}
                    {ev.note && <p className="pf-historico-nota">{ev.note}</p>}
                    <small className="pf-mudo">
                      {ev.byUserName ? `por ${ev.byUserName}` : ev.byUserId ? 'por um administrador' : 'automático (sistema)'}
                    </small>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Faixas e preços
// ---------------------------------------------------------------------------

interface TierForm {
  key: string;
  name: string;
  description: string;
  maxMembers: string;
  monthly: string;
  yearly: string;
  isActive: boolean;
  sortOrder: string;
}

const tierParaForm = (t?: Tier): TierForm => ({
  key: t?.key ?? '',
  name: t?.name ?? '',
  description: t?.description ?? '',
  maxMembers: t?.maxMembers != null ? String(t.maxMembers) : '',
  monthly: centavosParaCampo(t?.monthlyPriceCents),
  yearly: centavosParaCampo(t?.yearlyPriceCents),
  isActive: t?.isActive ?? true,
  sortOrder: t ? String(t.sortOrder) : '',
});

const FaixasEPrecos: React.FC<{ tiers: Tier[]; erro: string; carregando: boolean; onSaved: () => void }> = ({ tiers, erro, carregando, onSaved }) => {
  const [editando, setEditando] = useState<{ nova: boolean; form: TierForm; alterado: boolean } | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erroForm, setErroForm] = useState('');
  const fecharEdicao = () => setEditando(null);
  const dialog = useDialog({ open: !!editando, onClose: fecharEdicao, isDirty: !!editando?.alterado, closeOnOverlay: !salvando });

  const abrir = (t?: Tier) => {
    setErroForm('');
    const form = tierParaForm(t);
    if (!t) form.sortOrder = String((tiers.reduce((m, x) => Math.max(m, x.sortOrder), 0) || 0) + 10);
    setEditando({ nova: !t, form, alterado: false });
  };
  const set = (campo: keyof TierForm, valor: string | boolean) =>
    setEditando((e) => (e ? { ...e, alterado: true, form: { ...e.form, [campo]: valor } } : e));

  const salvar = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!editando) return;
    const f = editando.form;
    const key = f.key.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(key)) return setErroForm('Chave: 2 a 40 letras minúsculas, números ou "-" (ex.: ate-100).');
    // A API grava por cima da faixa que já tem a chave: na criação, chave repetida é recusada aqui
    if (editando.nova && tiers.some((t) => t.key === key)) {
      return setErroForm('Já existe uma faixa com esta chave. Edite a faixa existente ou use outra chave.');
    }
    if (!f.name.trim()) return setErroForm('Dê um nome à faixa.');
    const mensal = campoParaCentavos(f.monthly);
    const anual = campoParaCentavos(f.yearly);
    if (mensal == null || anual == null) return setErroForm('Informe os preços mensal e anual em reais.');
    const max = f.maxMembers.trim() ? Number(f.maxMembers) : null;
    if (max != null && (!Number.isInteger(max) || max <= 0)) return setErroForm('Limite de membros: número inteiro, ou vazio para sem limite.');
    setSalvando(true);
    setErroForm('');
    try {
      // a chave vai só no caminho (a API recusa campos que não conhece no corpo)
      await api.put(`/platform/tiers/${encodeURIComponent(key)}`, {
        name: f.name.trim(),
        description: f.description.trim() || null,
        maxMembers: max,
        monthlyPriceCents: mensal,
        yearlyPriceCents: anual,
        isActive: f.isActive,
        sortOrder: Number(f.sortOrder) || 0,
      });
      notify.success('Faixa salva.');
      setEditando(null);
      onSaved();
    } catch (e) {
      setErroForm(mensagemDeErro(e, 'Não foi possível salvar a faixa.'));
    } finally {
      setSalvando(false);
    }
  };

  const ordenadas = [...tiers].sort((a, b) => a.sortOrder - b.sortOrder);

  return (
    <section className="pf-secao">
      <div className="pf-secao-cabeca">
        <div>
          <h2 className="pf-secao-titulo">Faixas e preços</h2>
          <p className="pf-meta">
            Preço por tamanho da comunidade (membros ativos, inclui quem entrou pelo app). Mudar o preço não altera planos já
            ativos.
          </p>
        </div>
        <button type="button" className="pf-btn pf-btn-primario" onClick={() => abrir()}>
          Nova faixa
        </button>
      </div>
      {erro && <p className="pf-erro">{erro}</p>}
      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <th>Faixa</th>
              <th className="pf-num">Até (membros ativos)</th>
              <th className="pf-num">Mensal</th>
              <th className="pf-num">Anual</th>
              <th>Situação</th>
              <th className="pf-num">Ordem</th>
              <th aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {carregando && ordenadas.length === 0 && (
              <tr>
                <td colSpan={7} className="pf-vazio">Carregando…</td>
              </tr>
            )}
            {!carregando && ordenadas.length === 0 && (
              <tr>
                <td colSpan={7} className="pf-vazio">Nenhuma faixa cadastrada.</td>
              </tr>
            )}
            {ordenadas.map((t) => (
              <tr key={t.key} className={t.isActive ? undefined : 'pf-inativa'}>
                <td>
                  <strong className="pf-nome">{t.name}</strong>
                  <small className="pf-sub">
                    {t.key}
                    {t.description ? ` · ${t.description}` : ''}
                  </small>
                </td>
                <td className="pf-num">{t.maxMembers ? num(t.maxMembers) : 'sem limite'}</td>
                <td className="pf-num">{brl(t.monthlyPriceCents)}</td>
                <td className="pf-num">{brl(t.yearlyPriceCents)}</td>
                <td>
                  <span className={`status-badge ${t.isActive ? 'green' : 'gray'}`}>{t.isActive ? 'Ativa' : 'Inativa'}</span>
                </td>
                <td className="pf-num pf-mudo">{t.sortOrder}</td>
                <td className="pf-direita">
                  <button type="button" className="pf-btn pf-btn-mini" onClick={() => abrir(t)}>
                    Editar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editando && (
        <div className="module-modal-overlay" {...dialog.overlayProps}>
          <div className="module-modal pf-modal-faixa" {...dialog.dialogProps}>
            <ModalCloseButton onClick={fecharEdicao} />
            <h2 {...dialog.titleProps}>{editando.nova ? 'Nova faixa' : `Editar faixa “${editando.form.name}”`}</h2>
            <form onSubmit={salvar}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="pf-tier-key">Chave</label>
                  <input
                    id="pf-tier-key"
                    value={editando.form.key}
                    onChange={(e) => set('key', e.target.value)}
                    disabled={!editando.nova}
                    placeholder="ate-100"
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="pf-tier-nome">Nome</label>
                  <input id="pf-tier-nome" value={editando.form.name} onChange={(e) => set('name', e.target.value)} placeholder="Até 100 membros" />
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="pf-tier-desc">Descrição</label>
                <textarea id="pf-tier-desc" rows={2} value={editando.form.description} onChange={(e) => set('description', e.target.value)} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="pf-tier-max">Limite de membros ativos (inclui quem entrou pelo app)</label>
                  <input
                    id="pf-tier-max"
                    inputMode="numeric"
                    value={editando.form.maxMembers}
                    onChange={(e) => set('maxMembers', e.target.value.replace(/\D/g, ''))}
                    placeholder="vazio = sem limite"
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="pf-tier-ordem">Ordem na lista</label>
                  <input id="pf-tier-ordem" inputMode="numeric" value={editando.form.sortOrder} onChange={(e) => set('sortOrder', e.target.value.replace(/\D/g, ''))} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="pf-tier-mensal">Preço mensal (R$)</label>
                  <input id="pf-tier-mensal" inputMode="decimal" value={editando.form.monthly} onChange={(e) => set('monthly', e.target.value)} placeholder="49,90" />
                </div>
                <div className="form-group">
                  <label htmlFor="pf-tier-anual">Preço anual (R$)</label>
                  <input id="pf-tier-anual" inputMode="decimal" value={editando.form.yearly} onChange={(e) => set('yearly', e.target.value)} placeholder="499,00" />
                </div>
              </div>
              <label className="form-check">
                <input type="checkbox" checked={editando.form.isActive} onChange={(e) => set('isActive', e.target.checked)} />
                Faixa ativa (aparece na hora de ativar um plano)
              </label>
              {erroForm && <p className="pf-erro" role="alert">{erroForm}</p>}
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={fecharEdicao} disabled={salvando}>
                  Cancelar
                </button>
                <button type="submit" className="btn-submit" disabled={salvando}>
                  {salvando ? 'Salvando…' : 'Salvar faixa'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};

// ---------------------------------------------------------------------------
// Página
// ---------------------------------------------------------------------------

const PlansPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [aba, setAba] = useState<'comunidades' | 'faixas'>(searchParams.get('tab') === 'faixas' ? 'faixas' : 'comunidades');

  const [resumo, setResumo] = useState<Summary | null>(null);
  const [erroResumo, setErroResumo] = useState('');
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [erroTiers, setErroTiers] = useState('');
  const [carregandoTiers, setCarregandoTiers] = useState(true);

  const [status, setStatus] = useState<PlanStatus | ''>(() => {
    const s = searchParams.get('status');
    return s && s in PLAN_STATUS_LABEL ? (s as PlanStatus) : '';
  });
  const [uf, setUf] = useState(searchParams.get('state') ?? '');
  const [dioceseId, setDioceseId] = useState('');
  const [dioceses, setDioceses] = useState<Array<{ id: string; name: string }>>([]);
  const [busca, setBusca] = useState(searchParams.get('search') ?? '');
  const [buscaAplicada, setBuscaAplicada] = useState(searchParams.get('search') ?? '');
  // Todas as comunidades de uma paróquia (mesmo sem plano nem uso): paróquia recém-aprovada
  const [paroquia, setParoquia] = useState<{ id: string; name: string } | null>(null);
  // Filtros dos indicadores (também pela URL, vindo da Visão geral)
  const [vencendoEm, setVencendoEm] = useState<number | null>(() => {
    const d = Number(searchParams.get('endingInDays'));
    return Number.isInteger(d) && d >= 1 && d <= 90 ? d : null;
  });
  const [emAtraso, setEmAtraso] = useState(() => searchParams.get('overdue') === '1');
  const [offset, setOffset] = useState(0);

  const [rows, setRows] = useState<PlanRow[]>([]);
  const [total, setTotal] = useState(0);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState('');
  const [aberta, setAberta] = useState<PlanRow | null>(null);
  // Comunidade pedida pela URL (?community=, vindo de "Ver plano" no Crescimento)
  const alvoRef = useRef<string | null>(searchParams.get('community'));
  const pedidoRef = useRef(0);

  const carregarResumo = useCallback(async () => {
    setErroResumo('');
    try {
      const { data } = await api.get('/platform/plans/summary');
      setResumo(data && typeof data === 'object' ? data : null);
    } catch (e) {
      setResumo(null);
      setErroResumo(mensagemDeErro(e, 'Não foi possível carregar o resumo dos planos.'));
    }
  }, []);

  const carregarTiers = useCallback(async () => {
    setCarregandoTiers(true);
    setErroTiers('');
    try {
      const { data } = await api.get('/platform/tiers');
      setTiers(Array.isArray(data) ? data : []);
    } catch (e) {
      setTiers([]);
      setErroTiers(mensagemDeErro(e, 'Não foi possível carregar as faixas.'));
    } finally {
      setCarregandoTiers(false);
    }
  }, []);

  const carregar = useCallback(async () => {
    const meu = ++pedidoRef.current;
    setCarregando(true);
    setErro('');
    try {
      const params: Record<string, string | number> = { limit: LIMITE, offset };
      if (status) params.status = status;
      if (uf) params.state = uf;
      if (dioceseId) params.dioceseId = dioceseId;
      if (buscaAplicada) params.search = buscaAplicada;
      if (paroquia) params.parishId = paroquia.id;
      if (vencendoEm) params.endingInDays = vencendoEm;
      if (emAtraso) params.overdue = 1;
      const { data } = await api.get('/platform/plans', { params });
      if (meu !== pedidoRef.current) return;
      const lista: PlanRow[] = Array.isArray(data?.items) ? data.items : [];
      setRows(lista);
      setTotal(Number(data?.total) || 0);
      if (alvoRef.current) {
        const alvo = lista.find((r) => r.communityId === alvoRef.current);
        if (alvo) setAberta(alvo);
        alvoRef.current = null;
      }
    } catch (e) {
      if (meu !== pedidoRef.current) return;
      setRows([]);
      setTotal(0);
      setErro(mensagemDeErro(e, 'Não foi possível carregar os planos.'));
    } finally {
      if (meu === pedidoRef.current) setCarregando(false);
    }
  }, [status, uf, dioceseId, buscaAplicada, paroquia, vencendoEm, emAtraso, offset]);

  useEffect(() => {
    void carregarResumo();
    void carregarTiers();
  }, [carregarResumo, carregarTiers]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  // Dioceses do filtro: mesma fonte do mapa do território (só o SYSTEM_ADMIN chega aqui)
  useEffect(() => {
    api
      .get('/communities/map/dioceses', { params: uf ? { uf } : {} })
      .then((r) => setDioceses(Array.isArray(r.data) ? r.data : []))
      .catch(() => setDioceses([]));
    setDioceseId('');
  }, [uf]);

  // Filtro novo volta para a primeira página
  const mudarFiltro = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setOffset(0);
  };

  const trocarAba = (a: 'comunidades' | 'faixas') => {
    setAba(a);
    const p = new URLSearchParams(searchParams);
    if (a === 'faixas') p.set('tab', 'faixas');
    else p.delete('tab');
    setSearchParams(p, { replace: true });
  };

  /** Número clicado: abre a aba Comunidades já filtrada pelo que ele conta. */
  const abrirIndicador = (f: { status?: PlanStatus; vencendoEm?: number; emAtraso?: boolean }) => {
    setStatus(f.status ?? '');
    setVencendoEm(f.vencendoEm ?? null);
    setEmAtraso(!!f.emAtraso);
    setOffset(0);
    if (aba !== 'comunidades') trocarAba('comunidades');
  };

  const aoMudarPlano = (novo: PlanRow) => {
    setRows((atual) => atual.map((r) => (r.communityId === novo.communityId ? novo : r)));
    void carregarResumo();
    // A linha pode ter saído do filtro de status; recarrega a página atual
    void carregar();
  };

  const tierNome = useMemo(() => Object.fromEntries(tiers.map((t) => [t.key, t.name])), [tiers]);
  const by = resumo?.byStatus ?? {};
  const fim = Math.min(offset + rows.length, total);

  return (
    <div className="module-page platform-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}>
          <TitleIcon name="calice" />Planos
        </h1>
      </div>

      <div className="pf-libera">
        <strong>O que o plano libera:</strong> {O_QUE_O_PLANO_LIBERA}
      </div>

      {/* Mesma causa (ex.: rota ainda não publicada) não aparece duas vezes */}
      {erroResumo && erroResumo !== erro && <p className="pf-erro">{erroResumo}</p>}
      {resumo && (
        <>
          <section className="pf-kpis pf-kpis-5" aria-label="Resumo dos planos">
            <StatTile
              label="Pagantes"
              value={num(resumo.activePaying ?? by.ACTIVE ?? 0)}
              hint={
                typeof resumo.activeCourtesy === 'number'
                  ? resumo.activeCourtesy > 0
                    ? `+ ${num(resumo.activeCourtesy)} em cortesia/piloto (sem cobrança)`
                    : 'planos com cobrança'
                  : 'planos ativos'
              }
              onClick={() => abrirIndicador({ status: 'ACTIVE' })}
            />
            <StatTile label="Em teste" value={num(by.TRIAL ?? 0)} hint="teste gratuito em curso" onClick={() => abrirIndicador({ status: 'TRIAL' })} />
            <StatTile
              label="Teste vence em 15 dias"
              value={num(resumo.trialsEndingIn15d)}
              delta={resumo.trialsEndingIn15d > 0 ? { text: 'hora de conversar', tone: 'neutral' } : null}
              onClick={() => abrirIndicador({ vencendoEm: 15 })}
            />
            <StatTile
              label="Em atraso"
              value={num(resumo.periodOverdue ?? resumo.pastDue)}
              delta={(resumo.periodOverdue ?? resumo.pastDue) > 0 ? { text: 'período vencido', tone: 'bad' } : null}
              onClick={() => abrirIndicador({ emAtraso: true })}
            />
            <StatTile
              label="Receita mensal"
              value={brl(resumo.mrrCents)}
              hint={
                resumo.overdueMrrCents
                  ? `em dia; ${brl(resumo.overdueMrrCents)} vencidos na carência ficam de fora`
                  : 'planos pagos em dia, anual dividido por 12'
              }
            />
          </section>
          <p className="pf-meta pf-resumo-linha">
            {PLAN_STATUSES.map((s, i) => (
              <React.Fragment key={s}>
                {i > 0 && ' · '}
                {PLAN_STATUS_LABEL[s]}: <strong>{num(by[s] ?? 0)}</strong>
              </React.Fragment>
            ))}
          </p>
        </>
      )}

      <BloqueiosCard />

      <div className="module-tabs" role="tablist" aria-label="Planos">
        <button
          type="button"
          role="tab"
          aria-selected={aba === 'comunidades'}
          className={`tab-btn${aba === 'comunidades' ? ' active' : ''}`}
          onClick={() => trocarAba('comunidades')}
        >
          Comunidades
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={aba === 'faixas'}
          className={`tab-btn${aba === 'faixas' ? ' active' : ''}`}
          onClick={() => trocarAba('faixas')}
        >
          Faixas e preços
        </button>
      </div>

      {aba === 'faixas' ? (
        <FaixasEPrecos tiers={tiers} erro={erroTiers} carregando={carregandoTiers} onSaved={() => void carregarTiers()} />
      ) : (
        <section>
          <div className="pf-filtros">
            <select
              value={status}
              onChange={(e) => {
                setVencendoEm(null);
                setEmAtraso(false);
                mudarFiltro(setStatus)(e.target.value as PlanStatus | '');
              }}
              aria-label="Situação do plano"
            >
              <option value="">Todas as situações</option>
              {PLAN_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {PLAN_STATUS_LABEL[s]}
                </option>
              ))}
            </select>
            <select value={uf} onChange={(e) => mudarFiltro(setUf)(e.target.value)} aria-label="Estado">
              <option value="">Todos os estados</option>
              {UFS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
            {dioceses.length > 0 && (
              <select value={dioceseId} onChange={(e) => mudarFiltro(setDioceseId)(e.target.value)} aria-label="Diocese" className="pf-select-largo">
                <option value="">Todas as dioceses</option>
                {dioceses.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            )}
            <form
              className="pf-busca"
              onSubmit={(e) => {
                e.preventDefault();
                setBuscaAplicada(busca.trim());
                setOffset(0);
              }}
            >
              <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar comunidade, cidade ou paróquia" />
              <button type="submit">Buscar</button>
              {buscaAplicada && (
                <button
                  type="button"
                  className="pf-link"
                  onClick={() => {
                    setBusca('');
                    setBuscaAplicada('');
                    setOffset(0);
                  }}
                >
                  limpar
                </button>
              )}
            </form>
            {vencendoEm && (
              <button
                type="button"
                className="pf-btn pf-btn-mini on"
                onClick={() => mudarFiltro(setVencendoEm)(null)}
                aria-label="Tirar o filtro de testes que acabam logo"
              >
                Teste acaba em até {vencendoEm} dias <span aria-hidden="true">×</span>
              </button>
            )}
            {emAtraso && (
              <button
                type="button"
                className="pf-btn pf-btn-mini on"
                onClick={() => mudarFiltro(setEmAtraso)(false)}
                aria-label="Tirar o filtro de planos em atraso"
              >
                Em atraso (período vencido) <span aria-hidden="true">×</span>
              </button>
            )}
            {paroquia && (
              <button
                type="button"
                className="pf-btn pf-btn-mini on"
                onClick={() => mudarFiltro(setParoquia)(null)}
                aria-label={`Tirar o filtro da paróquia ${paroquia.name}`}
              >
                Paróquia: {paroquia.name} <span aria-hidden="true">×</span>
              </button>
            )}
          </div>

          {erro && (
            <p className="pf-erro">
              {erro}{' '}
              <button type="button" className="pf-link" onClick={() => void carregar()}>
                tentar de novo
              </button>
            </p>
          )}

          <div className="table-container">
            <table className="data-table pf-tabela-planos">
              <thead>
                <tr>
                  <th>Comunidade</th>
                  <th>Cidade/UF</th>
                  <th className="pf-num" title="Contas de usuário vinculadas à comunidade">Contas</th>
                  <th>Plano</th>
                  <th className="pf-num">Valor</th>
                  <th>Próximo marco</th>
                  <th aria-label="Ações" />
                </tr>
              </thead>
              <tbody>
                {!carregando && !erro && rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="pf-vazio">
                      Nenhuma comunidade com esse filtro.
                      {buscaAplicada && !paroquia && (
                        <small className="pf-sub">
                          A busca só encontra comunidades de paróquias que já usam o Parish (gestão aprovada, plano, uso ou
                          fiéis com conta). Paróquia ainda sem gestão: aprove a reivindicação primeiro ou veja em{' '}
                          <Link to="/admin/meu-plano">Plano e assinatura</Link>.
                        </small>
                      )}
                    </td>
                  </tr>
                )}
                {rows.map((r) => (
                  <tr key={r.communityId} className={aberta?.communityId === r.communityId ? 'pf-linha-on' : undefined}>
                    <td>
                      <strong className="pf-nome">{r.name}</strong>
                      <small className="pf-sub">
                        {r.parish?.name ?? '—'}
                        {r.diocese ? ` · ${r.diocese.name}` : ''}
                        {r.parish && paroquia?.id !== r.parish.id && (
                          <>
                            {' · '}
                            <button
                              type="button"
                              className="pf-link pf-link-mini"
                              onClick={() => r.parish && mudarFiltro(setParoquia)({ id: r.parish.id, name: r.parish.name })}
                            >
                              todas desta paróquia
                            </button>
                          </>
                        )}
                      </small>
                    </td>
                    <td className="pf-cidade">
                      {r.city}/{r.state}
                    </td>
                    <td className="pf-num">
                      {num(r.membersWithAccount)}
                      {r.overTierLimit && (
                        <small className="pf-sub pf-urgente" title={`${num(r.activeMembers ?? 0)} membros ativos`}>
                          acima da faixa
                        </small>
                      )}
                    </td>
                    <td>
                      <PlanBadge status={r.plan?.status} />
                      {r.pilot && (
                        <>
                          {' '}
                          <span className="ui-badge ui-badge--info">Piloto</span>
                        </>
                      )}
                      {r.plan?.tierKey && <small className="pf-sub">{tierNome[r.plan.tierKey] ?? r.plan.tierKey}</small>}
                    </td>
                    <td className="pf-num">
                      {r.plan?.priceCents != null && r.plan.status !== 'FREE' ? (
                        <>
                          {brl(r.plan.priceCents)}
                          {r.plan.billingCycle && <small className="pf-sub">{CYCLE_LABEL[r.plan.billingCycle]}</small>}
                        </>
                      ) : (
                        <span className="pf-mudo">—</span>
                      )}
                    </td>
                    <td>
                      <Marco plan={r.plan} />
                    </td>
                    <td className="pf-direita">
                      <button type="button" className="pf-btn pf-btn-mini" onClick={() => setAberta(r)}>
                        Gerenciar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="pf-paginacao">
            <span className="pf-mudo">
              {carregando ? 'Carregando…' : total > 0 ? `${num(offset + 1)}–${num(fim)} de ${num(total)}` : ''}
            </span>
            <div className="pf-acoes">
              <button type="button" className="pf-btn pf-btn-mini" disabled={offset === 0 || carregando} onClick={() => setOffset(Math.max(offset - LIMITE, 0))}>
                ← Anterior
              </button>
              <button type="button" className="pf-btn pf-btn-mini" disabled={fim >= total || carregando} onClick={() => setOffset(offset + LIMITE)}>
                Próxima →
              </button>
            </div>
          </div>
        </section>
      )}

      {aberta && <PainelDoPlano row={aberta} tiers={tiers} onClose={() => setAberta(null)} onChanged={aoMudarPlano} />}
    </div>
  );
};

export default PlansPage;
