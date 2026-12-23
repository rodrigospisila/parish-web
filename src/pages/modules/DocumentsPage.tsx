import React, { useState, useEffect, useCallback, useRef } from 'react';
import TitleIcon from '../../components/TitleIcon';
import { DateInput } from '../../components/DateInput';
import { civilDateInputValue, civilDateToIso, formatCivilDate } from '../../utils/dateFormat';
import api, { getErrorMessage } from '../../services/api';
import { notify, confirm } from '../../services/notification.service';
import {
  useDialog,
  ModalCloseButton,
  useSubmitLock,
  SubmitButton,
  ErrorState,
  EmptyState,
  CommunitySearchSelect,
} from '../../components/ui';
import './ModulePages.css';

interface PastoralDocument {
  id: string;
  title: string;
  category: string;
  currentVersion: number;
  fileUrl?: string | null;
  storageKey?: string | null;
  validUntil?: string | null;
  isArchived: boolean;
  communityId?: string | null;
  createdAt: string;
}

interface DocumentVersion {
  id: string;
  version: number;
  fileUrl?: string | null;
  notes?: string | null;
  createdAt: string;
}

interface DocumentDetail extends PastoralDocument {
  versions: DocumentVersion[];
}

const CATEGORIES = ['Ata', 'Regimento', 'Ofício', 'Comunicado', 'Formulário', 'Prestação de contas', 'Outros'];
const EMPTY_FORM = { title: '', category: '', communityId: '', fileUrl: '', validUntil: '' };

const DocumentsPage: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [documents, setDocuments] = useState<PastoralDocument[]>([]);
  const [loadError, setLoadError] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  // Categorias digitadas à mão também entram no filtro (somam as já vistas, mesmo com filtro ativo)
  const [extraCategories, setExtraCategories] = useState<string[]>([]);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [detail, setDetail] = useState<DocumentDetail | null>(null);

  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  // Edição: mesmo formulário, sem o link (arquivo novo entra como nova versão)
  const [editingDoc, setEditingDoc] = useState<PastoralDocument | null>(null);
  const [formInitial, setFormInitial] = useState(JSON.stringify(EMPTY_FORM));

  const [showVersionModal, setShowVersionModal] = useState(false);
  const [versionForm, setVersionForm] = useState({ fileUrl: '', notes: '' });

  const createLock = useSubmitLock();
  const versionLock = useSubmitLock();
  const createDialog = useDialog({
    open: showModal,
    onClose: () => setShowModal(false),
    isDirty: JSON.stringify(form) !== formInitial,
  });
  const versionDialog = useDialog({
    open: showVersionModal,
    onClose: () => setShowVersionModal(false),
    isDirty: Object.values(versionForm).some((value) => value.trim() !== ''),
  });

  const fetchData = useCallback(async () => {
    try {
      const docsRes = await api.get('/documents', {
        params: {
          category: categoryFilter || undefined,
          includeArchived: includeArchived ? 'true' : undefined,
        },
      });
      const docs: PastoralDocument[] = docsRes.data;
      setDocuments(docs);
      setExtraCategories((current) => {
        const extras = docs
          .map((doc) => doc.category)
          .filter((category) => category && !CATEGORIES.includes(category) && !current.includes(category));
        return extras.length ? [...current, ...new Set(extras)].sort((a, b) => a.localeCompare(b, 'pt-BR')) : current;
      });
      setLoadError('');
    } catch (error) {
      // Sem a lista, a tela mostra o erro com "Tentar de novo" em vez de "nenhum documento"
      setLoadError(getErrorMessage(error, 'Não foi possível carregar os documentos.'));
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, includeArchived]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // O painel abre depois da tabela: rola até ele e leva o foco ao título
  const detailPanelRef = useRef<HTMLDivElement>(null);
  const detailTitleRef = useRef<HTMLHeadingElement>(null);
  const detailId = detail?.id;
  useEffect(() => {
    if (!detailId) return;
    detailPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    detailTitleRef.current?.focus({ preventScroll: true });
  }, [detailId]);

  const openDetail = async (id: string) => {
    try {
      const res = await api.get(`/documents/${id}`);
      setDetail(res.data);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível abrir o documento.'));
    }
  };

  const openForm = (doc: PastoralDocument | null) => {
    const initial = doc
      ? {
          title: doc.title,
          category: doc.category,
          communityId: doc.communityId ?? '',
          fileUrl: '',
          validUntil: civilDateInputValue(doc.validUntil),
        }
      : EMPTY_FORM;
    setEditingDoc(doc);
    setForm(initial);
    setFormInitial(JSON.stringify(initial));
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await createLock.run(async () => {
      try {
        if (editingDoc) {
          await api.patch(`/documents/${editingDoc.id}`, {
            title: form.title.trim(),
            category: form.category.trim(),
            communityId: form.communityId || null,
            validUntil: civilDateToIso(form.validUntil) ?? null,
          });
        } else {
          await api.post('/documents', {
            title: form.title.trim(),
            category: form.category.trim(),
            communityId: form.communityId || undefined,
            fileUrl: form.fileUrl || undefined,
            validUntil: civilDateToIso(form.validUntil),
          });
        }
        notify.success(editingDoc ? 'Documento atualizado.' : 'Documento cadastrado.');
        setShowModal(false);
        if (editingDoc && detail?.id === editingDoc.id) openDetail(editingDoc.id);
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar o documento.'));
      }
    });
  };

  const handleAddVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    if (!versionForm.fileUrl.trim() && !versionForm.notes.trim()) {
      notify.warning('Informe o link do arquivo ou uma observação sobre o que mudou.');
      return;
    }
    await versionLock.run(async () => {
      try {
        await api.post(`/documents/${detail.id}/versions`, {
          fileUrl: versionForm.fileUrl || undefined,
          notes: versionForm.notes || undefined,
        });
        notify.success('Nova versão registrada.');
        setShowVersionModal(false);
        setVersionForm({ fileUrl: '', notes: '' });
        openDetail(detail.id);
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível registrar a versão.'));
      }
    });
  };

  const handleArchive = async (doc: PastoralDocument, isArchived: boolean) => {
    try {
      await api.patch(`/documents/${doc.id}/archive`, { isArchived });
      notify.success(isArchived ? 'Documento arquivado.' : 'Documento restaurado.');
      if (detail?.id === doc.id) openDetail(doc.id);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível arquivar o documento.'));
    }
  };

  const handleDelete = async (doc: PastoralDocument) => {
    const confirmed = await confirm.delete(`o documento "${doc.title}"`);
    if (!confirmed) return;
    try {
      await api.delete(`/documents/${doc.id}`);
      notify.success('Documento excluído.');
      if (detail?.id === doc.id) setDetail(null);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir o documento.'));
    }
  };

  const formatDate = (value?: string | null) => (value ? new Date(value).toLocaleDateString('pt-BR') : '—');
  // Validade é dia civil: o documento vale até o fim desse dia (horário de Brasília)
  const isExpired = (doc: PastoralDocument) =>
    !!doc.validUntil && civilDateInputValue(doc.validUntil) < civilDateInputValue(new Date());

  if (loading) return <div className="module-page"><div className="loading">Carregando…</div></div>;

  return (
    <div className="module-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="documento" /> Documentos</h1>
        <div className="header-actions">
          <button className="btn-primary" onClick={() => openForm(null)}>+ Novo Documento</button>
        </div>
      </div>

      <div className="filters">
        <select className="filter-select" aria-label="Categoria" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
          <option value="">Todas as categorias</option>
          {[...CATEGORIES, ...extraCategories].map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: '#555' }}>
          <input type="checkbox" checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} />
          Mostrar arquivados
        </label>
      </div>

      {loadError && (
        <ErrorState
          title="Não foi possível carregar os documentos"
          message={loadError}
          onRetry={() => {
            setLoading(true);
            void fetchData();
          }}
        />
      )}

      {!loadError && (
      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <th>Título</th>
              <th>Ações</th>
              <th>Categoria</th>
              <th>Versão</th>
              <th>Validade</th>
              <th>Situação</th>
            </tr>
          </thead>
          <tbody>
            {documents.map((doc) => (
              <tr key={doc.id} className={detail?.id === doc.id ? 'is-selected' : undefined}>
                <td><strong>{doc.title}</strong></td>
                <td className="actions-cell">
                  <button className="btn-small" onClick={() => openDetail(doc.id)}>Detalhes</button>
                  <button className="btn-small" onClick={() => openForm(doc)}>Editar</button>
                  {doc.fileUrl && (
                    <a className="btn-small" style={{ textDecoration: 'none' }} href={doc.fileUrl} target="_blank" rel="noreferrer">Abrir arquivo</a>
                  )}
                  {doc.isArchived ? (
                    <button className="btn-small" onClick={() => handleArchive(doc, false)}>Restaurar</button>
                  ) : (
                    <button className="btn-small warning" onClick={() => handleArchive(doc, true)}>Arquivar</button>
                  )}
                  <button className="btn-small danger" onClick={() => handleDelete(doc)}>Excluir</button>
                </td>
                <td><span className="status-badge gray">{doc.category}</span></td>
                <td>v{doc.currentVersion}</td>
                <td>
                  {formatCivilDate(doc.validUntil, '—')}
                  {isExpired(doc) && <span className="status-badge red" style={{ marginLeft: 6 }}>Vencido</span>}
                </td>
                <td>
                  {doc.isArchived
                    ? <span className="status-badge yellow">Arquivado</span>
                    : <span className="status-badge green">Vigente</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {documents.length === 0 && (
          categoryFilter ? (
            <EmptyState
              title="Nenhum documento nesta categoria"
              action={{ label: 'Ver todas as categorias', onClick: () => setCategoryFilter('') }}
              compact
            />
          ) : (
            <EmptyState
              title="Nenhum documento cadastrado"
              description="Guarde aqui atas, regimentos, ofícios e outros documentos, com a validade de cada um."
              action={{ label: '+ Novo documento', onClick: () => openForm(null) }}
              compact
            />
          )
        )}
      </div>
      )}

      {detail && (
        <div ref={detailPanelRef} className="detail-panel">
          <h2 ref={detailTitleRef} tabIndex={-1}>{detail.title} <span className="status-badge gray">{detail.category}</span></h2>
          <div className="detail-section">
            <div className="inline-form">
              <button className="btn-small success" onClick={() => setShowVersionModal(true)}>+ Nova versão</button>
              <button className="btn-small" onClick={() => setDetail(null)}>Fechar</button>
            </div>
          </div>
          <div className="detail-section">
            <h4>Histórico de versões</h4>
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr><th>Versão</th><th>Data</th><th>Observações</th><th>Arquivo</th></tr>
                </thead>
                <tbody>
                  {detail.versions.map((v) => (
                    <tr key={v.id}>
                      <td>v{v.version}</td>
                      <td>{formatDate(v.createdAt)}</td>
                      <td>{v.notes || '—'}</td>
                      <td>{v.fileUrl ? <a href={v.fileUrl} target="_blank" rel="noreferrer">Abrir</a> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {detail.versions.length === 0 && <div className="empty-state">Sem versões registradas.</div>}
            </div>
          </div>
        </div>
      )}

      {showModal && (
        <div className="module-modal-overlay" {...createDialog.overlayProps}>
          <div className="module-modal" {...createDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowModal(false)} />
            <h2 {...createDialog.titleProps}>{editingDoc ? 'Editar documento' : 'Novo Documento'}</h2>
            <form onSubmit={handleSave}>
              <div className="form-group">
                <label htmlFor="documento-titulo">Título *</label>
                <input id="documento-titulo" type="text" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="documento-categoria">Categoria *</label>
                  <input
                    id="documento-categoria"
                    type="text"
                    required
                    list="doc-categories"
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                  />
                  <datalist id="doc-categories">
                    {CATEGORIES.map((c) => <option key={c} value={c} />)}
                  </datalist>
                </div>
                <div className="form-group">
                  <label htmlFor="documento-comunidade">Comunidade (opcional)</label>
                  <CommunitySearchSelect
                    id="documento-comunidade"
                    value={form.communityId}
                    onChange={(communityId) => setForm({ ...form, communityId })}
                    placeholder="Paróquia inteira"
                    allOption
                    searchPlaceholder="Buscar comunidade…"
                    selectedLabel={editingDoc?.communityId ? 'Comunidade atual' : undefined}
                  />
                </div>
              </div>
              {!editingDoc && (
                <div className="form-group">
                  <label htmlFor="documento-link">Link do arquivo (Drive, OneDrive etc.)</label>
                  <input id="documento-link" type="url" placeholder="https://..." value={form.fileUrl} onChange={(e) => setForm({ ...form, fileUrl: e.target.value })} />
                </div>
              )}
              <div className="form-group">
                <label htmlFor="documento-validade">Válido até (opcional)</label>
                <DateInput id="documento-validade" value={form.validUntil} onChange={(value) => setForm({ ...form, validUntil: value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={createLock.busy}>{editingDoc ? 'Salvar' : 'Cadastrar'}</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showVersionModal && detail && (
        <div className="module-modal-overlay" {...versionDialog.overlayProps}>
          <div className="module-modal" {...versionDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowVersionModal(false)} />
            <h2 {...versionDialog.titleProps}>Nova versão de "{detail.title}"</h2>
            <p style={{ color: '#666', marginTop: '-0.75rem', marginBottom: '1rem', fontSize: '0.9rem' }}>
              Informe o link do novo arquivo ou, pelo menos, o que mudou nesta versão.
            </p>
            <form onSubmit={handleAddVersion}>
              <div className="form-group">
                <label htmlFor="versao-link">Link do arquivo</label>
                <input id="versao-link" type="url" placeholder="https://..." value={versionForm.fileUrl} onChange={(e) => setVersionForm({ ...versionForm, fileUrl: e.target.value })} />
              </div>
              <div className="form-group">
                <label htmlFor="versao-observacoes">Observações</label>
                <textarea id="versao-observacoes" rows={3} value={versionForm.notes} onChange={(e) => setVersionForm({ ...versionForm, notes: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowVersionModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={versionLock.busy}>Registrar</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default DocumentsPage;
