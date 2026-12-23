import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { getErrorMessage } from '../services/api';
import { phoneForApi } from '../utils/phone';
import './LoginPage.css';

const API_URL = import.meta.env.VITE_API_URL;

/**
 * Código vindo do link da mensagem (`/forgot-password#token=…`). O fragmento
 * não vai ao servidor nem ao Referer; `?token=` fica por compatibilidade.
 */
function tokenFromUrl(): string {
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token');
  const fromQuery = new URLSearchParams(window.location.search).get('token');
  return (fromHash || fromQuery || '').trim();
}

/**
 * Recuperação de senha por autoatendimento (roadmap 1.4).
 * Etapa 1: pedir o código (pelo e-mail ou pelo celular da conta).
 * Etapa 2: informar o código recebido (ou abrir o link da mensagem) + nova senha.
 * A resposta do pedido é sempre genérica (sem enumeração de contas).
 */
const ForgotPasswordPage: React.FC = () => {
  const [step, setStep] = useState<'request' | 'reset'>('request');
  const [identifier, setIdentifier] = useState('');
  const [token, setToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  const goToStep = (next: 'request' | 'reset') => {
    setError('');
    setMessage('');
    setStep(next);
  };

  useEffect(() => {
    const fromLink = tokenFromUrl();
    if (!fromLink) return;
    setToken(fromLink);
    setStep('reset');
    // Tira o código da barra de endereço e do histórico
    window.history.replaceState(null, '', window.location.pathname);
  }, []);

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = identifier.trim();
    if (!value.includes('@') && !/\d/.test(value)) {
      setError('Informe o e-mail ou o celular com DDD.');
      return;
    }
    setError('');
    setMessage('');
    setLoading(true);
    try {
      // Com "@" é e-mail; sem "@", celular (nunca os dois)
      const body = value.includes('@') ? { email: value } : { phone: phoneForApi(value) };
      const res = await axios.post(`${API_URL}/auth/forgot-password`, body);
      setMessage(res.data.message);
      setStep('reset');
    } catch (err) {
      setError(getErrorMessage(err, 'Não foi possível enviar o código agora. Tente de novo.'));
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');

    if (newPassword !== confirmPassword) {
      setError('As senhas não coincidem.');
      return;
    }

    setLoading(true);
    try {
      await axios.post(`${API_URL}/auth/reset-password`, {
        token: token.trim(),
        newPassword,
      });
      // Terminou: o próximo passo é entrar, não pedir outro código
      navigate('/login', { replace: true, state: { aviso: 'Senha redefinida. Entre com a nova senha.' } });
    } catch (err) {
      setError(getErrorMessage(err, 'O código está errado ou já venceu. Confira o código ou peça outro.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <img src="/brand/parish-logo-horizontal-cor.svg" alt="Parish" className="login-logo" />
        <h1 className="login-title">Recuperar senha</h1>
        <p className="login-subtitle">
          {step === 'request'
            ? 'Informe seu e-mail ou celular para receber o código de redefinição'
            : 'Informe o código recebido e sua nova senha'}
        </p>

        {error && <div className="error-message" role="alert">{error}</div>}
        {message && (
          <div className="login-success-message" role="status">
            {message}
          </div>
        )}

        {step === 'request' ? (
          <form onSubmit={handleRequest} className="login-form">
            <div className="form-group">
              <label htmlFor="fp-email">E-mail ou celular</label>
              <input
                id="fp-email"
                type="text"
                inputMode="email"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
                placeholder="seu@email.com ou (42) 99999-0000"
              />
            </div>
            <button type="submit" className="login-btn" disabled={loading}>
              {loading ? 'Enviando…' : 'Enviar código'}
            </button>
            <button
              type="button"
              className="login-btn"
              style={{ background: 'transparent', color: '#666', marginTop: 8 }}
              onClick={() => goToStep('reset')}
            >
              Já tenho um código
            </button>
          </form>
        ) : (
          <form onSubmit={handleReset} className="login-form">
            <p id="fp-token-help" style={{ margin: '0 0 12px', fontSize: '0.9rem', color: 'var(--parish-text-muted)' }}>
              O código vai para o e-mail ou o celular da conta e vale por 30 minutos. Na mensagem há um link que já
              abre esta tela com o código preenchido. Não chegou? Confira a caixa de spam ou peça outro código (o
              anterior deixa de valer).
            </p>
            <div className="form-group">
              <label htmlFor="fp-token">Código de redefinição</label>
              <input
                id="fp-token"
                type="text"
                autoComplete="one-time-code"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus={!token}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                required
                placeholder="cole o código recebido"
                aria-describedby="fp-token-help"
              />
            </div>
            <div className="form-group">
              <label htmlFor="fp-new">Nova senha</label>
              <input
                id="fp-new"
                type={showPasswords ? 'text' : 'password'}
                autoComplete="new-password"
                autoFocus={!!token}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                minLength={8}
                placeholder="mínimo 8 caracteres"
              />
            </div>
            <div className="form-group">
              <label htmlFor="fp-confirm">Confirmar nova senha</label>
              <input
                id="fp-confirm"
                type={showPasswords ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                minLength={8}
                placeholder="repita a nova senha"
              />
            </div>
            <button
              type="button"
              className="login-link-btn login-show-passwords"
              aria-controls="fp-new fp-confirm"
              onClick={() => setShowPasswords((value) => !value)}
            >
              {showPasswords ? 'Ocultar as senhas' : 'Mostrar as senhas'}
            </button>
            <button type="submit" className="login-btn" disabled={loading}>
              {loading ? 'Redefinindo…' : 'Redefinir senha'}
            </button>
            <button
              type="button"
              className="login-btn"
              style={{ background: 'transparent', color: '#666', marginTop: 8 }}
              onClick={() => goToStep('request')}
            >
              Solicitar outro código
            </button>
          </form>
        )}

        <p style={{ textAlign: 'center', marginTop: 16 }}>
          <Link to="/login">Voltar para a entrada</Link>
        </p>
      </div>
    </div>
  );
};

export default ForgotPasswordPage;
