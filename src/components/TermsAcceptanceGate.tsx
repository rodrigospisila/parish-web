import React, { useCallback, useEffect, useState } from 'react';
import api, { getErrorMessage } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { notify } from '../services/notification.service';
import { useDialog } from './ui';

interface TermsStatus {
  termsAcceptanceRequired?: boolean;
  termsVersion?: string;
}

const secondaryButton: React.CSSProperties = {
  background: 'transparent',
  border: '1px solid #c5d0dc',
  borderRadius: 8,
  padding: '0.55rem 1rem',
  color: '#3b4a5a',
  cursor: 'pointer',
};

const fieldStyle: React.CSSProperties = {
  width: '100%',
  padding: '0.55rem 0.7rem',
  border: '1px solid var(--parish-field-border)',
  borderRadius: 8,
  marginTop: 4,
};

/**
 * Aviso BLOQUEANTE de aceite dos termos de uso e da política de privacidade
 * (achados M3/M4 da auditoria): contas criadas pela gestão, cadastros antigos
 * ou aceite de versão anterior veem o aviso no primeiro acesso e só seguem
 * depois de aceitar. Pergunta ao GET /users/me (servidor antigo, sem o campo,
 * não bloqueia ninguém). Quem não concorda pode excluir a conta daqui mesmo:
 * o DELETE /users/me é aceito com o aceite pendente.
 */
const TermsAcceptanceGate: React.FC = () => {
  const { token, user, logout } = useAuth();
  // Troca de senha obrigatória vem antes: com ela pendente, a API só libera
  // trocar a senha (o aceite volta a ser conferido logo depois)
  const passwordChangePending = !!user?.forcePasswordChange;
  const [status, setStatus] = useState<TermsStatus | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'accept' | 'delete'>('accept');
  const [deleteWord, setDeleteWord] = useState('');
  const [deletePassword, setDeletePassword] = useState('');

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<TermsStatus>('/users/me');
      setStatus({ termsAcceptanceRequired: data?.termsAcceptanceRequired, termsVersion: data?.termsVersion });
    } catch {
      // Sessão inválida é tratada pelo interceptor; sem resposta, não bloqueia
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    if (token && !passwordChangePending) void load();
    else setStatus(null);
  }, [token, passwordChangePending, load]);

  const open = !!token && !passwordChangePending && !!status?.termsAcceptanceRequired;
  // Não fecha pelo fundo nem pelo Esc: só aceitando, saindo ou excluindo a conta
  const dialog = useDialog({ open, onClose: () => undefined, closeOnOverlay: false });

  if (!open || !status) return null;

  const accept = async () => {
    if (!checked) return;
    setBusy(true);
    try {
      await api.post('/users/me/accept-terms', { version: status.termsVersion });
      setStatus({ ...status, termsAcceptanceRequired: false });
      notify.success('Aceite registrado. Obrigado!');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível registrar o aceite agora'));
      // Termos atualizados enquanto a tela estava aberta: busca a versão nova
      await load();
      setChecked(false);
    } finally {
      setBusy(false);
    }
  };

  const backToAccept = () => {
    setMode('accept');
    setDeleteWord('');
    setDeletePassword('');
  };

  const deleteAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    if (deleteWord.trim().toUpperCase() !== 'EXCLUIR') {
      notify.warning('Digite EXCLUIR para confirmar');
      return;
    }
    if (!deletePassword) {
      notify.warning('Digite a sua senha atual');
      return;
    }
    setBusy(true);
    try {
      await api.delete('/users/me', { data: { password: deletePassword } });
      notify.success('Sua conta foi excluída.');
      logout();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir a conta agora'));
      setBusy(false);
    }
  };

  const confirmed = deleteWord.trim().toUpperCase() === 'EXCLUIR' && !!deletePassword;

  return (
    <div
      {...dialog.overlayProps}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 5000,
        background: 'rgba(11, 28, 44, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        {...dialog.dialogProps}
        style={{
          background: '#fff',
          color: '#1f2d3d',
          borderRadius: 14,
          maxWidth: 520,
          width: '100%',
          maxHeight: '100%',
          overflowY: 'auto',
          padding: '1.5rem 1.6rem',
          boxShadow: '0 18px 48px rgba(0,0,0,0.28)',
        }}
      >
        {mode === 'accept' ? (
          <>
            <h2 {...dialog.titleProps} style={{ margin: '0 0 0.6rem', fontSize: '1.3rem', color: '#0b1c2c' }}>
              Termos de uso e privacidade
            </h2>
            <p style={{ margin: '0 0 0.8rem', lineHeight: 1.5 }}>
              Para continuar usando o Parish, leia e aceite os termos de uso e a política de privacidade. Eles
              explicam quais dados pessoais tratamos, para quê e como você exerce os seus direitos (LGPD).
            </p>
            <p style={{ margin: '0 0 1rem', display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
              <a href="/termos" target="_blank" rel="noopener noreferrer" style={{ color: '#0b4a8a', fontWeight: 600 }}>
                Termos de uso
              </a>
              <a href="/privacidade" target="_blank" rel="noopener noreferrer" style={{ color: '#0b4a8a', fontWeight: 600 }}>
                Política de privacidade
              </a>
            </p>
            <label style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-start', marginBottom: '1.2rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={checked}
                onChange={(event) => setChecked(event.target.checked)}
                style={{ marginTop: 3 }}
              />
              <span>Li e aceito os termos de uso e a política de privacidade.</span>
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', flexWrap: 'wrap' }}>
              <button type="button" onClick={logout} disabled={busy} style={secondaryButton}>
                Sair
              </button>
              <button
                type="button"
                onClick={accept}
                disabled={!checked || busy}
                style={{
                  background: checked && !busy ? 'var(--parish-btn-primary-bg)' : 'var(--parish-btn-disabled-bg)',
                  border: 'none',
                  borderRadius: 8,
                  padding: '0.55rem 1.1rem',
                  color: checked && !busy ? '#fff' : 'var(--parish-btn-disabled-text)',
                  fontWeight: 700,
                  cursor: checked && !busy ? 'pointer' : 'not-allowed',
                }}
              >
                {busy ? 'Registrando…' : 'Aceitar e continuar'}
              </button>
            </div>
            {!checked && (
              <p style={{ margin: '0.6rem 0 0', fontSize: '0.85rem', color: 'var(--parish-text-muted)', textAlign: 'right' }}>
                Marque a caixa acima para continuar.
              </p>
            )}
            <p style={{ margin: '1.2rem 0 0', fontSize: '0.88rem', textAlign: 'center' }}>
              <button
                type="button"
                className="ui-link-button"
                onClick={() => setMode('delete')}
                disabled={busy}
                style={{ color: '#b02a37' }}
              >
                Não concordo — excluir minha conta
              </button>
            </p>
          </>
        ) : (
          <form onSubmit={deleteAccount}>
            <h2 {...dialog.titleProps} style={{ margin: '0 0 0.6rem', fontSize: '1.3rem', color: '#b02a37' }}>
              Excluir minha conta
            </h2>
            <p style={{ margin: '0 0 0.8rem', lineHeight: 1.5 }}>
              A conta é apagada e o seu cadastro anonimizado: você sai das pastorais, das escalas futuras e das
              comunidades. Registros que a paróquia precisa guardar (sacramentos, contribuições) ficam sem
              identificar você. <strong>Não dá para desfazer.</strong>
            </p>
            <label htmlFor="terms-gate-delete-word" style={{ display: 'block' }}>
              Digite <strong>EXCLUIR</strong> para confirmar
            </label>
            <input
              id="terms-gate-delete-word"
              type="text"
              autoComplete="off"
              autoCapitalize="characters"
              autoFocus
              value={deleteWord}
              onChange={(event) => setDeleteWord(event.target.value)}
              style={{ ...fieldStyle, marginBottom: '0.8rem' }}
            />
            <label htmlFor="terms-gate-delete-password" style={{ display: 'block' }}>
              Sua senha atual
            </label>
            <input
              id="terms-gate-delete-password"
              type="password"
              autoComplete="current-password"
              value={deletePassword}
              onChange={(event) => setDeletePassword(event.target.value)}
              style={{ ...fieldStyle, marginBottom: '1.2rem' }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', flexWrap: 'wrap' }}>
              <button type="button" onClick={backToAccept} disabled={busy} style={secondaryButton}>
                Voltar
              </button>
              <button
                type="submit"
                disabled={!confirmed || busy}
                style={{
                  background: confirmed && !busy ? 'var(--parish-btn-danger-bg)' : 'var(--parish-btn-disabled-bg)',
                  border: 'none',
                  borderRadius: 8,
                  padding: '0.55rem 1.1rem',
                  color: confirmed && !busy ? '#fff' : 'var(--parish-btn-disabled-text)',
                  fontWeight: 700,
                  cursor: confirmed && !busy ? 'pointer' : 'not-allowed',
                }}
              >
                {busy ? 'Excluindo…' : 'Excluir definitivamente'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default TermsAcceptanceGate;
