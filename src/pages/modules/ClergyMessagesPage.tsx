import React, { useState, useEffect, useCallback } from 'react';
import TitleIcon from '../../components/TitleIcon';
import api, { getErrorMessage } from '../../services/api';
import { notify, confirm } from '../../services/notification.service';
import { useAuth } from '../../contexts/AuthContext';
import MemberPickerSelect from '../../components/team/MemberPickerSelect';
import SearchSelect from '../../components/SearchSelect';
import { isPagedResponse, useDebouncedValue } from '../../utils/useDebouncedValue';
import {
  useDialog,
  ModalCloseButton,
  useSubmitLock,
  SubmitButton,
  confirmAction,
  ErrorState,
  EmptyState,
  CommunitySearchSelect,
} from '../../components/ui';
import './ModulePages.css';

interface ClergyMessage {
  id: string;
  title: string;
  body?: string | null;
  videoUrl?: string | null;
  senderTitle?: string | null;
  senderLabel?: string; // rótulo dinâmico: "Palavra do Bispo/Pároco/Diácono"
  audience: 'DIOCESE' | 'PARISH' | 'COMMUNITY' | 'PASTORAL' | 'MEMBER';
  publishedAt: string;
  sender?: { id: string; name: string; role: string } | null;
  diocese?: { id: string; name: string } | null;
  parish?: { id: string; name: string } | null;
  community?: { id: string; name: string } | null;
  communityPastoral?: { id: string; globalPastoral?: { name: string } | null } | null;
  member?: { id: string; fullName: string } | null;
}

interface Option {
  id: string;
  name: string;
}

interface PastoralOption {
  id: string;
  globalPastoral?: { name: string } | null;
}

const AUDIENCE_META: Record<ClergyMessage['audience'], { label: string; color: string }> = {
  DIOCESE: { label: 'Diocese inteira', color: 'blue' },
  PARISH: { label: 'Paróquia inteira', color: 'blue' },
  COMMUNITY: { label: 'Comunidade', color: 'green' },
  PASTORAL: { label: 'Pastoral', color: 'yellow' },
  MEMBER: { label: 'Pessoal', color: 'gray' },
};

/** Só link https vira botão/embed (mensagens antigas podem ter outro esquema, ex.: javascript:). */
const isHttpsUrl = (url?: string | null): url is string => !!url && /^https:\/\//i.test(url.trim());

/** Extrai o id de vídeo do YouTube para embed; null para outros provedores. */
function youtubeEmbedUrl(url?: string | null): string | null {
  if (!url) return null;
  const match = /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{6,})/i.exec(url);
  return match ? `https://www.youtube.com/embed/${match[1]}` : null;
}

const ClergyMessagesPage: React.FC = () => {
  const { user } = useAuth();
  const canSend = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR'].includes(user?.role ?? '');

  const [tab, setTab] = useState<'feed' | 'mine'>('feed');
  const [loading, setLoading] = useState(true);
  const [feed, setFeed] = useState<ClergyMessage[]>([]);
  const [mine, setMine] = useState<ClergyMessage[]>([]);
  const [loadError, setLoadError] = useState('');

  const [parishes, setParishes] = useState<Option[]>([]);
  const [parishTotal, setParishTotal] = useState(0);
  const [parishSearch, setParishSearch] = useState('');
  const parishTerm = useDebouncedValue(parishSearch.trim(), 350);
  // Nome da paróquia escolhida (a busca pode trocar a lista depois da escolha)
  const [parishName, setParishName] = useState('');
  const [pastorals, setPastorals] = useState<PastoralOption[]>([]);
  // Nome da comunidade escolhida, para a confirmação do envio
  const [communityName, setCommunityName] = useState('');

  const isDiocesanOrHigher = user?.role === 'DIOCESAN_ADMIN' || user?.role === 'SYSTEM_ADMIN';
  // "Diocese inteira" exige a diocese de quem envia: a plataforma não tem
  const canSendToDiocese = user?.role === 'DIOCESAN_ADMIN';

  // Corrigir mensagem publicada: título, assinatura, texto e vídeo (o alcance não muda)
  const [editing, setEditing] = useState<ClergyMessage | null>(null);
  const [editForm, setEditForm] = useState({ title: '', senderTitle: '', body: '', videoUrl: '' });
  const salvarEdicao = useSubmitLock();

  const [showComposer, setShowComposer] = useState(false);
  const publicar = useSubmitLock();
  const [form, setForm] = useState({
    title: '',
    body: '',
    videoUrl: '',
    senderTitle: '',
    audience: 'COMMUNITY',
    parishId: '',
    communityId: '',
    communityPastoralId: '',
    memberId: '',
  });
  const composerDialog = useDialog({
    open: showComposer,
    onClose: () => setShowComposer(false),
    isDirty: !!(form.title.trim() || form.body.trim() || form.videoUrl.trim()),
  });
  const editDialog = useDialog({
    open: !!editing,
    onClose: () => setEditing(null),
    isDirty:
      !!editing &&
      (editForm.title !== editing.title ||
        editForm.senderTitle !== (editing.senderTitle ?? '') ||
        editForm.body !== (editing.body ?? '') ||
        editForm.videoUrl !== (editing.videoUrl ?? '')),
  });

  const fetchData = useCallback(async () => {
    try {
      const requests: Promise<any>[] = [api.get('/clergy-messages')];
      if (canSend) requests.push(api.get('/clergy-messages/mine'));
      const [feedRes, mineRes] = await Promise.all(requests);
      setFeed(feedRes.data);
      if (mineRes) setMine(mineRes.data);
      setLoadError('');
    } catch (error) {
      // Sem a lista, a tela mostra o erro com "Tentar de novo" em vez de "nenhuma mensagem"
      setLoadError(getErrorMessage(error, 'Não foi possível carregar as mensagens.'));
    } finally {
      setLoading(false);
    }
  }, [canSend]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Paróquias só quando a pessoa escolhe "Paróquia inteira": busca paginada no servidor
  // (para a plataforma, a lista sem página seria o país inteiro)
  const needsParishes = canSend && isDiocesanOrHigher && form.audience === 'PARISH';
  useEffect(() => {
    if (!needsParishes) return;
    let cancelled = false;
    api
      .get('/parishes', { params: { page: 1, pageSize: 30, search: parishTerm || undefined } })
      .then(({ data }) => {
        if (cancelled) return;
        const rows: Option[] = isPagedResponse<Option>(data) ? data.items : Array.isArray(data) ? data : [];
        setParishes(rows);
        setParishTotal(isPagedResponse<Option>(data) ? data.total : rows.length);
      })
      .catch(() => {
        if (cancelled) return;
        setParishes([]);
        setParishTotal(0);
      });
    return () => {
      cancelled = true;
    };
  }, [needsParishes, parishTerm]);

  useEffect(() => {
    if (!form.communityId) {
      setPastorals([]);
      return;
    }
    api
      .get('/pastorals/community', { params: { communityId: form.communityId } })
      .then((res) => setPastorals(res.data))
      .catch(() => setPastorals([]));
  }, [form.communityId]);

  /** Para quem a mensagem vai, em palavras, e se gera aviso no celular */
  const describeAudience = (): { target: string; push: boolean } => {
    if (form.audience === 'DIOCESE') return { target: 'a diocese inteira', push: false };
    if (form.audience === 'PARISH') {
      return { target: parishName ? `a paróquia inteira: ${parishName}` : 'a paróquia inteira', push: false };
    }
    if (form.audience === 'COMMUNITY') {
      return { target: `a comunidade inteira: ${communityName || 'comunidade escolhida'}`, push: true };
    }
    if (form.audience === 'PASTORAL') {
      const pastoral = pastorals.find((p) => p.id === form.communityPastoralId)?.globalPastoral?.name;
      return { target: `a pastoral: ${pastoral ?? 'pastoral escolhida'}`, push: true };
    }
    return { target: 'o membro escolhido', push: true };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const videoUrl = form.videoUrl.trim();
    if (!form.body.trim() && !videoUrl) {
      notify.warning('Escreva a mensagem ou informe o link de um vídeo.');
      return;
    }
    if (videoUrl && !isHttpsUrl(videoUrl)) {
      notify.warning('Link do vídeo inválido — use um endereço que comece com https://');
      return;
    }
    if (form.audience === 'PARISH' && isDiocesanOrHigher && !form.parishId) {
      notify.warning('Escolha a paróquia.');
      return;
    }
    if ((form.audience === 'COMMUNITY' || form.audience === 'PASTORAL') && !form.communityId) {
      notify.warning('Escolha a comunidade.');
      return;
    }
    if (form.audience === 'MEMBER' && !form.memberId) {
      notify.warning('Escolha o membro que vai receber a mensagem.');
      return;
    }
    const { target, push } = describeAudience();
    const ok = await confirmAction({
      title: `Enviar para ${target}?`,
      text: push
        ? 'Quem recebe ganha um aviso no celular. O alcance não pode ser mudado depois.'
        : 'A mensagem aparece na lista de mensagens do app de todos. O alcance não pode ser mudado depois.',
      confirmLabel: 'Publicar',
      cancelLabel: 'Revisar',
    });
    if (!ok) return;
    await publicar.run(async () => {
      try {
        await api.post('/clergy-messages', {
          title: form.title,
          body: form.body || undefined,
          videoUrl: videoUrl || undefined,
          senderTitle: form.senderTitle || undefined,
          audience: form.audience,
          parishId: form.audience === 'PARISH' ? form.parishId || undefined : undefined,
          communityId: form.audience === 'COMMUNITY' ? form.communityId || undefined : undefined,
          communityPastoralId: form.audience === 'PASTORAL' ? form.communityPastoralId : undefined,
          memberId: form.audience === 'MEMBER' ? form.memberId : undefined,
        });
        notify.success('Mensagem publicada.');
        setShowComposer(false);
        setForm({ title: '', body: '', videoUrl: '', senderTitle: form.senderTitle, audience: 'COMMUNITY', parishId: '', communityId: '', communityPastoralId: '', memberId: '' });
        setCommunityName('');
        setParishName('');
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível publicar a mensagem.'));
      }
    });
  };

  const openEdit = (message: ClergyMessage) => {
    setEditing(message);
    setEditForm({
      title: message.title,
      senderTitle: message.senderTitle ?? '',
      body: message.body ?? '',
      videoUrl: message.videoUrl ?? '',
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const videoUrl = editForm.videoUrl.trim();
    if (!editForm.body.trim() && !videoUrl) {
      notify.warning('Escreva a mensagem ou informe o link de um vídeo.');
      return;
    }
    if (videoUrl && !isHttpsUrl(videoUrl)) {
      notify.warning('Link do vídeo inválido — use um endereço que comece com https://');
      return;
    }
    await salvarEdicao.run(async () => {
      try {
        await api.patch(`/clergy-messages/${editing.id}`, {
          title: editForm.title.trim(),
          senderTitle: editForm.senderTitle.trim() || null,
          body: editForm.body.trim() || null,
          videoUrl: videoUrl || null,
        });
        notify.success('Mensagem corrigida.');
        setEditing(null);
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar a mensagem.'));
      }
    });
  };

  const handleDelete = async (message: ClergyMessage) => {
    const confirmed = await confirm.delete(`a mensagem "${message.title}"`);
    if (!confirmed) return;
    try {
      await api.delete(`/clergy-messages/${message.id}`);
      notify.success('Mensagem removida.');
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível remover a mensagem.'));
    }
  };

  const targetLabel = (m: ClergyMessage) => {
    if (m.audience === 'DIOCESE') return m.diocese?.name ?? 'Diocese';
    if (m.audience === 'PARISH') return m.parish?.name ?? 'Paróquia';
    if (m.audience === 'COMMUNITY') return m.community?.name ?? 'Comunidade';
    if (m.audience === 'PASTORAL') return m.communityPastoral?.globalPastoral?.name ?? 'Pastoral';
    return m.member?.fullName ?? 'Membro';
  };

  const formatDate = (value: string) =>
    new Date(value).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  const renderMessageCard = (message: ClergyMessage, manageable: boolean) => {
    const meta = AUDIENCE_META[message.audience];
    const embed = youtubeEmbedUrl(message.videoUrl);
    return (
      <div key={message.id} className="module-card" style={{ maxWidth: 720 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="status-badge blue">📜 {message.senderLabel || 'Palavra pastoral'}</span>
          <span className={`status-badge ${meta.color} status-badge--wrap`}>{meta.label}: {targetLabel(message)}</span>
        </div>
        <h3 style={{ margin: '0.5rem 0 0.15rem 0' }}>{message.title}</h3>
        <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.85rem' }}>
          {message.senderTitle || message.sender?.name || 'Clero'} · {formatDate(message.publishedAt)}
        </p>
        {message.body && <p style={{ whiteSpace: 'pre-wrap', color: '#444' }}>{message.body}</p>}
        {embed ? (
          <div style={{ position: 'relative', paddingBottom: '56.25%', height: 0, borderRadius: 8, overflow: 'hidden' }}>
            <iframe
              src={embed}
              title={message.title}
              style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', border: 0 }}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>
        ) : (
          isHttpsUrl(message.videoUrl) && (
            <a className="btn-small" style={{ textDecoration: 'none', alignSelf: 'flex-start' }} href={message.videoUrl.trim()} target="_blank" rel="noreferrer">
              ▶️ Assistir vídeo
            </a>
          )
        )}
        {manageable && (
          <div className="card-footer">
            <button className="btn-small" onClick={() => openEdit(message)}>Editar</button>
            <button className="btn-small danger" onClick={() => handleDelete(message)}>Excluir</button>
          </div>
        )}
      </div>
    );
  };

  if (loading) return <div className="module-page"><div className="loading">Carregando…</div></div>;

  return (
    <div className="module-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="sacerdote" /> Palavra pastoral</h1>
        <div className="header-actions">
          {canSend && (
            <button className="btn-primary" onClick={() => setShowComposer(true)}>+ Nova mensagem</button>
          )}
        </div>
      </div>

      {canSend && (
        <div className="module-tabs">
          <button className={`tab-btn ${tab === 'feed' ? 'active' : ''}`} aria-pressed={tab === 'feed'} onClick={() => setTab('feed')}>
            Recebidas ({feed.length})
          </button>
          <button className={`tab-btn ${tab === 'mine' ? 'active' : ''}`} aria-pressed={tab === 'mine'} onClick={() => setTab('mine')}>
            Minhas mensagens ({mine.length})
          </button>
        </div>
      )}

      {loadError && (
        <ErrorState
          title="Não foi possível carregar as mensagens"
          message={loadError}
          onRetry={() => {
            setLoading(true);
            void fetchData();
          }}
        />
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        {(tab === 'feed' ? feed : mine).map((message) => renderMessageCard(message, tab === 'mine'))}
      </div>
      {!loadError && (tab === 'feed' ? feed : mine).length === 0 && (
        canSend ? (
          <EmptyState
            title={tab === 'feed' ? 'Ainda não há mensagens' : 'Você ainda não publicou mensagens'}
            description="A Palavra pastoral é um recado do pároco ou do clero que aparece no app dos fiéis. Quando ela vai para uma comunidade, uma pastoral ou um membro, essas pessoas também recebem uma notificação no celular."
            action={{ label: 'Escrever a primeira mensagem', onClick: () => setShowComposer(true) }}
          />
        ) : (
          <EmptyState title="Nenhuma mensagem para você ainda" compact />
        )
      )}

      {showComposer && (
        <div className="module-modal-overlay" {...composerDialog.overlayProps}>
          <div className="module-modal" {...composerDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowComposer(false)} />
            <h2 {...composerDialog.titleProps}>Nova mensagem</h2>
            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label htmlFor="mensagem-titulo">Título *</label>
                <input id="mensagem-titulo" type="text" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </div>
              <div className="form-group">
                <label htmlFor="mensagem-assinatura">Assinatura pastoral</label>
                <input
                  id="mensagem-assinatura"
                  type="text"
                  placeholder='Ex.: "Pe. João — Pároco", "Dom Carlos", "Diác. José"'
                  value={form.senderTitle}
                  onChange={(e) => setForm({ ...form, senderTitle: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label htmlFor="mensagem-texto">Mensagem (ou um link de vídeo abaixo)</label>
                <textarea id="mensagem-texto" rows={5} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
              </div>
              <div className="form-group">
                <label htmlFor="mensagem-video">Link de vídeo (YouTube etc.)</label>
                <input id="mensagem-video" type="url" placeholder="https://youtube.com/..." value={form.videoUrl} onChange={(e) => setForm({ ...form, videoUrl: e.target.value })} />
              </div>

              <div className="form-group">
                <label htmlFor="mensagem-publico">Enviar para *</label>
                <select id="mensagem-publico" value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}>
                  <option value="COMMUNITY">Comunidade inteira</option>
                  <option value="PASTORAL">Uma pastoral</option>
                  <option value="MEMBER">Um membro</option>
                  {(user?.role === 'PARISH_ADMIN' || user?.role === 'DIOCESAN_ADMIN' || user?.role === 'SYSTEM_ADMIN') && (
                    <option value="PARISH">Paróquia inteira</option>
                  )}
                  {canSendToDiocese && <option value="DIOCESE">Diocese inteira</option>}
                </select>
              </div>

              {form.audience === 'PARISH' && isDiocesanOrHigher && (
                <div className="form-group">
                  <label htmlFor="mensagem-paroquia">Paróquia *</label>
                  <SearchSelect
                    id="mensagem-paroquia"
                    options={[
                      ...(form.parishId && parishName && !parishes.some((p) => p.id === form.parishId)
                        ? [{ value: form.parishId, label: parishName }]
                        : []),
                      ...parishes.map((p) => ({ value: p.id, label: p.name })),
                    ]}
                    value={form.parishId}
                    onChange={(parishId) => {
                      setForm({ ...form, parishId });
                      setParishName(parishId ? parishes.find((p) => p.id === parishId)?.name ?? parishName : '');
                    }}
                    placeholder="Selecione a paróquia"
                    searchPlaceholder="Buscar paróquia pelo nome ou cidade…"
                    onSearchChange={setParishSearch}
                    footer={parishTotal > parishes.length ? `${parishes.length} de ${parishTotal} — digite para refinar` : undefined}
                  />
                </div>
              )}

              {(form.audience === 'COMMUNITY' || form.audience === 'PASTORAL') && (
                <div className="form-group">
                  <label htmlFor="mensagem-comunidade">Comunidade *</label>
                  <CommunitySearchSelect
                    id="mensagem-comunidade"
                    value={form.communityId}
                    onChange={(communityId, community) => {
                      setForm({ ...form, communityId, communityPastoralId: '' });
                      setCommunityName(community?.name ?? '');
                    }}
                    placeholder="Selecione a comunidade"
                    searchPlaceholder="Buscar comunidade…"
                  />
                </div>
              )}

              {form.audience === 'PASTORAL' && (
                <div className="form-group">
                  <label htmlFor="mensagem-pastoral">Pastoral *</label>
                  <select id="mensagem-pastoral" required value={form.communityPastoralId} onChange={(e) => setForm({ ...form, communityPastoralId: e.target.value })}>
                    <option value="">Selecione</option>
                    {pastorals.map((p) => <option key={p.id} value={p.id}>{p.globalPastoral?.name ?? 'Pastoral'}</option>)}
                  </select>
                </div>
              )}

              {form.audience === 'MEMBER' && (
                <div className="form-group">
                  <label htmlFor="mensagem-membro">Membro *</label>
                  <MemberPickerSelect
                    id="mensagem-membro"
                    serverSearch
                    localOptions={[]}
                    value={form.memberId}
                    onChange={(memberId) => setForm({ ...form, memberId })}
                    placeholder="Escolha o membro"
                  />
                </div>
              )}

              <p style={{ color: 'var(--parish-text-muted)', fontSize: '0.85rem' }}>
                Membro, pastoral e comunidade recebem um aviso no celular. Para a paróquia ou a diocese inteira, a mensagem aparece na lista de mensagens do app.
              </p>

              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowComposer(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={publicar.busy} busyLabel="Publicando…">
                  Publicar
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {editing && (
        <div className="module-modal-overlay" {...editDialog.overlayProps}>
          <div className="module-modal" {...editDialog.dialogProps}>
            <ModalCloseButton onClick={() => setEditing(null)} />
            <h2 {...editDialog.titleProps}>Corrigir mensagem</h2>
            <p style={{ color: '#666', marginTop: '-0.75rem', marginBottom: '1rem', fontSize: '0.9rem' }}>
              O alcance continua o mesmo ({AUDIENCE_META[editing.audience].label}: {targetLabel(editing)}) e não sai
              novo aviso no celular.
            </p>
            <form onSubmit={handleSaveEdit}>
              <div className="form-group">
                <label htmlFor="mensagem-editar-titulo">Título *</label>
                <input
                  id="mensagem-editar-titulo"
                  type="text"
                  required
                  value={editForm.title}
                  onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label htmlFor="mensagem-editar-assinatura">Assinatura pastoral</label>
                <input
                  id="mensagem-editar-assinatura"
                  type="text"
                  value={editForm.senderTitle}
                  onChange={(e) => setEditForm({ ...editForm, senderTitle: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label htmlFor="mensagem-editar-texto">Mensagem (ou um link de vídeo abaixo)</label>
                <textarea
                  id="mensagem-editar-texto"
                  rows={5}
                  value={editForm.body}
                  onChange={(e) => setEditForm({ ...editForm, body: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label htmlFor="mensagem-editar-video">Link de vídeo (YouTube etc.)</label>
                <input
                  id="mensagem-editar-video"
                  type="url"
                  placeholder="https://youtube.com/..."
                  value={editForm.videoUrl}
                  onChange={(e) => setEditForm({ ...editForm, videoUrl: e.target.value })}
                />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setEditing(null)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={salvarEdicao.busy} busyLabel="Salvando…">
                  Salvar
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default ClergyMessagesPage;
