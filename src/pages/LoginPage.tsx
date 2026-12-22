import React, { useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useAuth, AuthError } from '../contexts/AuthContext';
import { notify } from '../services/notification.service';
import { displayEmail } from '../utils/displayEmail';
import './LoginPage.css';

type Step = 'credentials' | 'twoFactor';

// Código TOTP (6 dígitos) ou código de recuperação (XXXXX-XXXXX, com ou sem hífen/espaço)
const TOTP_PATTERN = /^\d{6}$/;
const RECOVERY_PATTERN = /^[a-z0-9]{5}-?[a-z0-9]{5}$/i;

function isValidCode(value: string): boolean {
  return TOTP_PATTERN.test(value) || RECOVERY_PATTERN.test(value);
}

/**
 * Volta para onde a pessoa estava: a tela do painel em que a sessão terminou
 * (ou o link de e-mail, ex.: /admin/meu-plano) e a página pública que pediu
 * "entre e abra de novo" (convite, reivindicação). Só esses caminhos internos:
 * nunca outro site.
 */
function safeNextPath(next: string | null): string {
  if (!next || next.includes('//') || next.includes('\\')) return '/admin';
  const allowed =
    next === '/admin' ||
    next.startsWith('/admin/') ||
    next.startsWith('/admin?') ||
    next.startsWith('/convite/') ||
    next.startsWith('/reivindicar/');
  return allowed ? next : '/admin';
}

const LoginPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const nextPath = safeNextPath(searchParams.get('next'));
  // A API recusou a sessão (vencida ou encerrada): explica por que voltou ao login
  const sessionEnded = searchParams.get('motivo') === 'sessao';
  const [step, setStep] = useState<Step>('credentials');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [challengeToken, setChallengeToken] = useState('');
  const [challengeName, setChallengeName] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const { login, loginWithTwoFactor } = useAuth();
  const navigate = useNavigate();

  /** Mesmo fluxo de sessão para login direto e para o login concluído com 2FA. */
  const finishLogin = (newDevice: boolean) => {
    if (newDevice) {
      notify.info('Primeiro acesso neste dispositivo');
    }
    navigate(nextPath);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = identifier.trim();
    // Sem "@" é celular: precisa ter algum número (o servidor confere o resto)
    if (!value.includes('@') && !/\d/.test(value)) {
      setError('Informe o e-mail ou o celular com DDD.');
      return;
    }
    setError('');
    setLoading(true);

    try {
      const result = await login(value, password);
      if (result.requiresTwoFactor) {
        setChallengeToken(result.challengeToken);
        // Conta só com celular tem e-mail técnico, que nunca aparece na tela
        setChallengeName(result.user.name || displayEmail(result.user.email) || 'você');
        setCode('');
        setStep('twoFactor');
        return;
      }
      finishLogin(result.newDevice);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível entrar. Tente de novo.');
    } finally {
      setLoading(false);
    }
  };

  const backToCredentials = (message = '') => {
    setStep('credentials');
    setChallengeToken('');
    setCode('');
    setPassword('');
    setError(message);
  };

  const handleCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = code.trim();
    if (!isValidCode(trimmed)) {
      setError('Informe o código de 6 dígitos do autenticador ou um código de recuperação (XXXXX-XXXXX).');
      return;
    }
    setError('');
    setLoading(true);

    try {
      const result = await loginWithTwoFactor(challengeToken, trimmed);
      if (result.requiresTwoFactor) {
        setError('A verificação não foi concluída. Tente novamente.');
        return;
      }
      finishLogin(result.newDevice);
    } catch (err) {
      // Desafio expirado (401): volta à etapa de e-mail/senha
      const expired = err instanceof AuthError && err.status === 401 && /expir|utilizado/i.test(err.message);
      if (expired) {
        backToCredentials('A verificação expirou. Faça login novamente.');
        return;
      }
      if (err instanceof AuthError && err.status === 429) {
        setError('Muitas tentativas. Aguarde um minuto e tente de novo.');
        return;
      }
      setError(err instanceof Error ? err.message : 'Código inválido');
    } finally {
      setLoading(false);
    }
  };

  const handleCodeChange = (value: string) => {
    // Mantém apenas dígitos, letras e hífen (código TOTP ou de recuperação)
    setCode(value.replace(/[^a-z0-9-]/gi, '').slice(0, 11));
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <img src="/brand/parish-logo-horizontal-cor.svg" alt="Parish" className="login-logo" />
        <p className="login-tagline">Comunidade, fé e serviço.</p>
        <h1 className="login-subtitle">
          {step === 'credentials' ? 'Faça login para continuar' : 'Verificação em duas etapas'}
        </h1>

        {sessionEnded && step === 'credentials' && !error && (
          <div className="login-info-message" role="status">
            Sua sessão terminou. Entre de novo para continuar.
          </div>
        )}

        {error && (
          <div className="error-message" role="alert">
            {error}
          </div>
        )}

        {step === 'credentials' ? (
          <>
            <form onSubmit={handleSubmit} className="login-form">
              <div className="form-group">
                <label htmlFor="login-email">E-mail ou celular</label>
                <input
                  id="login-email"
                  type="text"
                  inputMode="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  required
                  placeholder="seu@email.com ou (42) 99999-0000"
                />
              </div>

              <div className="form-group">
                <label htmlFor="login-password">Senha</label>
                <input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  placeholder="••••••••"
                />
              </div>

              <button type="submit" className="login-btn" disabled={loading} aria-busy={loading}>
                {loading ? 'Entrando...' : 'Entrar'}
              </button>
            </form>

            <p style={{ textAlign: 'center', marginTop: 16 }}>
              <Link to="/forgot-password">Esqueci minha senha</Link>
            </p>
          </>
        ) : (
          <>
            <p className="login-2fa-hint">
              Olá, <strong>{challengeName}</strong>. Digite o código do seu aplicativo autenticador.
              Se não tiver acesso a ele, use um dos seus códigos de recuperação.
            </p>

            <form onSubmit={handleCodeSubmit} className="login-form">
              <div className="form-group">
                <label htmlFor="login-2fa-code">Código do autenticador</label>
                <input
                  id="login-2fa-code"
                  type="text"
                  className="login-code-input"
                  inputMode="text"
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  autoFocus
                  value={code}
                  onChange={(e) => handleCodeChange(e.target.value)}
                  required
                  maxLength={11}
                  placeholder="000000"
                  aria-describedby="login-2fa-help"
                />
                <small id="login-2fa-help" className="login-2fa-help">
                  6 dígitos ou código de recuperação no formato XXXXX-XXXXX
                </small>
              </div>

              <button type="submit" className="login-btn" disabled={loading} aria-busy={loading}>
                {loading ? 'Verificando...' : 'Entrar'}
              </button>
            </form>

            <p className="login-2fa-lost">
              Perdeu o celular e os códigos de recuperação? Peça à administração da sua paróquia para
              redefinir a verificação em duas etapas em Usuários. Se você é o administrador, fale com o{' '}
              <Link to="/suporte">suporte do Parish</Link>.
            </p>

            <p style={{ textAlign: 'center', marginTop: 16 }}>
              <button
                type="button"
                className="login-link-btn"
                onClick={() => backToCredentials()}
                disabled={loading}
              >
                Voltar
              </button>
            </p>
          </>
        )}
      </div>
    </div>
  );
};

export default LoginPage;
