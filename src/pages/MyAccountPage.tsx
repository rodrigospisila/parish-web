import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import TitleIcon from '../components/TitleIcon';
import UserPhotoAvatar, { announceAvatarUpdated } from '../components/UserPhotoAvatar';
import { ErrorState, SubmitButton, useSubmitLock } from '../components/ui';
import { ROLE_LABELS, useAuth } from '../contexts/AuthContext';
import api, { getErrorMessage } from '../services/api';
import { notify, confirm } from '../services/notification.service';
import { displayEmail } from '../utils/displayEmail';
import { formatPhoneDisplay, maskBrPhone, phoneForApi } from '../utils/phone';

const API_URL = import.meta.env.VITE_API_URL;

/** Limite do POST /users/me/avatar (FileInterceptor da API). */
const AVATAR_MAX_BYTES = 3 * 1024 * 1024;
/** Lado maior da foto reduzida no navegador (o avatar aparece no máximo com 72 px). */
const AVATAR_MAX_SIDE = 800;

/** Seletores de "Vincular outra comunidade": mesma cara dos campos do painel e alvo de toque de 44 px. */
const linkSelectStyle: React.CSSProperties = {
  flex: '1 1 180px',
  minWidth: 0,
  minHeight: 'var(--parish-touch-target)',
  padding: '0.5rem 0.75rem',
  border: '1px solid var(--parish-field-border)',
  borderRadius: 8,
  background: '#fff',
  color: 'var(--parish-ink)',
};

/**
 * Foto do celular costuma ter de 3 a 8 MB: reduz no navegador (JPEG, lado
 * maior de 800 px) para caber no limite. Devolve null se o navegador não
 * conseguir ler a imagem.
 */
async function shrinkPhoto(file: File): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, AVATAR_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    // PNG com transparência: fundo branco em vez de preto no JPEG
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  } catch {
    return null;
  }
}

interface CommunityLink {
  id: string;
  communityId: string;
  isPrimary: boolean;
  isActive: boolean;
  community: { id: string; name: string; parish?: { id: string; name: string } };
}

interface DioceseOption {
  id: string;
  name: string;
}

interface ParishTree {
  id: string;
  name: string;
  communities?: { id: string; name: string }[];
}

type PhoneStep = 'idle' | 'codeSent' | 'verified';

/** Minha conta: dados básicos + vínculos multi-comunidade (Fase 3). */
const MyAccountPage: React.FC = () => {
  const { user, refreshUser, updateUser } = useAuth();
  const [links, setLinks] = useState<CommunityLink[]>([]);
  const [memberMissing, setMemberMissing] = useState(false);
  const [linksError, setLinksError] = useState('');
  const [dioceses, setDioceses] = useState<DioceseOption[]>([]);
  const [dioceseId, setDioceseId] = useState('');
  const [parishes, setParishes] = useState<ParishTree[]>([]);
  const [parishId, setParishId] = useState('');
  const [communityId, setCommunityId] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  // Correção dos próprios dados (PATCH /users/me): nome livre; e-mail e celular
  // são os canais de login e recuperação, por isso pedem a senha atual
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [phoneStep, setPhoneStep] = useState<PhoneStep>('idle');
  const [phoneToken, setPhoneToken] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [editError, setEditError] = useState('');
  const saveData = useSubmitLock();
  const phoneAction = useSubmitLock();

  const realEmail = displayEmail(user?.email);
  const emailChanged = editEmail.trim().toLowerCase() !== realEmail.toLowerCase();
  const needsPassword = (emailChanged && editEmail.trim() !== '') || phoneStep === 'verified';

  const openEdit = () => {
    setEditName(user?.name ?? '');
    setEditEmail(realEmail);
    setNewPhone('');
    setPhoneCode('');
    setPhoneStep('idle');
    setPhoneToken('');
    setCurrentPassword('');
    setEditError('');
    setEditing(true);
  };

  const closeEdit = () => {
    setEditing(false);
    setCurrentPassword('');
    setEditError('');
  };

  const handleSendPhoneCode = () =>
    phoneAction.run(async () => {
      setEditError('');
      if (!newPhone.trim()) {
        setEditError('Digite o celular novo com DDD.');
        return;
      }
      try {
        await api.post('/auth/otp/send', { phone: phoneForApi(newPhone) });
        setPhoneCode('');
        setPhoneStep('codeSent');
        notify.info('Enviamos um código por SMS para o celular novo.');
      } catch (error) {
        setEditError(getErrorMessage(error, 'Não foi possível enviar o código'));
      }
    });

  const handleVerifyPhoneCode = () =>
    phoneAction.run(async () => {
      setEditError('');
      if (!/^\d{6}$/.test(phoneCode.trim())) {
        setEditError('Digite os 6 números do código que chegou por SMS.');
        return;
      }
      try {
        const { data } = await api.post<{ verifiedPhoneToken?: string }>('/auth/otp/verify', {
          phone: phoneForApi(newPhone),
          code: phoneCode.trim(),
        });
        if (!data?.verifiedPhoneToken) {
          setEditError('Não foi possível confirmar o código. Peça outro.');
          return;
        }
        setPhoneToken(data.verifiedPhoneToken);
        setPhoneStep('verified');
      } catch (error) {
        setEditError(getErrorMessage(error, 'Não foi possível confirmar o código'));
      }
    });

  const handleSaveData = (event: React.FormEvent) => {
    event.preventDefault();
    void saveData.run(async () => {
      setEditError('');
      const name = editName.trim().replace(/\s+/g, ' ');
      const email = editEmail.trim();
      if (!name) {
        setEditError('Informe o seu nome.');
        return;
      }
      if (realEmail && !email) {
        setEditError('Informe o e-mail. Ele é usado para entrar e para recuperar a senha.');
        return;
      }
      if (phoneStep === 'idle' && newPhone.trim()) {
        setEditError('Para trocar o celular, toque em "Enviar código por SMS" e confirme o código. Para manter o atual, apague o número.');
        return;
      }
      if (phoneStep === 'codeSent') {
        setEditError('Confirme o código do SMS antes de salvar, ou apague o número para manter o celular atual.');
        return;
      }
      const body: { name?: string; email?: string; verifiedPhoneToken?: string; currentPassword?: string } = {};
      if (name !== user?.name) body.name = name;
      if (email && emailChanged) body.email = email;
      if (phoneStep === 'verified' && phoneToken) body.verifiedPhoneToken = phoneToken;
      if (!body.name && !body.email && !body.verifiedPhoneToken) {
        closeEdit();
        return;
      }
      if (body.email || body.verifiedPhoneToken) {
        if (!currentPassword) {
          setEditError('Digite a sua senha atual para trocar o e-mail ou o celular.');
          return;
        }
        body.currentPassword = currentPassword;
      }
      try {
        const { data } = await api.patch('/users/me', body);
        updateUser({
          name: data?.name ?? name,
          email: data?.email ?? user?.email ?? '',
          phone: data?.phone ?? user?.phone,
        });
        notify.success('Seus dados foram atualizados.');
        closeEdit();
      } catch (error) {
        setEditError(getErrorMessage(error, 'Não foi possível salvar os seus dados'));
      }
    });
  };

  const headers = () => ({
    headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
  });

  const handleAvatarFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setAvatarBusy(true);
    try {
      let upload: Blob = file;
      let fileName = file.name;
      if (file.size > AVATAR_MAX_BYTES) {
        const reduced = await shrinkPhoto(file);
        if (!reduced || reduced.size > AVATAR_MAX_BYTES) {
          notify.error('A foto precisa ter até 3 MB. Escolha outra ou reduza o tamanho.');
          return;
        }
        upload = reduced;
        fileName = 'foto.jpg';
      }
      const formData = new FormData();
      formData.append('file', upload, fileName);
      // Envio pelo celular com sinal fraco pode passar do prazo padrão
      await axios.post(`${API_URL}/users/me/avatar`, formData, { ...headers(), timeout: 120_000 });
      announceAvatarUpdated();
      notify.success('Foto de perfil atualizada!');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível enviar a foto'));
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleRemoveAvatar = async () => {
    setAvatarBusy(true);
    try {
      await axios.delete(`${API_URL}/users/me/avatar`, headers());
      announceAvatarUpdated();
      notify.success('Foto removida.');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível remover a foto'));
    } finally {
      setAvatarBusy(false);
    }
  };

  const loadLinks = async () => {
    setLinksError('');
    try {
      // Conta de gestão sem ficha de membro: nem pede os vínculos (a rota responde 404)
      const { data: me } = await axios.get(`${API_URL}/users/me`, headers());
      if (!me?.member?.id) {
        setMemberMissing(true);
        setLinks([]);
        return;
      }
      const response = await axios.get(`${API_URL}/members/me/communities`, headers());
      setLinks((response.data || []).filter((link: CommunityLink) => link.isActive !== false));
      setMemberMissing(false);
    } catch (error) {
      setLinks([]);
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        setMemberMissing(true);
        return;
      }
      // Falha ao carregar não vira "Nenhum vínculo encontrado"
      setLinksError(getErrorMessage(error, 'Não foi possível carregar as suas comunidades.'));
    }
  };

  useEffect(() => {
    void loadLinks();
    axios
      .get(`${API_URL}/dioceses`, headers())
      .then((response) => setDioceses(response.data || []))
      .catch(() => setDioceses([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Cascata: carregar paróquias/comunidades da diocese escolhida
  useEffect(() => {
    if (!dioceseId) {
      setParishes([]);
      setParishId('');
      setCommunityId('');
      return;
    }
    axios
      .get(`${API_URL}/dioceses/${dioceseId}`, headers())
      .then((response) => setParishes(response.data?.parishes || []))
      .catch(() => setParishes([]));
    setParishId('');
    setCommunityId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dioceseId]);

  const communities = parishes.find((parish) => parish.id === parishId)?.communities ?? [];
  const alreadyLinked = new Set(links.map((link) => link.communityId));
  // Papéis de gestão têm o escopo atrelado à comunidade — a troca de principal
  // é feita por um administrador (o backend também bloqueia).
  const canChangePrimary = ['FAITHFUL', 'VOLUNTEER'].includes(user?.role ?? '');

  const handleAdd = async () => {
    if (!communityId) {
      notify.warning('Selecione a comunidade para vincular');
      return;
    }
    if (!consent) {
      notify.warning('Marque a autorização abaixo para criar o vínculo');
      return;
    }
    setBusy(true);
    try {
      await axios.post(
        `${API_URL}/members/me/communities`,
        { communityId, consentGiven: true },
        headers(),
      );
      notify.success('Comunidade vinculada! Você já aparece para os coordenadores de lá.');
      setCommunityId('');
      setConsent(false);
      await loadLinks();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível vincular a comunidade'));
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async (link: CommunityLink) => {
    const ok = await confirm.action(
      'Remover vínculo',
      `Remover seu vínculo com ${link.community.name}? Você deixa de aparecer para a coordenação e de ser escalado nessa comunidade, e as participações em pastorais de lá são encerradas.`,
      'Remover vínculo',
    );
    if (!ok) return;
    setBusy(true);
    try {
      await axios.delete(`${API_URL}/members/me/communities/${link.communityId}`, headers());
      notify.success('Vínculo removido.');
      await loadLinks();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível remover o vínculo'));
    } finally {
      setBusy(false);
    }
  };

  const handleMakePrimary = async (link: CommunityLink) => {
    const ok = await confirm.action(
      'Trocar comunidade principal',
      `${link.community.name} vira sua comunidade principal (a atual passa a ser vínculo secundário). Seu acesso e suas telas passam a usar a nova comunidade.`,
      'Tornar principal',
    );
    if (!ok) return;
    setBusy(true);
    try {
      await axios.patch(
        `${API_URL}/users/me/community`,
        { communityId: link.communityId },
        headers(),
      );
      notify.success(`${link.community.name} agora é sua comunidade principal.`);
      await refreshUser();
      await loadLinks();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível trocar a comunidade principal'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="members-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}>
          <TitleIcon name="oracao" />Minha conta
        </h1>
      </div>

      <div
        style={{
          background: '#fff',
          border: '1px solid #e4ebf4',
          borderRadius: 14,
          padding: '1.2rem 1.4rem',
          marginBottom: '1rem',
          maxWidth: 'var(--parish-content-narrow)',
        }}
      >
        <h3 style={{ margin: '0 0 0.8rem' }}>Dados</h3>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
          <UserPhotoAvatar userId={user?.id} name={user?.name || user?.email || 'Usuário'} size={72} />
          <div style={{ minWidth: 0, flex: '1 1 200px' }}>
            <p style={{ margin: '0.2rem 0', overflowWrap: 'anywhere' }}>
              <strong>{user?.name}</strong>{realEmail ? ` · ${realEmail}` : ''}
            </p>
            {user?.phone && (
              <p style={{ margin: '0.2rem 0', color: '#66788c' }}>Celular: {formatPhoneDisplay(user.phone)}</p>
            )}
            <p style={{ margin: '0.2rem 0', color: '#66788c' }}>
              {ROLE_LABELS[user?.role ?? ''] ?? user?.role}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.5rem' }}>
              <button
                type="button"
                className="ui-btn ui-btn--outline"
                disabled={avatarBusy}
                onClick={() => avatarInputRef.current?.click()}
              >
                {avatarBusy ? 'Enviando…' : 'Trocar foto'}
              </button>
              <button
                type="button"
                className="ui-btn ui-btn--outline"
                disabled={avatarBusy}
                onClick={() => void handleRemoveAvatar()}
              >
                Remover foto
              </button>
              {!editing && (
                <button type="button" className="ui-btn ui-btn--outline" onClick={openEdit}>
                  Editar meus dados
                </button>
              )}
            </div>
            <p style={{ margin: '0.4rem 0 0', color: 'var(--parish-text-muted)', fontSize: '0.85rem' }}>
              Foto em JPG, PNG ou WebP, até 3 MB (fotos maiores são reduzidas automaticamente).
            </p>
            <input
              type="file"
              hidden
              ref={avatarInputRef}
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => void handleAvatarFile(e)}
            />
          </div>
        </div>

        {/* Conta criada só com celular: o e-mail técnico nunca aparece e não serve para recuperar a senha */}
        {!realEmail && !editing && (
          <div
            role="note"
            style={{
              marginTop: '1rem',
              padding: '0.75rem 1rem',
              borderRadius: 10,
              background: 'var(--parish-warning-soft)',
              color: 'var(--parish-warning-ink)',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '0.6rem',
            }}
          >
            <span style={{ flex: '1 1 240px' }}>
              Sua conta ainda não tem e-mail. Cadastre um e-mail para recuperar a senha e receber os avisos de
              segurança.
            </span>
            <button type="button" className="btn-secondary" onClick={openEdit}>
              Cadastrar e-mail
            </button>
          </div>
        )}

        {editing && (
          <form onSubmit={handleSaveData} noValidate style={{ marginTop: '1.2rem', maxWidth: 460 }}>
            <h4 style={{ margin: '0 0 0.8rem' }}>Editar meus dados</h4>
            <div className="form-group">
              <label htmlFor="conta-nome">Nome completo</label>
              <input
                id="conta-nome"
                type="text"
                autoComplete="name"
                maxLength={120}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="conta-email">E-mail</label>
              <input
                id="conta-email"
                type="email"
                autoComplete="email"
                inputMode="email"
                value={editEmail}
                placeholder={realEmail ? undefined : 'seuemail@exemplo.com'}
                onChange={(e) => setEditEmail(e.target.value)}
              />
              {!realEmail && (
                <small style={{ display: 'block', marginTop: 4, color: 'var(--parish-text-muted)' }}>
                  Cadastre um e-mail para recuperar a senha.
                </small>
              )}
            </div>
            <div className="form-group">
              <label htmlFor="conta-celular">{user?.phone ? 'Celular novo' : 'Celular'}</label>
              {user?.phone && (
                <small style={{ display: 'block', marginBottom: 4, color: 'var(--parish-text-muted)' }}>
                  Atual: {formatPhoneDisplay(user.phone)}. Deixe em branco para manter.
                </small>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                <input
                  id="conta-celular"
                  type="tel"
                  autoComplete="tel"
                  inputMode="tel"
                  placeholder="(42) 99999-8888"
                  value={newPhone}
                  disabled={phoneStep === 'verified'}
                  onChange={(e) => {
                    setNewPhone(maskBrPhone(e.target.value));
                    setPhoneStep('idle');
                    setPhoneToken('');
                  }}
                  style={{ flex: '1 1 180px', minWidth: 0 }}
                />
                {phoneStep === 'idle' && newPhone.trim() !== '' && (
                  <SubmitButton
                    type="button"
                    className="btn-secondary"
                    busy={phoneAction.busy}
                    busyLabel="Enviando…"
                    onClick={() => void handleSendPhoneCode()}
                  >
                    Enviar código por SMS
                  </SubmitButton>
                )}
                {phoneStep === 'verified' && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setNewPhone('');
                      setPhoneStep('idle');
                      setPhoneToken('');
                    }}
                  >
                    Não trocar o celular
                  </button>
                )}
              </div>
              {phoneStep === 'verified' && (
                <small role="status" style={{ display: 'block', marginTop: 4, color: 'var(--parish-success-ink)' }}>
                  Celular novo confirmado. Salve para concluir a troca.
                </small>
              )}
            </div>
            {phoneStep === 'codeSent' && (
              <div className="form-group">
                <label htmlFor="conta-codigo">Código recebido por SMS</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <input
                    id="conta-codigo"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    autoFocus
                    value={phoneCode}
                    onChange={(e) => setPhoneCode(e.target.value.replace(/\D/g, ''))}
                    style={{ flex: '1 1 120px', minWidth: 0 }}
                  />
                  <SubmitButton
                    type="button"
                    className="btn-secondary"
                    busy={phoneAction.busy}
                    busyLabel="Conferindo…"
                    onClick={() => void handleVerifyPhoneCode()}
                  >
                    Confirmar código
                  </SubmitButton>
                </div>
              </div>
            )}
            {needsPassword && (
              <div className="form-group">
                <label htmlFor="conta-senha">Senha atual</label>
                <input
                  id="conta-senha"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
                <small style={{ display: 'block', marginTop: 4, color: 'var(--parish-text-muted)' }}>
                  O e-mail e o celular servem para entrar e recuperar a senha: por segurança, confirme com a sua senha.
                </small>
              </div>
            )}
            {editError && (
              <p className="ui-field-error" role="alert" style={{ margin: '0 0 0.8rem' }}>
                {editError}
              </p>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
              <button type="button" className="btn-secondary" onClick={closeEdit} disabled={saveData.busy}>
                Cancelar
              </button>
              <SubmitButton className="btn-primary" busy={saveData.busy}>
                Salvar
              </SubmitButton>
            </div>
          </form>
        )}
      </div>

      <div
        style={{
          background: '#fff',
          border: '1px solid #e4ebf4',
          borderRadius: 14,
          padding: '1.2rem 1.4rem',
          marginBottom: '1rem',
          maxWidth: 'var(--parish-content-narrow)',
        }}
      >
        <h3 style={{ margin: '0 0 0.4rem' }}>Segurança</h3>
        <p style={{ margin: '0 0 0.8rem', color: '#66788c', fontSize: '0.9rem' }}>
          Verificação em duas etapas:{' '}
          <strong style={{ color: user?.twoFactorEnabled ? 'var(--parish-success-ink)' : 'var(--parish-gold-ink)' }}>
            {user?.twoFactorEnabled ? 'ativa' : 'inativa'}
          </strong>
          . Ative ou desative a verificação, veja os aparelhos conectados e a atividade recente da conta.
        </p>
        <Link to="/admin/security" className="ui-btn ui-btn--outline">
          Abrir Segurança
        </Link>
      </div>

      {/* Direitos do titular (LGPD — B62): consentimentos, exportação e exclusão */}
      <div
        style={{
          background: '#fff',
          border: '1px solid #e4ebf4',
          borderRadius: 14,
          padding: '1.2rem 1.4rem',
          marginBottom: '1rem',
          maxWidth: 'var(--parish-content-narrow)',
        }}
      >
        <h3 style={{ margin: '0 0 0.4rem' }}>Privacidade e meus dados</h3>
        <p style={{ margin: '0 0 0.8rem', color: '#66788c', fontSize: '0.9rem' }}>
          Revogue consentimentos, saia das comunicações, baixe os seus dados ou exclua a conta.
        </p>
        <Link to="/admin/my-data" className="ui-btn ui-btn--outline">
          Abrir Privacidade
        </Link>
      </div>

      <div
        style={{
          background: '#fff',
          border: '1px solid #e4ebf4',
          borderRadius: 14,
          padding: '1.2rem 1.4rem',
          maxWidth: 'var(--parish-content-narrow)',
        }}
      >
        <h3 style={{ margin: '0 0 0.4rem' }}>Minhas comunidades</h3>
        {memberMissing ? (
          <p style={{ margin: 0, color: 'var(--parish-text-muted)', fontSize: '0.9rem' }}>
            Sua conta de gestão não está ligada a uma ficha de membro. Se você também serve em
            pastorais ou escalas, cadastre-se em Membros com este e-mail.
          </p>
        ) : (
          <p style={{ margin: '0 0 1rem', color: '#66788c', fontSize: '0.9rem' }}>
            A <strong>principal</strong> é sua comunidade de referência. Vínculos secundários deixam
            você visível para os coordenadores daquela comunidade — para servir nas pastorais e
            escalas de lá.
          </p>
        )}

        {!memberMissing && (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: '1rem' }}>
              {links.map((link) => (
                <div
                  key={link.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    border: '1px solid #e2e8f0',
                    borderRadius: 10,
                    padding: '10px 14px',
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ flex: 1, fontWeight: 600, minWidth: 200 }}>
                    {link.community.name}
                    {link.community.parish?.name && (
                      <small style={{ color: '#66788c', fontWeight: 500 }}>
                        {' '}
                        · {link.community.parish.name}
                      </small>
                    )}
                    {link.isPrimary && (
                      <small style={{ color: '#1f9d61', fontWeight: 700 }}> · principal</small>
                    )}
                  </span>
                  {!link.isPrimary && (
                    <span style={{ display: 'inline-flex', gap: 8 }}>
                      {canChangePrimary && (
                        <button
                          type="button"
                          className="btn-small btn-surface"
                          disabled={busy}
                          onClick={() => void handleMakePrimary(link)}
                        >
                          Tornar principal
                        </button>
                      )}
                      <button
                        type="button"
                        className="remove-button"
                        style={{ padding: '6px 12px' }}
                        disabled={busy}
                        onClick={() => void handleRemove(link)}
                      >
                        Remover
                      </button>
                    </span>
                  )}
                </div>
              ))}
              {linksError && <ErrorState compact message={linksError} onRetry={() => void loadLinks()} />}
              {!linksError && links.length === 0 && (
                <p style={{ color: 'var(--parish-text-muted)', fontStyle: 'italic' }}>Nenhum vínculo encontrado.</p>
              )}
            </div>

            <h4 style={{ margin: '0 0 0.6rem' }}>Vincular outra comunidade</h4>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select
                aria-label="Diocese"
                value={dioceseId}
                onChange={(event) => setDioceseId(event.target.value)}
                style={linkSelectStyle}
              >
                <option value="">Diocese</option>
                {dioceses.map((diocese) => (
                  <option key={diocese.id} value={diocese.id}>
                    {diocese.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Paróquia"
                value={parishId}
                onChange={(event) => {
                  setParishId(event.target.value);
                  setCommunityId('');
                }}
                disabled={!dioceseId}
                style={linkSelectStyle}
              >
                <option value="">Paróquia</option>
                {parishes.map((parish) => (
                  <option key={parish.id} value={parish.id}>
                    {parish.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Comunidade"
                value={communityId}
                onChange={(event) => setCommunityId(event.target.value)}
                disabled={!parishId}
                style={linkSelectStyle}
              >
                <option value="">Comunidade</option>
                {communities
                  .filter((community) => !alreadyLinked.has(community.id))
                  .map((community) => (
                    <option key={community.id} value={community.id}>
                      {community.name}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                className="btn-small btn-submit"
                style={{ minHeight: 'var(--parish-touch-target)' }}
                disabled={busy || !communityId || !consent}
                onClick={() => void handleAdd()}
              >
                {busy ? 'Salvando…' : 'Vincular'}
              </button>
            </div>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                marginTop: 10,
                fontSize: '0.87rem',
                color: '#48607a',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={consent}
                onChange={(event) => setConsent(event.target.checked)}
              />
              Autorizo que os coordenadores dessa comunidade vejam meus dados de membro, como prevê a Lei Geral de Proteção de Dados
            </label>
          </>
        )}
      </div>
    </div>
  );
};

export default MyAccountPage;
