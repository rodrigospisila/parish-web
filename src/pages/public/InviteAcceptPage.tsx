import React, { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import axios from 'axios';
import PublicFrame, {
  publicApi,
  publicMessage,
  sessionAccount,
  sessionAccountLabel,
  sessionAuthHeader,
} from '../../components/team/PublicFrame';
import { httpStatus, shortDate } from '../../components/team/teamApi';
import { maskBrPhone, phoneForApi, whatsappNumber } from '../../utils/phone';
import { SUPPORT_EMAIL, SUPPORT_WHATSAPP_LABEL, supportWhatsappUrl } from './LandingSupport';
import { api, SESSION_ENDED_EVENT } from '../../services/api';

/**
 * Aceitar convite de equipe (Onda 1 — contrato C2; ux-acesso-05/29).
 * Rota pública: /convite/:token
 *
 * A pessoa confere quem convidou, cria a PRÓPRIA senha e aceita os termos. A
 * resposta do aceite é o mesmo corpo do POST /auth/login: a sessão é gravada
 * do mesmo jeito que o AuthContext grava no login (token, refreshToken e
 * user no localStorage) e a página recarrega no painel — o AuthProvider lê a
 * sessão no boot e o perfil é atualizado pelo /users/me.
 *
 * Com uma conta já conectada neste navegador, o convite pode ser aplicado
 * NELA (o servidor ignora senha, celular e e-mail nesse caso): o formulário
 * só pede o nome e o aceite, e diz que a senha continua a mesma. "Criar um
 * acesso novo" manda o pedido sem o Bearer.
 */

interface InviteInfo {
  role: string;
  roleLabel?: string | null;
  parishName?: string | null;
  communityName?: string | null;
  dioceseName?: string | null;
  name?: string | null;
  emailMasked?: string | null;
  phoneMasked?: string | null;
  expiresAt?: string | null;
  invitedByName?: string | null;
}

interface LoginBody {
  requiresTwoFactor?: boolean;
  accessToken?: string;
  refreshToken?: string;
  user?: Record<string, unknown>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;

const SESSION_EXPIRED_MESSAGE =
  'Sua sessão neste navegador expirou. Entre de novo e abra este link outra vez para usar a sua conta — ou crie um acesso novo abaixo.';

/** Só o que vale também no plano grátis (toda paróquia nova entra nele): escalas, dízimo etc. dependem do plano. */
const ROLE_WELCOME: Record<string, string> = {
  PARISH_ADMIN:
    'Você vai cuidar da paróquia no painel: horários de missa e de confissão, membros, localização das igrejas e equipe.',
  COMMUNITY_COORDINATOR:
    'Você vai cuidar da comunidade no painel: horários de missa e de confissão, membros e localização da igreja.',
  PASTORAL_COORDINATOR: 'Você vai entrar na equipe da comunidade como coordenador(a) de pastoral.',
  VOLUNTEER: 'Você vai fazer parte da equipe de voluntários da comunidade.',
  FAITHFUL: 'Você vai acompanhar os horários de missa e de confissão e a vida da comunidade.',
};

/** Papéis do dia a dia no app: depois do aceite, a tela orienta a baixar o app em vez de abrir o painel. */
const APP_ROLES = new Set(['VOLUNTEER', 'FAITHFUL']);

interface AppLinks {
  iosUrl: string | null;
  androidUrl: string | null;
}

/** Corpo do erro da API (código e campos extras do 409/410 do convite). */
function errorBody(error: unknown): { code?: unknown; holder?: unknown; supportEmail?: unknown } {
  if (!axios.isAxiosError(error)) return {};
  const data: unknown = error.response?.data;
  return data && typeof data === 'object' ? (data as { code?: unknown; holder?: unknown; supportEmail?: unknown }) : {};
}

/** Convite de titular vencido (410 INVITE_EXPIRED com holder): o e-mail da equipe do Parish para pedir outro link. */
function holderSupportEmail(error: unknown): string {
  const body = errorBody(error);
  if (body.code !== 'INVITE_EXPIRED' || body.holder !== true) return '';
  return typeof body.supportEmail === 'string' && body.supportEmail.trim() ? body.supportEmail.trim() : SUPPORT_EMAIL;
}

/** Força simples da senha (só orientação; a regra é a do servidor). */
function passwordStrength(value: string): { label: string; tone: string } | null {
  if (!value) return null;
  let score = 0;
  if (value.length >= MIN_PASSWORD) score++;
  if (value.length >= 12) score++;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score++;
  if (/\d/.test(value)) score++;
  if (/[^A-Za-z0-9]/.test(value)) score++;
  if (value.length < MIN_PASSWORD) return { label: `Curta: use pelo menos ${MIN_PASSWORD} caracteres`, tone: '#b42318' };
  if (score <= 2) return { label: 'Fraca', tone: '#b54708' };
  if (score === 3) return { label: 'Boa', tone: '#075aa9' };
  return { label: 'Forte', tone: '#17643a' };
}

/** Grava a sessão como o AuthContext faz depois do POST /auth/login. */
function storeSession(data: LoginBody): boolean {
  if (!data?.accessToken || !data.user) return false;
  localStorage.setItem('token', data.accessToken);
  if (data.refreshToken) localStorage.setItem('refreshToken', data.refreshToken);
  else localStorage.removeItem('refreshToken');
  localStorage.setItem('user', JSON.stringify(data.user));
  axios.defaults.headers.common['Authorization'] = `Bearer ${data.accessToken}`;
  return true;
}

const InviteAcceptPage: React.FC = () => {
  const { token = '' } = useParams<{ token: string }>();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [gone, setGone] = useState('');
  /** Convite de titular vencido: e-mail da equipe do Parish (vazio nos demais casos) */
  const [goneHolderEmail, setGoneHolderEmail] = useState('');
  const [loadError, setLoadError] = useState('');

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const formErrorRef = useRef<HTMLDivElement>(null);
  /** Conta cada aviso mostrado: o mesmo texto repetido também rola até o aviso */
  const [formErrorSeq, setFormErrorSeq] = useState(0);
  const showFormError = (message: string) => {
    setFormError(message);
    setFormErrorSeq((n) => n + 1);
  };
  /** 409 INVITE_ACCOUNT_EXISTS ou sessão vencida: oferece entrar e voltar ao convite */
  const [offerLoginBack, setOfferLoginBack] = useState(false);
  const [done, setDone] = useState(false);
  /** Convite aceito numa conta com verificação em duas etapas: a entrada termina no login */
  const [needsLogin, setNeedsLogin] = useState(false);
  /** Voluntário ou fiel: depois do aceite, a orientação para usar o app */
  const [showAppStep, setShowAppStep] = useState(false);
  const [appLinks, setAppLinks] = useState<AppLinks | null>(null);

  const [account, setAccount] = useState(() => sessionAccount());
  /** Aplicar o convite na conta conectada (Bearer) em vez de criar outra */
  const [useOwnAccount, setUseOwnAccount] = useState(() => !!account);
  /** O servidor recusou a sessão deste navegador com a página aberta */
  const [sessionEnded, setSessionEnded] = useState(false);

  // Sessão recusada (services/api limpa o armazenamento e avisa): a tela deixa de
  // dizer "conectado(a) como…" e não manda mais o Bearer vencido
  useEffect(() => {
    if (done || !account) return;
    const onSessionEnded = () => {
      setAccount(null);
      setUseOwnAccount(false);
      setSessionEnded(true);
    };
    window.addEventListener(SESSION_ENDED_EVENT, onSessionEnded);
    return () => window.removeEventListener(SESSION_ENDED_EVENT, onSessionEnded);
  }, [done, account]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    publicApi
      .get<InviteInfo>(`/public/invites/${encodeURIComponent(token)}`)
      .then(({ data }) => {
        if (cancelled) return;
        setInfo(data);
        setName((current) => current || data.name || account?.name || '');
      })
      .catch((error) => {
        if (cancelled) return;
        const status = httpStatus(error);
        if (status === 410 || status === 404) {
          setGone(publicMessage(error, 'Este convite não vale mais.'));
          setGoneHolderEmail(holderSupportEmail(error));
        } else {
          setLoadError(publicMessage(error, 'Não foi possível abrir o convite. Tente de novo em instantes.'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    const previous = document.title;
    const lugar = info?.parishName || info?.dioceseName;
    document.title = lugar ? `Convite — ${lugar}` : 'Convite — Parish';
    return () => {
      document.title = previous;
    };
  }, [info]);

  // O aviso fica junto do botão; no celular ainda pode estar fora da tela: rola até ele
  useEffect(() => {
    if (!formErrorSeq) return;
    formErrorRef.current?.scrollIntoView({ block: 'center' });
    formErrorRef.current?.focus({ preventScroll: true });
  }, [formErrorSeq]);

  // Links das lojas só quando a tela de "baixe o app" aparece
  useEffect(() => {
    if (!showAppStep) return;
    let cancelled = false;
    publicApi
      .get('/public/app-config', { timeout: 10_000 })
      .then(({ data }) => {
        if (cancelled || !data || typeof data !== 'object') return;
        const safe = (u: unknown) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : null);
        setAppLinks({ iosUrl: safe(data.iosUrl), androidUrl: safe(data.androidUrl) });
      })
      .catch(() => {
        if (!cancelled) setAppLinks({ iosUrl: null, androidUrl: null });
      });
    return () => {
      cancelled = true;
    };
  }, [showAppStep]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setFormError('');
    setOfferLoginBack(false);
    if (name.trim().length < 3) return showFormError('Informe o seu nome completo.');
    const withSession = useOwnAccount && !!account;
    const phoneValue = phoneForApi(phone);
    if (!withSession) {
      if (phone.trim() && !whatsappNumber(phone)) return showFormError('Confira o celular: DDD + número.');
      if (email.trim() && !EMAIL_RE.test(email.trim())) return showFormError('Confira o e-mail digitado.');
      // Em branco, o servidor usa o celular ou o e-mail do próprio convite
      if (!phoneValue && !email.trim() && !info?.phoneMasked && !info?.emailMasked) {
        return showFormError('Informe o celular (ou um e-mail): é com ele que você vai entrar.');
      }
      if (password.length < MIN_PASSWORD) return showFormError(`A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.`);
      if (password !== confirmPassword) return showFormError('As duas senhas não são iguais.');
    }
    if (!acceptTerms) return showFormError('Para continuar, aceite os Termos de Uso e a Política de Privacidade.');
    if (withSession && !sessionAuthHeader().Authorization) {
      // A sessão foi encerrada (em outra aba) depois que a página abriu
      setUseOwnAccount(false);
      setOfferLoginBack(true);
      return showFormError(SESSION_EXPIRED_MESSAGE);
    }

    setSubmitting(true);
    try {
      const url = `/public/invites/${encodeURIComponent(token)}/accept`;
      let data: LoginBody;
      if (withSession) {
        // Conta conectada (fiel, voluntário, coordenação ou administração): o servidor aplica o papel nela e
        // ignora senha/celular/e-mail. Vai pelo `api`: com o token vencido ele renova a sessão e repete.
        ({ data } = await api.post<LoginBody>(url, { name: name.trim(), acceptTerms: true }));
      } else {
        const body: Record<string, unknown> = { name: name.trim(), password, acceptTerms: true };
        if (phoneValue) body.phone = phoneValue;
        if (email.trim()) body.email = email.trim();
        // Acesso novo: sem o Bearer (nunca liga o convite à conta conectada)
        ({ data } = await publicApi.post<LoginBody>(url, body));
      }
      if (data?.requiresTwoFactor) {
        // Conta existente com verificação em duas etapas: o convite já valeu, a entrada termina no login
        setDone(true);
        setNeedsLogin(true);
        return;
      }
      const stored = storeSession(data);
      setDone(true);
      if (info && APP_ROLES.has(info.role)) {
        // Uso do dia a dia é no app: orienta a baixar em vez de cair no painel
        setShowAppStep(true);
        return;
      }
      // Recarrega no painel: o AuthProvider lê a sessão gravada no boot
      if (stored) window.location.replace('/admin');
    } catch (error) {
      const status = httpStatus(error);
      if (status === 410) {
        setGone(publicMessage(error, 'Este convite não vale mais.'));
        setGoneHolderEmail(holderSupportEmail(error));
        return;
      }
      if (status === 409 && errorBody(error).code === 'INVITE_ACCOUNT_EXISTS') {
        setOfferLoginBack(true);
      }
      if (status === 401 && useOwnAccount) {
        // Sessão deste navegador venceu: não dá para usar a conta sem entrar de novo
        setUseOwnAccount(false);
        setOfferLoginBack(true);
        showFormError(SESSION_EXPIRED_MESSAGE);
        return;
      }
      showFormError(publicMessage(error, 'Não foi possível criar o seu acesso. Tente de novo em instantes.'));
    } finally {
      setSubmitting(false);
    }
  };

  const where = info ? [info.communityName, info.parishName || info.dioceseName].filter(Boolean).join(' · ') : '';
  const placeName = info?.parishName || info?.dioceseName || 'Parish';
  const strength = passwordStrength(password);
  const withSession = useOwnAccount && !!account;

  if (loading) {
    return (
      <PublicFrame kicker="Convite" title="Parish">
        <section className="donate-card donate-center donate-muted" role="status">
          Abrindo o convite…
        </section>
      </PublicFrame>
    );
  }

  if (gone) {
    return (
      <PublicFrame kicker="Convite" title="Este convite não vale mais">
        <section className="donate-card">
          <div className="donate-alert is-warning" role="alert">
            {gone}
          </div>
          {goneHolderEmail ? (
            <p className="donate-muted">
              Convites valem por 7 dias e só podem ser usados uma vez. Fale com a equipe do Parish para receber um link
              novo: <a href={`mailto:${goneHolderEmail}`}>{goneHolderEmail}</a>
              {supportWhatsappUrl() && (
                <>
                  {' '}
                  ou WhatsApp{' '}
                  <a
                    href={supportWhatsappUrl('Olá! O meu convite de administração da paróquia venceu. Podem mandar um link novo?') ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {SUPPORT_WHATSAPP_LABEL}
                  </a>
                </>
              )}
              .
            </p>
          ) : (
            <p className="donate-muted">
              Convites valem por 7 dias e só podem ser usados uma vez. Peça um novo link a quem convidou você (a
              secretaria ou a coordenação da paróquia).
            </p>
          )}
          <p className="donate-muted">
            Já criou o seu acesso? <Link to="/login">Entre com o seu celular ou e-mail</Link>.
          </p>
        </section>
      </PublicFrame>
    );
  }

  if (loadError || !info) {
    return (
      <PublicFrame kicker="Convite" title="Parish">
        <section className="donate-card">
          <div className="donate-alert is-error" role="alert">
            {loadError || 'Convite não encontrado.'}
          </div>
          <p className="donate-muted">
            Precisa de ajuda? Escreva para <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
          </p>
        </section>
      </PublicFrame>
    );
  }

  const roleLabel = info.roleLabel || info.role;

  if (showAppStep) {
    const hasStore = !!(appLinks?.iosUrl || appLinks?.androidUrl);
    return (
      <PublicFrame kicker="Convite" title={placeName} subtitle={info.communityName}>
        <section className="donate-card">
          <div className="donate-status">
            <span className="donate-status-badge tone-declared">{withSession ? 'Convite aceito' : 'Acesso criado'}</span>
            <h2 className="donate-status-title">Agora é pelo app Parish</h2>
            <p className="donate-muted">
              {withSession
                ? 'Entre no app com a sua conta de sempre (celular ou e-mail e a mesma senha).'
                : 'Entre no app com o celular (ou o e-mail) e a senha que você acabou de criar.'}{' '}
              Lá você acompanha {info.role === 'VOLUNTEER' ? 'as suas escalas, confirma presença e pede trocas' : 'os horários, os avisos e a vida da comunidade'}.
            </p>
          </div>
          {appLinks === null ? (
            <p className="donate-muted donate-center" role="status">
              Buscando os links do app…
            </p>
          ) : hasStore ? (
            <div className="donate-actions is-row">
              {appLinks.iosUrl && (
                <a className="donate-btn" href={appLinks.iosUrl} target="_blank" rel="noopener noreferrer">
                  Baixar para iPhone
                </a>
              )}
              {appLinks.androidUrl && (
                <a className="donate-btn" href={appLinks.androidUrl} target="_blank" rel="noopener noreferrer">
                  Baixar para Android
                </a>
              )}
            </div>
          ) : (
            <p className="donate-muted">
              O app Parish está chegando às lojas. Enquanto isso, você pode usar o Parish pelo navegador.
            </p>
          )}
          <p className="donate-hint donate-center" style={{ marginTop: 12 }}>
            {/* Recarrega a página: o AuthProvider lê a sessão gravada no aceite */}
            <a href="/admin">Abrir no navegador</a>
          </p>
        </section>
      </PublicFrame>
    );
  }

  return (
    <PublicFrame kicker="Você recebeu um convite" title={placeName} subtitle={info.communityName}>
      <section className="donate-card">
        <h2 className="donate-section-title">
          {info.invitedByName ? `${info.invitedByName} convidou você` : 'Você foi convidado(a)'} para o Parish
        </h2>
        <dl className="donate-details">
          <dt>Papel</dt>
          <dd>{roleLabel}</dd>
          {where && (
            <>
              <dt>Onde</dt>
              <dd>{where}</dd>
            </>
          )}
          {info.expiresAt && (
            <>
              <dt>Válido até</dt>
              <dd>{shortDate(info.expiresAt)}</dd>
            </>
          )}
        </dl>
        {ROLE_WELCOME[info.role] && <p className="donate-muted" style={{ marginBottom: 0 }}>{ROLE_WELCOME[info.role]}</p>}
      </section>

      <section className="donate-card">
        <h2 className="donate-section-title">{withSession ? 'Aceitar com a sua conta' : 'Crie o seu acesso'}</h2>
        {withSession && (
          <div className="donate-alert is-info" role="status" style={{ marginBottom: 12 }}>
            Você está conectado(a) como <strong>{sessionAccountLabel(account)}</strong>. O convite será aplicado nesta
            conta (vale se o celular ou o e-mail dela forem os do convite). <strong>Sua senha continua a mesma</strong> —
            não é preciso criar outra.{' '}
            <button
              type="button"
              className="donate-btn is-ghost"
              style={{ width: 'auto', padding: '4px 12px', marginTop: 8 }}
              onClick={() => {
                setUseOwnAccount(false);
                setFormError('');
              }}
            >
              Criar um acesso novo em vez disso
            </button>
          </div>
        )}
        {!withSession && account && (
          <div className="donate-alert is-info" role="status" style={{ marginBottom: 12 }}>
            O acesso novo será criado sem usar a conta conectada neste navegador.{' '}
            <button
              type="button"
              className="donate-btn is-ghost"
              style={{ width: 'auto', padding: '4px 12px', marginTop: 8 }}
              onClick={() => {
                setUseOwnAccount(true);
                setFormError('');
              }}
            >
              Usar a conta conectada
            </button>
          </div>
        )}
        {sessionEnded && !account && (
          <div className="donate-alert is-info" role="status" style={{ marginBottom: 12 }}>
            Sua sessão neste navegador venceu. Para aceitar com a sua conta,{' '}
            <Link to={`/login?next=${encodeURIComponent(`/convite/${token}`)}`}>entre de novo e volte a este convite</Link>{' '}
            — ou crie um acesso novo abaixo.
          </div>
        )}
        <form onSubmit={submit} noValidate>
          <div className="donate-field">
            <label className="donate-label" htmlFor="invite-accept-name">
              Nome completo *
            </label>
            <input
              id="invite-accept-name"
              className="donate-input"
              autoComplete="name"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          {!withSession && (
            <>
              <div className="donate-field">
                <label className="donate-label" htmlFor="invite-accept-phone">
                  Celular
                </label>
                <input
                  id="invite-accept-phone"
                  className="donate-input"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="(00) 90000-0000"
                  value={phone}
                  onChange={(e) => setPhone(maskBrPhone(e.target.value))}
                  aria-describedby="invite-accept-phone-hint"
                />
                <div className="donate-hint" id="invite-accept-phone-hint">
                  {info.phoneMasked
                    ? `Você vai entrar com este celular. O convite foi feito para ${info.phoneMasked}.`
                    : info.emailMasked
                      ? 'Você entra com o celular ou com o e-mail.'
                      : 'Informe o celular ou o e-mail: é com ele que você vai entrar.'}
                </div>
              </div>
              <div className="donate-field">
                <label className="donate-label" htmlFor="invite-accept-email">
                  E-mail (opcional)
                </label>
                <input
                  id="invite-accept-email"
                  className="donate-input"
                  type="email"
                  autoComplete="email"
                  maxLength={160}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-describedby="invite-accept-email-hint"
                />
                <div className="donate-hint" id="invite-accept-email-hint">
                  Serve para recuperar a senha.
                  {info.emailMasked ? ` Se ficar em branco, vale o e-mail do convite (${info.emailMasked}).` : ''}
                </div>
              </div>
              <div className="donate-field">
                <label className="donate-label" htmlFor="invite-accept-password">
                  Crie uma senha *
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    id="invite-accept-password"
                    className="donate-input"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    minLength={MIN_PASSWORD}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    aria-describedby="invite-accept-password-hint"
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="donate-btn is-ghost"
                    style={{ width: 'auto', padding: '0 14px' }}
                    onClick={() => setShowPassword((v) => !v)}
                    aria-pressed={showPassword}
                    aria-controls="invite-accept-password"
                  >
                    {showPassword ? 'Ocultar' : 'Mostrar'}
                  </button>
                </div>
                <div className="donate-hint" id="invite-accept-password-hint" aria-live="polite">
                  {strength ? <span style={{ color: strength.tone, fontWeight: 600 }}>Senha: {strength.label}</span> : `Mínimo de ${MIN_PASSWORD} caracteres.`}
                </div>
              </div>
              <div className="donate-field">
                <label className="donate-label" htmlFor="invite-accept-password2">
                  Repita a senha *
                </label>
                <input
                  id="invite-accept-password2"
                  className="donate-input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              </div>
            </>
          )}
          <label className="donate-field" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={acceptTerms}
              onChange={(e) => setAcceptTerms(e.target.checked)}
              style={{ marginTop: 3, width: 18, height: 18, flexShrink: 0 }}
            />
            <span className="donate-hint" style={{ fontSize: '0.88rem' }}>
              Li e aceito os{' '}
              <Link to="/termos" target="_blank" rel="noopener noreferrer">
                Termos de Uso
              </Link>{' '}
              e a{' '}
              <Link to="/privacidade" target="_blank" rel="noopener noreferrer">
                Política de Privacidade
              </Link>
              .
            </span>
          </label>
          {formError && (
            <div ref={formErrorRef} tabIndex={-1} className="donate-alert is-error" role="alert" style={{ marginBottom: 12 }}>
              {formError}
              {offerLoginBack && (
                <div style={{ marginTop: 8 }}>
                  <Link to={`/login?next=${encodeURIComponent(`/convite/${token}`)}`}>Entrar e voltar a este convite</Link>
                </div>
              )}
            </div>
          )}
          <button type="submit" className="donate-btn" disabled={submitting || done} aria-busy={submitting}>
            {submitting
              ? withSession
                ? 'Aplicando o convite…'
                : 'Criando o seu acesso…'
              : done
                ? needsLogin
                  ? 'Convite aceito'
                  : 'Entrando…'
                : 'Aceitar convite e entrar'}
          </button>
          {done && needsLogin && (
            <div className="donate-alert is-info" role="status" style={{ marginTop: 12 }}>
              Convite aceito. <Link to="/login">Entre com a sua conta</Link> para concluir a verificação em duas etapas.
            </div>
          )}
          {done && !needsLogin && (
            <p className="donate-hint donate-center" role="status" style={{ marginTop: 12 }}>
              {withSession ? 'Convite aceito!' : 'Acesso criado!'} Se a página não abrir sozinha, <Link to="/login">entre com o seu celular ou e-mail</Link>.
            </p>
          )}
        </form>
      </section>
    </PublicFrame>
  );
};

export default InviteAcceptPage;
