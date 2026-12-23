import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import TitleIcon from '../components/TitleIcon';
import api, { getErrorMessage } from '../services/api';
import { notify, confirm } from '../services/notification.service';
import { useAuth } from '../contexts/AuthContext';
import { useDialog } from '../components/ui';
import { actionLabel, entityLabel, formatDateTime } from '../utils/auditLabels';
import { displayEmail } from '../utils/displayEmail';
import './modules/ModulePages.css';
import './SecurityPage.css';

interface TwoFactorStatus {
  enabled: boolean;
  enabledAt: string | null;
  recommended: boolean;
  backupCodesLeft: number;
  serverReady: boolean;
}

interface TwoFactorSetup {
  secret: string;
  otpauthUrl: string;
  qrDataUrl: string;
}

interface DeviceItem {
  id: string;
  label: string | null;
  lastIp: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  current: boolean;
}

interface ActivityItem {
  id: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  metadata: unknown;
  createdAt: string;
  actorEmail: string | null;
}

interface ActivityResponse {
  total: number;
  items: ActivityItem[];
}

const TOTP_PATTERN = /^\d{6}$/;

/** Abaixo disto a tela pede para gerar códigos de recuperação novos. */
const LOW_BACKUP_CODES = 2;

const CHANGED_FIELD_LABELS: Record<string, string> = {
  name: 'nome',
  email: 'e-mail',
  phone: 'celular',
  role: 'perfil de acesso',
  isActive: 'situação da conta',
  communityId: 'comunidade',
  parishId: 'paróquia',
  dioceseId: 'diocese',
};

const CONSENT_LABELS: Record<string, string> = {
  COMMUNICATIONS: 'Comunicações não essenciais',
  IMAGE_USE: 'Uso de imagem',
  DATA_PROCESSING: 'Tratamento dos dados do cadastro',
};

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * O que aconteceu, em frases, a partir dos metadados que a API grava na
 * própria conta (login, aparelho, sessões, 2FA, dados, consentimento). Chaves
 * técnicas (navegador completo, ids, códigos) não aparecem para o titular.
 */
function activityDetails(action: string, metadata: unknown): string[] {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return [];
  const meta = metadata as Record<string, unknown>;
  const details: string[] = [];

  if (action === 'CONSENT_CHANGE' && typeof meta.granted === 'boolean') {
    const consent = CONSENT_LABELS[textValue(meta.type)] ?? 'Consentimento';
    details.push(`${consent}: ${meta.granted ? 'autorizado' : 'não autorizado'}`);
    return details;
  }
  if (meta.via === 'email') details.push('Entrou com o e-mail');
  if (meta.via === 'phone') details.push('Entrou com o celular');
  if (meta.reason === 'password') details.push('Senha errada');
  if (meta.reason === 'inactive') details.push('Conta desativada');
  if (typeof meta.newDevice === 'string') details.push(`Novo aparelho: ${textValue(meta.newDevice) || 'sem nome'}`);
  else if (meta.newDevice === true) details.push('Primeiro acesso neste aparelho');
  if (textValue(meta.device)) details.push(`Aparelho: ${textValue(meta.device)}`);
  if ('deviceForgotten' in meta) details.push(`Aparelho esquecido: ${textValue(meta.deviceForgotten) || 'sem nome'}`);
  if (meta.refreshTokenReuse) details.push('Sessão encerrada por segurança');
  else if (meta.logoutAllDevices) details.push('Saiu de todos os aparelhos');
  else if (meta.sessionsRevoked) details.push('Sessões encerradas nos aparelhos');
  if (meta.twoFactorLocked) details.push('Código bloqueado por excesso de tentativas');
  if (meta.backupCodesRegenerated) details.push('Novos códigos de recuperação');
  if (meta.byAdmin) details.push('Feito pela administração');
  if (meta.forcePasswordChange) details.push('Troca de senha pedida no próximo acesso');
  if (meta.termsAccepted) details.push('Termos de uso aceitos');
  if (Array.isArray(meta.changedFields) && meta.changedFields.length > 0) {
    const fields = meta.changedFields
      .map((field) => CHANGED_FIELD_LABELS[String(field)])
      .filter((label): label is string => !!label);
    details.push(fields.length ? `Dados alterados: ${Array.from(new Set(fields)).join(', ')}` : 'Dados da conta alterados');
  }
  return details;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Segurança da conta (Governança de acesso — Dízimo D4.7):
 * autenticação em duas etapas, dispositivos conhecidos e atividade recente.
 */
const SecurityPage: React.FC = () => {
  const { user, updateUser, logout, logoutAllDevices, adoptSession } = useAuth();
  const navigate = useNavigate();

  // ---- 2FA
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [setupLoading, setSetupLoading] = useState(false);
  const [enableCode, setEnableCode] = useState('');
  // Ativar o 2FA pede a senha atual: só o token da sessão não basta (M5)
  const [enablePassword, setEnablePassword] = useState('');
  const [loggingOutAll, setLoggingOutAll] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [codesSaved, setCodesSaved] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [disabling, setDisabling] = useState(false);
  // Gerar códigos de recuperação novos (os antigos deixam de valer)
  const [regenOpen, setRegenOpen] = useState(false);
  const [regenPassword, setRegenPassword] = useState('');
  const [regenCode, setRegenCode] = useState('');
  const [regenerating, setRegenerating] = useState(false);

  // ---- Dispositivos
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [devicesError, setDevicesError] = useState('');
  const [forgettingId, setForgettingId] = useState<string | null>(null);

  // ---- Atividade
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [activityTotal, setActivityTotal] = useState(0);
  const [activityLoading, setActivityLoading] = useState(true);
  const [activityError, setActivityError] = useState('');

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError('');
    try {
      const { data } = await api.get<TwoFactorStatus>('/auth/2fa/status');
      setStatus(data);
      updateUser({ twoFactorEnabled: data.enabled });
    } catch (error) {
      setStatusError(
        getErrorMessage(error, 'Não foi possível carregar a situação da verificação em duas etapas'),
      );
    } finally {
      setStatusLoading(false);
    }
  }, [updateUser]);

  const loadDevices = useCallback(async () => {
    setDevicesLoading(true);
    setDevicesError('');
    try {
      const { data } = await api.get<DeviceItem[]>('/auth/devices');
      setDevices(Array.isArray(data) ? data : []);
    } catch (error) {
      setDevicesError(getErrorMessage(error, 'Não foi possível carregar os dispositivos'));
    } finally {
      setDevicesLoading(false);
    }
  }, []);

  const loadActivity = useCallback(async () => {
    setActivityLoading(true);
    setActivityError('');
    try {
      const { data } = await api.get<ActivityResponse>('/auth/activity');
      const items = data.items ?? [];
      setActivity(items);
      setActivityTotal(data.total ?? items.length);
    } catch (error) {
      setActivityError(getErrorMessage(error, 'Não foi possível carregar a atividade recente'));
    } finally {
      setActivityLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadDevices();
    void loadActivity();
  }, [loadStatus, loadDevices, loadActivity]);

  // ---- 2FA: ativar
  const handleStartSetup = async () => {
    setSetupLoading(true);
    try {
      const { data } = await api.post<TwoFactorSetup>('/auth/2fa/setup');
      setSetup(data);
      setEnableCode('');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível começar a ativação da verificação em duas etapas'));
    } finally {
      setSetupLoading(false);
    }
  };

  const handleEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = enableCode.trim();
    if (!TOTP_PATTERN.test(code)) {
      notify.warning('Informe o código de 6 dígitos exibido no aplicativo autenticador');
      return;
    }
    if (!enablePassword) {
      notify.warning('Informe a sua senha atual para confirmar');
      return;
    }
    setEnabling(true);
    try {
      const { data } = await api.post<{
        enabled: boolean;
        backupCodes: string[];
        accessToken?: string;
        refreshToken?: string;
      }>('/auth/2fa/enable', { code, password: enablePassword });
      // As outras sessões caem; esta continua com os tokens novos
      adoptSession(data);
      setBackupCodes(data.backupCodes ?? []);
      setCodesSaved(false);
      setSetup(null);
      setEnableCode('');
      setEnablePassword('');
      updateUser({ twoFactorEnabled: true });
      notify.success('Verificação em duas etapas ativada.');
      void loadStatus();
      void loadActivity();
    } catch (error) {
      notify.error(
        getErrorMessage(error, 'Código inválido. Confira o horário do aparelho e tente de novo.'),
      );
    } finally {
      setEnabling(false);
    }
  };

  // ---- 2FA: desativar
  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disablePassword || !disableCode.trim()) {
      notify.warning('Informe sua senha e o código do autenticador');
      return;
    }
    setDisabling(true);
    try {
      await api.post<{ enabled: boolean }>('/auth/2fa/disable', {
        password: disablePassword,
        code: disableCode.trim(),
      });
      updateUser({ twoFactorEnabled: false });
      setDisableOpen(false);
      setDisablePassword('');
      setDisableCode('');
      notify.success('Verificação em duas etapas desativada.');
      void loadStatus();
      void loadActivity();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível desativar a verificação em duas etapas'));
    } finally {
      setDisabling(false);
    }
  };

  const cancelDisable = () => {
    setDisableOpen(false);
    setDisablePassword('');
    setDisableCode('');
  };

  // ---- 2FA: gerar códigos de recuperação novos
  const cancelRegenerate = () => {
    setRegenOpen(false);
    setRegenPassword('');
    setRegenCode('');
  };

  const handleRegenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regenPassword || !regenCode.trim()) {
      notify.warning('Informe sua senha e o código do autenticador');
      return;
    }
    setRegenerating(true);
    try {
      const { data } = await api.post<{ backupCodes: string[]; backupCodesLeft: number }>(
        '/auth/2fa/backup-codes',
        { password: regenPassword, code: regenCode.trim() },
      );
      cancelRegenerate();
      setBackupCodes(data.backupCodes ?? []);
      setCodesSaved(false);
      notify.success('Novos códigos gerados. Os anteriores deixaram de valer.');
      void loadStatus();
      void loadActivity();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível gerar novos códigos'));
    } finally {
      setRegenerating(false);
    }
  };

  // ---- Códigos de recuperação (exibidos UMA vez)
  const codesText = () => (backupCodes ?? []).join('\n');

  const handleCopyCodes = async () => {
    if (await copyToClipboard(codesText())) {
      setCodesSaved(true);
      notify.success('Códigos copiados para a área de transferência');
    } else {
      notify.error('Não foi possível copiar automaticamente. Selecione e copie manualmente.');
    }
  };

  const handleDownloadCodes = () => {
    const header = [
      'Parish — códigos de recuperação da verificação em duas etapas',
      `Conta: ${user?.email ?? ''}`,
      `Gerados em: ${new Date().toLocaleString('pt-BR')}`,
      '',
      'Cada código só pode ser usado uma vez. Guarde este arquivo em local seguro.',
      '',
    ].join('\n');
    const blob = new Blob([`${header}${codesText()}\n`], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'parish-codigos-recuperacao.txt';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setCodesSaved(true);
  };

  const handleCloseCodes = async () => {
    if (!codesSaved) {
      const ok = await confirm.action(
        'Você guardou os códigos?',
        'Eles não serão exibidos novamente. Sem eles, você depende do aplicativo autenticador para entrar.',
        'Já guardei',
        'Voltar',
      );
      if (!ok) return;
    }
    setBackupCodes(null);
  };

  // Clicar fora não fecha (os códigos aparecem uma vez só); Esc passa pela
  // mesma pergunta do "Concluir"
  const codesDialog = useDialog({
    open: !!backupCodes,
    onClose: () => void handleCloseCodes(),
    closeOnOverlay: false,
  });

  const handleCopySecret = async () => {
    if (!setup) return;
    if (await copyToClipboard(setup.secret)) notify.success('Chave copiada');
    else notify.error('Não foi possível copiar automaticamente');
  };

  // ---- Dispositivos
  // ---- Sessões: sair de todos os aparelhos
  const handleLogoutAll = async () => {
    const ok = await confirm.action(
      'Sair de todos os aparelhos',
      'Todas as sessões da sua conta serão encerradas — no app, em outros navegadores e também aqui. Você precisará entrar de novo em cada um.',
      'Sair de todos',
      'Cancelar',
      { danger: true },
    );
    if (!ok) return;
    setLoggingOutAll(true);
    try {
      await logoutAllDevices();
      notify.success('Sessões encerradas em todos os aparelhos.');
      navigate('/login');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível encerrar as sessões'));
    } finally {
      setLoggingOutAll(false);
    }
  };

  const handleForget = async (device: DeviceItem) => {
    const label = device.label || 'este dispositivo';
    const ok = await confirm.action(
      device.current ? 'Esquecer este dispositivo' : 'Esquecer dispositivo',
      device.current
        ? `Esquecer ${label}? Por segurança, todas as sessões da sua conta serão encerradas — no app, nos outros navegadores e também aqui — e você precisará entrar de novo.`
        : `Esquecer ${label}? Por segurança, todas as outras sessões da sua conta serão encerradas (app e outros navegadores); você continua conectado aqui. O próximo acesso daquele aparelho será tratado como novo.`,
      'Esquecer',
      'Cancelar',
      { danger: true },
    );
    if (!ok) return;
    setForgettingId(device.id);
    try {
      const { data } = await api.delete<{
        forgotten: boolean;
        current?: boolean;
        accessToken?: string;
        refreshToken?: string;
      }>(`/auth/devices/${device.id}`);
      if (device.current || data.current) {
        notify.info('Dispositivo esquecido. Entre novamente para continuar.');
        logout();
        navigate('/login');
        return;
      }
      // Todas as sessões caíram; esta segue com os tokens novos
      adoptSession(data);
      notify.success('Dispositivo esquecido. As outras sessões da conta foram encerradas.');
      void loadDevices();
      void loadActivity();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao esquecer o dispositivo'));
    } finally {
      setForgettingId(null);
    }
  };

  const enabled = status?.enabled ?? user?.twoFactorEnabled ?? false;
  const serverReady = status?.serverReady ?? true;

  return (
    <div className="module-page security-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}>
          <TitleIcon name="sino" />Segurança
        </h1>
      </div>

      <div className="security-grid">
        {/* ===== Autenticação em duas etapas ===== */}
        <section className="security-card" aria-labelledby="sec-2fa">
          <h2 id="sec-2fa">Verificação em duas etapas</h2>
          <p className="card-hint">
            Além da senha, um código gerado no seu celular (Google Authenticator, Microsoft
            Authenticator, Authy…) passa a ser exigido a cada login.
          </p>

          {statusLoading ? (
            <p className="security-muted">Carregando status…</p>
          ) : statusError ? (
            <div className="security-notice red">{statusError}</div>
          ) : (
            <>
              {!serverReady && (
                <div className="security-notice red">
                  Servidor sem chave de criptografia — peça ao suporte. A ativação da verificação
                  em duas etapas fica indisponível até lá.
                </div>
              )}
              {status?.recommended && !enabled && (
                <div className="security-notice amber">
                  <strong>Recomendado para quem administra finanças.</strong> Seu papel tem acesso a
                  dados financeiros; ative a verificação em duas etapas para proteger a conta.
                </div>
              )}

              <div className="security-status-row">
                <span className={`status-badge ${enabled ? 'green' : 'gray'}`}>
                  {enabled ? 'Ativa' : 'Inativa'}
                </span>
                {enabled && status?.enabledAt && (
                  <span className="security-muted">desde {formatDateTime(status.enabledAt)}</span>
                )}
                {enabled && (
                  <span className="security-muted">
                    · {status?.backupCodesLeft ?? 0} código(s) de recuperação restante(s)
                  </span>
                )}
              </div>

              {enabled && status && status.backupCodesLeft <= LOW_BACKUP_CODES && (
                <div className="security-notice amber">
                  <strong>
                    {status.backupCodesLeft === 0
                      ? 'Você não tem mais códigos de recuperação.'
                      : 'Restam poucos códigos de recuperação.'}
                  </strong>{' '}
                  Se perder o celular do autenticador, são eles que deixam você entrar. Use "Gerar novos
                  códigos" abaixo: os antigos deixam de valer.
                </div>
              )}

              {!enabled && !setup && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void handleStartSetup()}
                  disabled={setupLoading || !serverReady}
                >
                  {setupLoading ? 'Preparando…' : 'Ativar a verificação em duas etapas'}
                </button>
              )}

              {!enabled && setup && (
                <div className="security-setup">
                  <img src={setup.qrDataUrl} alt="QR code para o aplicativo autenticador" />
                  <div>
                    <ol className="security-steps">
                      <li>Abra o aplicativo autenticador e escaneie o QR code.</li>
                      <li>
                        Não consegue escanear? Informe esta chave manualmente:
                        <div className="security-secret-row">
                          <code className="security-secret">{setup.secret}</code>
                          <button type="button" className="btn-small" onClick={() => void handleCopySecret()}>
                            Copiar
                          </button>
                        </div>
                      </li>
                      <li>Digite o código de 6 dígitos gerado pelo aplicativo para confirmar.</li>
                    </ol>
                    <form className="security-form" onSubmit={(e) => void handleEnable(e)}>
                      <label>
                        Senha atual
                        <input
                          type="password"
                          autoComplete="current-password"
                          value={enablePassword}
                          onChange={(e) => setEnablePassword(e.target.value)}
                          required
                        />
                      </label>
                      <label>
                        Código do autenticador
                        <input
                          type="text"
                          className="security-code-input"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          placeholder="000000"
                          value={enableCode}
                          onChange={(e) => setEnableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          required
                        />
                      </label>
                      <button type="submit" className="btn-primary" disabled={enabling}>
                        {enabling ? 'Confirmando…' : 'Confirmar e ativar'}
                      </button>
                      <button type="button" className="btn-small" onClick={() => setSetup(null)} disabled={enabling}>
                        Cancelar
                      </button>
                    </form>
                  </div>
                </div>
              )}

              {enabled && !disableOpen && !regenOpen && (
                <div className="security-status-row">
                  <button type="button" className="btn-small" onClick={() => setRegenOpen(true)}>
                    Gerar novos códigos
                  </button>
                  <button type="button" className="btn-small danger" onClick={() => setDisableOpen(true)}>
                    Desativar a verificação
                  </button>
                </div>
              )}

              {enabled && regenOpen && (
                <form className="security-form" onSubmit={(e) => void handleRegenerate(e)}>
                  <p className="security-muted security-form-intro">
                    Confirme com a senha e o código do autenticador. Os códigos novos aparecem uma única
                    vez; os antigos deixam de valer.
                  </p>
                  <label>
                    Senha atual
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={regenPassword}
                      onChange={(e) => setRegenPassword(e.target.value)}
                      required
                    />
                  </label>
                  <label>
                    Código do autenticador
                    <input
                      type="text"
                      className="security-code-input"
                      autoComplete="one-time-code"
                      maxLength={11}
                      placeholder="000000"
                      value={regenCode}
                      onChange={(e) => setRegenCode(e.target.value.replace(/[^a-z0-9-]/gi, '').slice(0, 11))}
                      required
                    />
                  </label>
                  <button type="submit" className="btn-primary" disabled={regenerating}>
                    {regenerating ? 'Gerando…' : 'Gerar códigos'}
                  </button>
                  <button type="button" className="btn-small" onClick={cancelRegenerate} disabled={regenerating}>
                    Cancelar
                  </button>
                </form>
              )}

              {enabled && disableOpen && (
                <form className="security-form" onSubmit={(e) => void handleDisable(e)}>
                  <label>
                    Senha atual
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={disablePassword}
                      onChange={(e) => setDisablePassword(e.target.value)}
                      required
                    />
                  </label>
                  <label>
                    Código do autenticador
                    <input
                      type="text"
                      className="security-code-input"
                      autoComplete="one-time-code"
                      maxLength={11}
                      placeholder="000000"
                      value={disableCode}
                      onChange={(e) => setDisableCode(e.target.value.replace(/[^a-z0-9-]/gi, '').slice(0, 11))}
                      required
                    />
                  </label>
                  <button type="submit" className="btn-small danger" disabled={disabling}>
                    {disabling ? 'Desativando…' : 'Confirmar desativação'}
                  </button>
                  <button type="button" className="btn-small" onClick={cancelDisable} disabled={disabling}>
                    Cancelar
                  </button>
                </form>
              )}
            </>
          )}
        </section>

        {/* ===== Senha e sessões ===== */}
        <section className="security-card" aria-labelledby="sec-password">
          <h2 id="sec-password">Senha e sessões</h2>
          <p className="card-hint">
            Trocar a senha encerra as sessões nos outros aparelhos. "Sair" no menu encerra só este
            navegador; para encerrar em todos, use o botão abaixo.
          </p>
          <div className="security-status-row">
            <button type="button" className="btn-primary" onClick={() => navigate('/trocar-senha')}>
              Trocar senha
            </button>
            <button
              type="button"
              className="btn-primary security-btn-outline-danger"
              onClick={() => void handleLogoutAll()}
              disabled={loggingOutAll}
            >
              {loggingOutAll ? 'Encerrando…' : 'Sair de todos os aparelhos'}
            </button>
          </div>
        </section>

        {/* ===== Dispositivos ===== */}
        <section className="security-card" aria-labelledby="sec-devices">
          <h2 id="sec-devices">Dispositivos</h2>
          <p className="card-hint">
            Navegadores e aparelhos que já acessaram sua conta. "Esquecer" tira o aparelho da lista
            de conhecidos e, por segurança, encerra todas as outras sessões da conta (app e outros
            navegadores); você continua conectado aqui.
          </p>

          {devicesLoading ? (
            <p className="security-muted">Carregando dispositivos…</p>
          ) : devicesError ? (
            <div className="security-notice red">{devicesError}</div>
          ) : devices.length === 0 ? (
            <p className="security-muted">Nenhum dispositivo registrado.</p>
          ) : (
            <div className="table-container">
              <table className="data-table security-devices-table">
                <thead>
                  <tr>
                    <th>Dispositivo</th>
                    <th>Último IP</th>
                    <th>Primeiro acesso</th>
                    <th>Último acesso</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.map((device) => (
                    <tr key={device.id} className={device.revokedAt ? 'security-row-revoked' : ''}>
                      <td data-label="Dispositivo">
                        <strong>{device.label || 'Dispositivo sem nome'}</strong>
                        {device.current && (
                          <span className="status-badge blue security-inline-badge">este dispositivo</span>
                        )}
                        {device.revokedAt && (
                          <span className="status-badge gray security-inline-badge">
                            esquecido em {formatDateTime(device.revokedAt)}
                          </span>
                        )}
                      </td>
                      <td data-label="Último IP">{device.lastIp || '—'}</td>
                      <td data-label="Primeiro acesso">{formatDateTime(device.firstSeenAt)}</td>
                      <td data-label="Último acesso">{formatDateTime(device.lastSeenAt)}</td>
                      <td className="actions-cell" data-label="Ações">
                        {!device.revokedAt && (
                          <button
                            type="button"
                            className="btn-small danger"
                            onClick={() => void handleForget(device)}
                            disabled={forgettingId === device.id}
                          >
                            {forgettingId === device.id ? 'Esquecendo…' : 'Esquecer'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ===== Atividade recente ===== */}
        <section className="security-card" aria-labelledby="sec-activity">
          <h2 id="sec-activity">Atividade recente</h2>
          <p className="card-hint">
            Entradas, alterações de segurança e de dados feitas na sua conta, por você ou pela
            administração
            {activityTotal > activity.length
              ? ` — mostrando as ${activity.length} mais recentes de ${activityTotal}`
              : ''}
            .
          </p>

          {activityLoading ? (
            <p className="security-muted">Carregando atividade…</p>
          ) : activityError ? (
            <div className="security-notice red">{activityError}</div>
          ) : activity.length === 0 ? (
            <p className="security-muted">Nenhuma atividade registrada.</p>
          ) : (
            <ul className="security-activity">
              {activity.map((item) => {
                const details = activityDetails(item.action, item.metadata);
                const action = actionLabel(item.action);
                // A própria conta vira "Sua conta"; nenhum código interno aparece
                const target =
                  item.entity === 'User' && item.entityId === user?.id
                    ? 'Sua conta'
                    : item.entity
                      ? entityLabel(item.entity)
                      : '';
                return (
                  <li key={item.id}>
                    <time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time>
                    <span className="security-activity-action">{action}</span>
                    {target && target !== action && <span className="security-muted">{target}</span>}
                    {item.actorEmail && item.actorEmail !== user?.email && (
                      <span className="security-muted">por {displayEmail(item.actorEmail) || 'outra conta'}</span>
                    )}
                    {details.length > 0 && (
                      <span className="security-activity-details">{details.join(' · ')}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* ===== Modal: códigos de recuperação (mostrados UMA vez) ===== */}
      {backupCodes && (
        <div className="module-modal-overlay" {...codesDialog.overlayProps}>
          <div className="module-modal" {...codesDialog.dialogProps}>
            <h2 {...codesDialog.titleProps}>Guarde seus códigos de recuperação</h2>
            <p className="security-modal-text">
              Use um destes códigos se perder o acesso ao aplicativo autenticador.{' '}
              <strong>Cada código vale uma única vez e eles não serão exibidos novamente.</strong>
            </p>
            {backupCodes.length === 0 ? (
              <div className="security-notice amber">
                O servidor não devolveu códigos de recuperação. Guarde bem o acesso ao aplicativo
                autenticador ou peça ao suporte.
              </div>
            ) : (
              <div className="security-codes">
                {backupCodes.map((code) => (
                  <span key={code}>{code}</span>
                ))}
              </div>
            )}
            <div className="security-codes-actions">
              <button type="button" className="btn-small" onClick={() => void handleCopyCodes()} disabled={backupCodes.length === 0}>
                Copiar
              </button>
              <button type="button" className="btn-small" onClick={handleDownloadCodes} disabled={backupCodes.length === 0}>
                Baixar .txt
              </button>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-submit" onClick={() => void handleCloseCodes()}>
                Concluir
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SecurityPage;
