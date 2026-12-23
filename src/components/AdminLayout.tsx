import React, { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ROLE_LABELS, useAuth } from '../contexts/AuthContext';
import UserPhotoAvatar from './UserPhotoAvatar';
import api from '../services/api';
import {
  currentPlanShowcase,
  installPlanErrorHandler,
  managesPlan,
  MY_PLAN_PATH,
  PLAN_FEATURES_PATH,
  PLAN_REQUIRED_EVENT,
  PLAN_SHOWCASE_EVENT,
  planFeaturePath,
  type PlanRequiredDetail,
} from '../services/planErrors';
import { FEATURE_CATALOG } from '../pages/plan/featureCatalog';
import { trackOnce, type AnalyticsEventName } from '../services/analytics';
import { refreshPlanEntitlements, usePlanEntitlements } from '../hooks/usePlanEntitlements';
import { useModuleAccess } from '../hooks/useModuleAccess';
import { COORDINATION_ROLES, canOpen } from './accessRules';
import ErrorBoundary from './ErrorBoundary';
import './AdminLayout.css';
import { displayEmail } from '../utils/displayEmail';

/** Aviso da plataforma (GET /announcements/active — saas-implantacao-29). */
interface PlatformAnnouncement {
  id: string;
  title: string;
  body: string;
  kind?: 'NEWS' | 'MAINTENANCE' | 'INCIDENT' | string;
  /** Fim da vigência (ISO); ausente ou nulo = sem fim */
  endsAt?: string | null;
}

const DISMISSED_KEY = 'parish.dismissedAnnouncements';
/** Intervalo mínimo entre duas consultas dos avisos da plataforma */
const ANNOUNCEMENTS_REFRESH_MS = 5 * 60_000;

/** Ids dos avisos dispensados neste navegador (localStorage pode falhar: aba privada etc.). */
function readDismissed(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeDismissed(ids: string[]) {
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(ids.slice(-100)));
  } catch {
    // sem armazenamento: o aviso some só nesta sessão
  }
}

/** Faixa "teste terminando" dispensada: para qual fim de teste e quando. */
interface TrialDismissal {
  until: string;
  at: string;
}

const TRIAL_DISMISSED_KEY = 'parish.trialBannerDismissed';
/** Nos últimos dias do teste a faixa dispensada volta (uma vez) */
const TRIAL_LAST_DAYS_MS = 3 * 24 * 60 * 60_000;

function readTrialDismissal(): TrialDismissal | null {
  try {
    const raw = JSON.parse(localStorage.getItem(TRIAL_DISMISSED_KEY) || 'null');
    return raw && typeof raw.until === 'string' && typeof raw.at === 'string' ? { until: raw.until, at: raw.at } : null;
  } catch {
    return null;
  }
}

function writeTrialDismissal(value: TrialDismissal) {
  try {
    localStorage.setItem(TRIAL_DISMISSED_KEY, JSON.stringify(value));
  } catch {
    // sem armazenamento: a faixa some só nesta sessão
  }
}

// Aviso amigável para 403 PLAN_REQUIRED/PLAN_SCOPE/PLAN_MEMBER_LIMIT (uma vez
// por app; o main.tsx já instala — aqui é só garantia, é idempotente)
installPlanErrorHandler();

/** Banner "teste até dd/mm": datas em pt-BR, sem hora. */
const dataCurta = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

/**
 * Selo dos itens da seção "Recursos do plano" (recurso pago bloqueado — só no modo "on").
 * Quem não é da equipe (fiel, voluntário) nunca paga: para ele o selo só diz que não está ativo.
 */
const PlanLock: React.FC<{ team: boolean }> = ({ team }) =>
  team ? (
    <span className="nav-plan-lock" title="Faz parte do plano completo">
      plano
      <span className="nav-sr"> completo — não ativo nesta comunidade</span>
    </span>
  ) : (
    <span className="nav-plan-lock" title="Ainda não ativo nesta comunidade">
      inativo
      <span className="nav-sr"> nesta comunidade</span>
    </span>
  );

/** Item do menu. `feature` = recurso do plano (contrato 1): bloqueado, vai para "Recursos do plano". */
interface NavItem {
  to: string;
  icon: string;
  label: string;
  show: boolean;
  feature?: string;
  /**
   * Rota "minha" (própria escala, próprias pastorais, turma do catequista): o
   * backend decide pela comunidade do recurso do usuário, não pela comunidade
   * principal — o item fica no menu e a vitrine só entra se a tela receber PLAN_REQUIRED.
   */
  soft?: boolean;
  highlight?: boolean;
  end?: boolean;
  /** Pendências ao lado do item (menu da Plataforma); 0 ou ausente = sem número */
  count?: number;
  /** Complemento do número para o leitor de tela (ex.: "pendentes") */
  countLabel?: string;
}

/** Pendências da plataforma (GET /platform/overview/pending). */
interface PlatformPending {
  claimsPending: number;
  leadsNew: number;
  suggestionsPending: number;
}

/** Contadores do menu da Plataforma: de 3 em 3 minutos, com a aba visível. */
const PENDING_REFRESH_MS = 3 * 60_000;

/** Telas medidas no uso do produto: rota (e as de baixo dela) → evento; `feature` = recurso do plano. */
const USAGE_PAGES: { to: string; event: AnalyticsEventName; feature?: string }[] = [
  { to: '/admin/dashboard', event: 'web_dashboard' },
  { to: '/admin/members', event: 'web_members' },
  { to: '/admin/schedules', event: 'web_schedules', feature: 'schedules' },
  { to: '/admin/catechesis', event: 'web_catechesis', feature: 'catechesis' },
  { to: '/admin/finance', event: 'web_finance', feature: 'finance' },
  { to: '/admin/pastorals/community', event: 'web_pastorals', feature: 'pastorals' },
  { to: '/admin/pastorals/my', event: 'web_pastorals', feature: 'pastorals' },
];

/** Título da aba fora das telas do menu (o mesmo do index.html). */
const DEFAULT_TITLE = 'Parish · Gestão paroquial';

/** GET /catechesis/my-access — fora do plano: a sondagem nunca acende o aviso de plano. */
interface CatechesisAccess {
  isCatechist: boolean;
  coordinatesCatechesis: boolean;
}

/**
 * Ícone católico da identidade v2.0. Os SVGs são traço em `currentColor`, então
 * usamos CSS mask para recolorir com a cor do item do menu (branco / destaque).
 */
const NavIcon: React.FC<{ name: string }> = ({ name }) => (
  <span
    className="nav-icon"
    aria-hidden="true"
    style={
      {
        WebkitMaskImage: `url('/icons/${name}.svg')`,
        maskImage: `url('/icons/${name}.svg')`,
        // Versão colorida (set v2.2 sem fundo) usada quando o item está ativo
        '--nav-icon-color': `url('/icons-color/${name}.svg')`,
      } as React.CSSProperties
    }
  />
);

const AdminLayout: React.FC = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const isSystemAdmin = user?.role === 'SYSTEM_ADMIN';

  // Matriz do SYSTEM_ADMIN (Configurações): módulos desativados para o papel
  // deste usuário somem do menu — e as rotas usam a MESMA regra (accessRules),
  // então o que não aparece aqui também não abre pela URL. Enquanto a matriz
  // não chega, os itens controlados por ela ficam ESCONDIDOS.
  const { modOn } = useModuleAccess(user?.role);
  const can = (key: Parameters<typeof canOpen>[1]) => canOpen(user, key, modOn);

  // Início: coordenação por papel OU quem coordena pastoral pelo vínculo
  // (papel VOLUNTEER/FAITHFUL — ux-dashboards-22)
  const canSeeDashboard = can('dashboard');
  // Coordenação por papel (módulos das Fases 3–4)
  const isCoordination = (COORDINATION_ROLES as readonly string[]).includes(user?.role ?? '');
  // Equipe (mesmo critério da vitrine): fala de plano. Fiel e voluntário nunca pagam —
  // para eles o recurso só "ainda não está ativo nesta comunidade"
  const seesPlanOffer = can('recursos');

  const displayName = user?.name || displayEmail(user?.email) || 'Usuário';

  // Plano da comunidade (/me/entitlements): recurso pago bloqueado sai da sua
  // seção e vai para "Recursos do plano", no fim do menu, abrindo a vitrine
  // (só no modo "on" — fora dele, e para quem tem acesso, nada muda)
  const { entitlements, isLocked, baseLocked, anyLocked, ready: planReady } = usePlanEntitlements();

  // Plano que MELHOROU em outro lugar (pagamento, teste pedido por outra pessoa,
  // ativação pela plataforma): ao voltar para a aba, confere de novo (no máximo 1 vez por minuto)
  useEffect(() => {
    if (!anyLocked) return;
    const onBack = () => {
      if (document.visibilityState === 'visible') refreshPlanEntitlements();
    };
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('focus', onBack);
    return () => {
      document.removeEventListener('visibilitychange', onBack);
      window.removeEventListener('focus', onBack);
    };
  }, [anyLocked]);

  // Aviso de recurso fora do plano (o interceptor dispara; some ao trocar de tela)
  const location = useLocation();
  const [planNotice, setPlanNotice] = useState<PlanRequiredDetail | null>(null);
  useEffect(() => {
    const onPlan = (event: Event) => setPlanNotice((event as CustomEvent<PlanRequiredDetail>).detail ?? null);
    window.addEventListener(PLAN_REQUIRED_EVENT, onPlan);
    return () => window.removeEventListener(PLAN_REQUIRED_EVENT, onPlan);
  }, []);
  useEffect(() => setPlanNotice(null), [location.pathname]);
  // Vitrine aberta no lugar da tela (PlanGate): a faixa do mesmo recurso repetiria o que ela já diz
  const [showcaseFeature, setShowcaseFeature] = useState<string | null>(currentPlanShowcase);
  useEffect(() => {
    // A tela (filha) monta antes: a vitrine pode ter entrado antes deste ouvinte existir
    setShowcaseFeature(currentPlanShowcase());
    const onShowcase = (event: Event) => setShowcaseFeature((event as CustomEvent<string | null>).detail ?? null);
    window.addEventListener(PLAN_SHOWCASE_EVENT, onShowcase);
    return () => window.removeEventListener(PLAN_SHOWCASE_EVENT, onShowcase);
  }, []);
  const showPlanNotice =
    !!planNotice && !(planNotice.code === 'PLAN_REQUIRED' && !!planNotice.feature && planNotice.feature === showcaseFeature);

  // Uso do produto (só agregados): abriu uma das telas medidas. A vitrine de um recurso
  // bloqueado (aberta no lugar da tela) não conta como uso. Só mede com o plano carregado:
  // antes disso nada aparece bloqueado, e a vitrine aberta direto (F5, favorito) contaria
  useEffect(() => {
    if (!planReady) return;
    const path = location.pathname;
    const page = USAGE_PAGES.find((item) => path === item.to || path.startsWith(`${item.to}/`));
    if (page && !(page.feature && isLocked(page.feature))) trackOnce(page.event);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, planReady]);

  // Avisos da plataforma (novidade, manutenção, incidente), dispensáveis por aviso. A aba
  // costuma ficar aberta o dia todo: consulta de novo ao trocar de tela e ao voltar para a
  // aba, no máximo uma vez a cada 5 minutos
  const [announcements, setAnnouncements] = useState<PlatformAnnouncement[]>([]);
  const [dismissed, setDismissed] = useState<string[]>(() => readDismissed());
  const announcementsLoad = useRef({ userId: '', at: 0, seq: 0 });
  useEffect(() => {
    const userId = user?.id;
    if (!userId) return undefined;
    const state = announcementsLoad.current;
    const load = () => {
      if (document.visibilityState === 'hidden') return;
      if (state.userId === userId && Date.now() - state.at < ANNOUNCEMENTS_REFRESH_MS) return;
      if (state.userId !== userId) setAnnouncements([]);
      state.userId = userId;
      state.at = Date.now();
      const seq = ++state.seq;
      api
        .get('/announcements/active')
        .then((res) => {
          if (seq !== state.seq) return;
          const list = Array.isArray(res.data) ? res.data : Array.isArray(res.data?.items) ? res.data.items : [];
          setAnnouncements(
            list.filter((a: any) => a && typeof a.id === 'string' && typeof a.title === 'string').slice(0, 5),
          );
        })
        .catch(() => {
          // Falha momentânea: os avisos que já estavam na tela ficam; tenta de novo na próxima troca de tela
          if (seq === state.seq) state.at = 0;
        });
    };
    load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [user?.id, location.pathname]);
  // Aviso que já passou do fim some sem esperar a próxima consulta
  const announcementsNow = Date.now();
  const visibleAnnouncements = announcements.filter(
    (a) => !dismissed.includes(a.id) && !(a.endsAt && new Date(a.endsAt).getTime() <= announcementsNow),
  );
  const dismissAnnouncement = (id: string) => {
    const next = [...readDismissed().filter((x) => x !== id), id];
    writeDismissed(next);
    setDismissed(next);
  };

  // "Meu plano": administração da paróquia (e diocese/plataforma, com seletor)
  const canSeeMyPlan = managesPlan(user?.role ?? '');

  // Banner "teste até dd/mm" nos 15 dias finais — para quem administra ou
  // coordena, e só com o bloqueio ligado (no modo log o fim do teste não muda nada)
  const trials = canSeeDashboard && !isSystemAdmin && entitlements?.enforcement === 'on' ? (entitlements.trialsEndingSoon ?? []) : [];
  // Uma frase só, pelo fim mais próximo (o teste é pedido por paróquia: as comunidades
  // costumam ter a mesma data), em vez de listar comunidade por comunidade
  const firstTrial = [...trials].sort((a, b) => a.trialEndsAt.localeCompare(b.trialEndsAt))[0] ?? null;
  const trialText = (() => {
    if (!firstTrial) return '';
    const fim = dataCurta(firstTrial.trialEndsAt);
    const outras = trials.length - 1;
    if (outras === 0) return `O teste do plano completo de ${firstTrial.communityName} vai até ${fim}.`;
    if (trials.every((t) => dataCurta(t.trialEndsAt) === fim)) return `O teste do plano completo das ${trials.length} comunidades vai até ${fim}.`;
    return `O teste do plano completo de ${firstTrial.communityName} vai até ${fim} (e o de outras ${outras} ${outras === 1 ? 'comunidade' : 'comunidades'}, logo depois).`;
  })();
  // Dispensada: some até os 3 últimos dias desse teste, quando volta uma vez
  const [trialDismissal, setTrialDismissal] = useState<TrialDismissal | null>(readTrialDismissal);
  const trialLastDays = firstTrial ? new Date(firstTrial.trialEndsAt).getTime() - TRIAL_LAST_DAYS_MS : 0;
  const trialDismissed =
    !!firstTrial &&
    !!trialDismissal &&
    trialDismissal.until === firstTrial.trialEndsAt &&
    (Date.now() < trialLastDays || new Date(trialDismissal.at).getTime() >= trialLastDays);
  const dismissTrial = () => {
    if (!firstTrial) return;
    const value = { until: firstTrial.trialEndsAt, at: new Date().toISOString() };
    writeTrialDismissal(value);
    setTrialDismissal(value);
  };

  // "Catequese" no menu: fiel/voluntário só se for CATEQUISTA (o backend lista só as
  // turmas dele); coordenador de pastoral só se coordenar a pastoral da Catequese ou
  // for catequista — o de outra pastoral encontraria a tela vazia
  const isBaseRole = user?.role === 'FAITHFUL' || user?.role === 'VOLUNTEER';
  const probesCatechesis = isBaseRole || user?.role === 'PASTORAL_COORDINATOR';
  const [catechesisAccess, setCatechesisAccess] = useState<CatechesisAccess | null>(null);
  useEffect(() => {
    setCatechesisAccess(null);
    if (!probesCatechesis) return undefined;
    let active = true;
    api
      .get<Partial<CatechesisAccess>>('/catechesis/my-access')
      .then(({ data }) => {
        if (active) setCatechesisAccess({ isCatechist: data?.isCatechist === true, coordinatesCatechesis: data?.coordinatesCatechesis === true });
      })
      .catch(() => {
        // Sem resposta: o coordenador de pastoral mantém o item (a própria tela decide), o fiel não
        if (active) setCatechesisAccess({ isCatechist: false, coordinatesCatechesis: user?.role === 'PASTORAL_COORDINATOR' });
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, user?.role]);
  const isCatechist = catechesisAccess?.isCatechist === true;
  const seesCatechesis = probesCatechesis ? isCatechist || catechesisAccess?.coordinatesCatechesis === true : isCoordination;

  // Celular: menu recolhido; fecha ao trocar de tela
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [location.pathname]);
  // Tocar no item da tela ATUAL não muda a rota: fecha no clique do próprio link
  const closeMenu = () => setMenuOpen(false);
  // Esc com o menu aberto fecha e devolve o foco ao botão "Menu"
  const menuToggleRef = useRef<HTMLButtonElement>(null);
  const onSidebarKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || !menuOpen) return;
    setMenuOpen(false);
    menuToggleRef.current?.focus();
  };

  // "Recursos do plano" começa recolhida (são até 18 itens: aberta, empurrava "Minha
  // paróquia" e a Conta para fora da tela); abre sozinha na vitrine de um recurso,
  // para o item da tela atual aparecer marcado
  const [planOpen, setPlanOpen] = useState(false);
  useEffect(() => {
    if (location.pathname.startsWith(`${PLAN_FEATURES_PATH}/`)) setPlanOpen(true);
  }, [location.pathname]);

  // Plataforma: número de pedidos, contatos e sugestões esperando ao lado do item do menu
  // (sem e-mail configurado, é o aviso que o dono vê no painel)
  const isPlatform = can('platform');
  const [pending, setPending] = useState<PlatformPending | null>(null);
  useEffect(() => {
    if (!isPlatform) {
      setPending(null);
      return;
    }
    let active = true;
    const positive = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
    const load = () => {
      if (document.visibilityState === 'hidden') return;
      api
        .get('/platform/overview/pending')
        .then(({ data }) => {
          if (!active) return;
          setPending({
            claimsPending: positive(data?.claimsPending),
            leadsNew: positive(data?.leadsNew),
            suggestionsPending: positive(data?.suggestionsPending),
          });
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, PENDING_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // Recarrega também ao trocar de tela (depois de analisar um pedido, o número acompanha)
  }, [isPlatform, location.pathname]);

  // ── Menu: mesma ordem de sempre; cada item pago leva a chave do recurso ──
  const role = user?.role ?? '';
  const managesCommunity = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR'].includes(role);
  const allSections: { label: string; items: NavItem[] }[] = [
    {
      label: 'Estrutura',
      items: [
        // Plataforma: o "Início" é a Visão geral; o painel das paróquias fica aqui, sem destaque
        { to: '/admin/dashboard', icon: 'biblia', label: 'Painel paroquial', show: isSystemAdmin && canSeeDashboard },
        { to: '/admin/dioceses', icon: 'diocese', label: 'Dioceses', show: can('dioceses') },
        { to: '/admin/parishes', icon: 'paroquia', label: 'Paróquias', show: can('parishes') },
        { to: '/admin/communities', icon: 'comunidade', label: 'Comunidades', show: can('communities') },
      ],
    },
    {
      label: 'Comunidade',
      items: [
        { to: '/admin/members', icon: 'membros', label: 'Membros', show: can('members') },
        // Ícone próprio: com o de Membros, os dois itens vizinhos ficavam iguais
        { to: '/admin/importar', icon: 'documento', label: 'Importar planilha', show: can('members') && managesCommunity },
        { to: '/admin/events', icon: 'calendario-liturgico', label: 'Eventos', show: can('events'), feature: 'events' },
        { to: '/admin/fixed-schedule', icon: 'missa-proxima', label: 'Agenda fixa', show: can('fixed-schedule') },
        // Plano grátis: pino e endereço das PRÓPRIAS comunidades (a plataforma usa o "Mapa do território")
        { to: '/admin/minha-localizacao', icon: 'igreja', label: 'Minha localização', show: can('minha-localizacao') && !isSystemAdmin },
        { to: '/admin/schedules', icon: 'escala', label: 'Escalas', show: can('schedules'), feature: 'schedules' },
        // Coordenador também é escalado: "Minha escala" vale para todos
        { to: '/admin/my-schedule', icon: 'escala', label: 'Minha escala', show: true, feature: 'schedules', soft: true },
        { to: '/admin/swaps', icon: 'trocas-escala', label: 'Trocas de escala', show: can('swaps'), feature: 'swaps' },
      ],
    },
    {
      label: 'Pastoral',
      items: [
        { to: '/admin/clergy-messages', icon: 'sacerdote', label: 'Palavra pastoral', show: can('clergy-messages'), feature: 'clergy-messages' },
        { to: '/admin/saints', icon: 'santo', label: 'Santos', show: can('saints') },
        // Coordenador de pastoral entra pelas "Minhas pastorais": a lista geral só lhe
        // mostraria botões que o servidor recusa (o detalhe continua abrindo por lá)
        {
          to: '/admin/pastorals/community',
          icon: 'pastoral',
          label: 'Pastorais',
          show: can('pastorals/community') && !(role === 'PASTORAL_COORDINATOR' && can('pastorals/my')),
          feature: 'pastorals',
        },
        { to: '/admin/pastorals/my', icon: 'pastoral', label: 'Minhas pastorais', show: can('pastorals/my'), feature: 'pastorals', soft: true, highlight: true },
        { to: '/admin/pastorals/global', icon: 'pastoral', label: 'Pastorais globais', show: can('pastorals/global') },
        // Fiel/voluntário CATEQUISTA entra pela turma dele; a coordenação, pela Catequese
        {
          to: '/admin/catechesis',
          icon: 'catequese',
          label: isCoordination ? 'Catequese' : 'Catequese (minha turma)',
          show: can('catechesis') && seesCatechesis,
          feature: 'catechesis',
          // Catequista de papel de base: só aparece com turma (o backend já liberou a turma dele)
          soft: !isCoordination,
          highlight: !isCoordination,
        },
        { to: '/admin/planning', icon: 'planejamento', label: 'Planejamento', show: isCoordination && can('planning'), feature: 'planning' },
        { to: '/admin/documents', icon: 'documento', label: 'Documentos', show: isCoordination && can('documents'), feature: 'documents' },
        { to: '/admin/formation', icon: 'ministro', label: 'Formação', show: isCoordination && can('formation'), feature: 'formation' },
        { to: '/admin/rooms', icon: 'espacos', label: 'Espaços', show: isCoordination && can('rooms'), feature: 'rooms' },
        { to: '/admin/visitation', icon: 'visitacao', label: 'Visitação', show: isCoordination && can('visitation'), feature: 'visitation' },
      ],
    },
    {
      label: 'Gestão',
      items: [
        { to: '/admin/finance', icon: 'dizimo', label: 'Financeiro', show: can('finance'), feature: 'finance' },
        { to: '/admin/sacrament-processes', icon: 'cruz', label: 'Preparação de sacramentos', show: can('sacrament-processes'), feature: 'sacrament-processes' },
        { to: '/admin/users', icon: 'usuarios', label: 'Usuários', show: can('users') },
        { to: '/admin/audit', icon: 'rosario', label: 'Auditoria', show: can('audit') },
        { to: MY_PLAN_PATH, icon: 'calice', label: 'Meu plano', show: canSeeMyPlan && !isSystemAdmin },
        { to: '/admin/minha-paroquia', icon: 'paroquia', label: 'Minha paróquia', show: role === 'PARISH_ADMIN' },
        { to: '/admin/settings', icon: 'planejamento', label: 'Configurações', show: can('settings') },
      ],
    },
    {
      label: 'Plataforma',
      items: [
        { to: '/admin/platform', icon: 'planejamento', label: 'Visão geral', show: can('platform'), end: true },
        { to: '/admin/platform/claims', icon: 'paroquia', label: 'Reivindicações', show: can('platform'), count: pending?.claimsPending, countLabel: 'aguardando análise' },
        { to: '/admin/platform/leads', icon: 'usuarios', label: 'Leads', show: can('platform'), count: pending?.leadsNew, countLabel: 'novos' },
        { to: '/admin/map', icon: 'comunidade', label: 'Mapa do território', show: can('platform') },
        { to: '/admin/platform/suggestions', icon: 'eucaristia', label: 'Sugestões dos fiéis', show: can('platform'), count: pending?.suggestionsPending, countLabel: 'aguardando análise' },
        { to: '/admin/platform/growth', icon: 'membros', label: 'Crescimento', show: can('platform') },
        { to: '/admin/platform/plans', icon: 'calice', label: 'Planos', show: can('platform') },
        { to: '/admin/platform/usage', icon: 'calendario-liturgico', label: 'Uso do produto', show: can('platform') },
        { to: '/admin/platform/announcements', icon: 'adoracao', label: 'Avisos aos clientes', show: can('platform') },
      ],
    },
    {
      label: 'Conta',
      items: [
        { to: '/admin/account', icon: 'oracao', label: 'Minha conta', show: true },
        { to: '/admin/security', icon: 'sino', label: 'Segurança', show: true },
        // Direitos do titular (LGPD): consentimentos, exportação e exclusão — todos os papéis
        { to: '/admin/my-data', icon: 'vela', label: 'Privacidade', show: true },
      ],
    },
  ];
  const isItemLocked = (item: NavItem) => !!item.feature && !item.soft && isLocked(item.feature);
  // Rota "minha" fora do plano da comunidade principal: o item fica (a escala ou a turma
  // pode ser de outra comunidade, com plano), mas com o selo e no fim da seção
  const isSoftLocked = (item: NavItem) => !!item.feature && !!item.soft && baseLocked(item.feature);
  // Plataforma: o dono trabalha nela — a seção vem primeiro, sem rolar o menu a cada troca
  const orderedSections = isSystemAdmin
    ? [...allSections.filter((section) => section.label === 'Plataforma'), ...allSections.filter((section) => section.label !== 'Plataforma')]
    : allSections;
  // Seções só com o que abre de verdade (no plano grátis, o painel fica enxuto)
  const sections = orderedSections.map((section) => {
    const open = section.items.filter((item) => item.show && !isItemLocked(item));
    return {
      label: section.label,
      items: [...open.filter((item) => !isSoftLocked(item)), ...open.filter((item) => isSoftLocked(item))],
    };
  });

  // Nome da tela atual (item do menu mais específico que contém a rota): título da aba
  const routeLabels = [
    ...(canSeeDashboard ? [{ to: '/admin/dashboard', label: isSystemAdmin ? 'Painel paroquial' : 'Início' }] : []),
    ...allSections.flatMap((section) => section.items.filter((item) => item.show)),
    { to: PLAN_FEATURES_PATH, label: 'Recursos do plano' },
    ...FEATURE_CATALOG.map((feature) => ({ to: planFeaturePath(feature.key), label: feature.name })),
  ];
  const currentLabel =
    routeLabels
      .filter((item) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`))
      .sort((a, b) => b.to.length - a.to.length)[0]?.label ?? null;
  // Recursos bloqueados que a pessoa teria no menu: um item por recurso, na ordem do catálogo
  const lockedKeys = new Set(
    allSections.flatMap((section) => section.items.filter((item) => item.show && isItemLocked(item)).map((item) => item.feature as string)),
  );
  const lockedFeatures = FEATURE_CATALOG.filter((feature) => lockedKeys.has(feature.key));

  // Cada aba com o nome da tela (várias abas abertas deixam de ter o mesmo título)
  useEffect(() => {
    document.title = currentLabel ? `${currentLabel} · Parish` : DEFAULT_TITLE;
  }, [currentLabel]);
  useEffect(
    () => () => {
      document.title = DEFAULT_TITLE;
    },
    [],
  );

  // Troca de tela: o foco que ficou no link do menu (ou se perdeu) vai para o conteúdo,
  // e o leitor de tela passa a ler a tela nova. Não mexe se a própria tela já pôs o
  // foco num campo, nem no primeiro carregamento
  const mainRef = useRef<HTMLElement>(null);
  const firstRoute = useRef(true);
  useEffect(() => {
    if (firstRoute.current) {
      firstRoute.current = false;
      return;
    }
    const active = document.activeElement;
    if (!active || active === document.body || active.closest('.sidebar')) mainRef.current?.focus({ preventScroll: true });
  }, [location.pathname]);

  // Item da tela atual sempre à vista no menu (a lista da Plataforma é longa)
  useEffect(() => {
    document.querySelector('#sidebar-menu .nav-link.active')?.scrollIntoView({ block: 'nearest' });
  }, [location.pathname, planOpen]);

  return (
    <div className="admin-layout">
      {/* Sem mudar o endereço (o # entraria na URL da tela): só leva o foco ao conteúdo */}
      <a
        className="ui-skip-link"
        href="#conteudo"
        onClick={(event) => {
          event.preventDefault();
          mainRef.current?.focus();
        }}
      >
        Pular para o conteúdo
      </a>
      <aside className={`sidebar${menuOpen ? ' is-open' : ''}`} onKeyDown={onSidebarKeyDown}>
        <div className="sidebar-header">
          <div className="sidebar-brand">
            <img src="/brand/parish-simbolo-cor.svg" alt="" className="sidebar-logo-mark" />
            <span className="sidebar-logo-word">Parish</span>
            {/* Celular: o menu fica recolhido acima do conteúdo e abre por este botão */}
            <button
              ref={menuToggleRef}
              type="button"
              className="sidebar-menu-toggle"
              aria-expanded={menuOpen}
              aria-controls="sidebar-menu"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <span aria-hidden="true">{menuOpen ? '✕' : '☰'}</span> Menu
            </button>
          </div>
          <Link to="/admin/account" className="sidebar-user" onClick={closeMenu} title="Minha conta" aria-label={`Minha conta: ${displayName}`}>
            <div className="sidebar-user-top">
              <UserPhotoAvatar userId={user?.id} name={displayName} size={40} className="sidebar-user-avatar" />
              <div className="sidebar-user-info">
                <span className="sidebar-user-name" title={displayName}>{displayName}</span>
                <span className="sidebar-user-email" title={displayEmail(user?.email)}>{displayEmail(user?.email)}</span>
              </div>
            </div>
            <span className="sidebar-user-role">{ROLE_LABELS[user?.role ?? ''] ?? user?.role}</span>
          </Link>
        </div>

        <nav className="sidebar-nav" id="sidebar-menu" aria-label="Menu do painel">
          {canSeeDashboard && !isSystemAdmin && (
            <NavLink to="/admin/dashboard" className="nav-link highlight" onClick={closeMenu}>
              <NavIcon name="biblia" /> Início
            </NavLink>
          )}
          {sections.map((section) =>
            section.items.length === 0 || section.label === 'Conta' ? null : (
              <React.Fragment key={section.label}>
                <span className="nav-section-label">{section.label}</span>
                {section.items.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.end} className={`nav-link${item.highlight ? ' highlight' : ''}`} onClick={closeMenu}>
                    <NavIcon name={item.icon} /> {item.label}
                    {isSoftLocked(item) && <PlanLock team={seesPlanOffer} />}
                    {!!item.count && (
                      <span className="nav-count">
                        {item.count > 99 ? '99+' : item.count}
                        {item.countLabel && <span className="nav-sr"> {item.countLabel}</span>}
                      </span>
                    )}
                  </NavLink>
                ))}
              </React.Fragment>
            ),
          )}

          {/* Plano grátis: os recursos do plano completo não somem — ficam aqui,
              com o selo, e abrem a vitrine do recurso (não a tela que daria erro) */}
          {lockedFeatures.length > 0 && (
            <>
              <details
                className="nav-plan-group"
                open={planOpen}
                onToggle={(event) => setPlanOpen((event.currentTarget as HTMLDetailsElement).open)}
              >
                <summary className="nav-section-label nav-section-label--plan">
                  {seesPlanOffer ? 'Recursos do plano' : 'Ainda não ativos'} <span className="nav-plan-count">{lockedFeatures.length}</span>
                </summary>
                {lockedFeatures.map((feature) => (
                  <NavLink key={feature.key} to={planFeaturePath(feature.key)} className="nav-link nav-link--plan" onClick={closeMenu}>
                    <NavIcon name={feature.icon} /> {feature.name}
                    <PlanLock team={seesPlanOffer} />
                  </NavLink>
                ))}
              </details>
              {/* Sempre à vista, mesmo com a lista recolhida */}
              {seesPlanOffer && (
                <NavLink to={PLAN_FEATURES_PATH} end className="nav-link nav-link--plan-all" onClick={closeMenu}>
                  <NavIcon name="calice" /> Conheça o plano completo
                </NavLink>
              )}
            </>
          )}

          {/* Conta fica por último: a vitrine do plano vem antes, à vista */}
          {sections.map((section) =>
            section.items.length === 0 || section.label !== 'Conta' ? null : (
              <React.Fragment key={section.label}>
                <span className="nav-section-label">{section.label}</span>
                {section.items.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.end} className={`nav-link${item.highlight ? ' highlight' : ''}`} onClick={closeMenu}>
                    <NavIcon name={item.icon} /> {item.label}
                  </NavLink>
                ))}
                {/* Página pública de suporte (contato e perguntas frequentes), em outra aba para não perder a tela */}
                <a href="/suporte" target="_blank" rel="noopener noreferrer" className="nav-link" onClick={closeMenu}>
                  <NavIcon name="confissao" /> Ajuda
                  <span className="nav-sr"> (abre em outra aba)</span>
                </a>
              </React.Fragment>
            ),
          )}

        </nav>

        <div className="sidebar-footer">
          <button onClick={handleLogout} className="logout-btn">
            <span>Sair da conta</span>
            <span aria-hidden="true">→</span>
          </button>
        </div>
      </aside>

      <main className="main-content" id="conteudo" tabIndex={-1} ref={mainRef}>
        {visibleAnnouncements.map((a) => (
          <div
            key={a.id}
            className={`platform-announcement platform-announcement-${String(a.kind ?? 'NEWS').toLowerCase()}`}
            role={a.kind === 'INCIDENT' ? 'alert' : 'status'}
          >
            <div className="platform-announcement-text">
              <strong>{a.title}</strong>
              {a.body && <span>{a.body}</span>}
            </div>
            <button
              type="button"
              className="plan-banner-close"
              onClick={() => dismissAnnouncement(a.id)}
              aria-label={`Dispensar o aviso: ${a.title}`}
            >
              ×
            </button>
          </div>
        ))}
        {firstTrial && !trialDismissed && (
          <div className="plan-banner plan-banner-trial" role="status">
            <span>
              {trialText} Depois, {trials.length === 1 ? 'a comunidade volta' : 'as comunidades voltam'} ao plano grátis, sem
              perder nenhum dado.
              {canSeeMyPlan && (
                <>
                  {' '}
                  <Link to={MY_PLAN_PATH} className="plan-banner-link">
                    Ver meu plano
                  </Link>
                </>
              )}
            </span>
            <button type="button" className="plan-banner-close" onClick={dismissTrial} aria-label="Dispensar o aviso do fim do teste">
              ×
            </button>
          </div>
        )}
        {planNotice && showPlanNotice && (
          <div className="plan-banner" role="alert">
            <span>
              {planNotice.message}
              {planNotice.action && (
                <>
                  {' '}
                  <Link to={planNotice.action.href} className="plan-banner-link">
                    {planNotice.action.label}
                  </Link>
                </>
              )}
            </span>
            <button type="button" className="plan-banner-close" onClick={() => setPlanNotice(null)} aria-label="Fechar aviso">
              ×
            </button>
          </div>
        )}
        {/* Erro numa tela não derruba o painel: o menu fica e a tela mostra
            "Algo deu errado" com recarregar (trocar de tela limpa o erro) */}
        <ErrorBoundary resetKey={location.pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
};

export default AdminLayout;
