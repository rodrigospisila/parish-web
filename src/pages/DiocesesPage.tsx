import React, { useState, useEffect } from 'react';
import TitleIcon from '../components/TitleIcon';
import axios from 'axios';
import { notify, confirm } from '../services/notification.service';
import PatronSaintsManager, { usePatronSaints, PatronSaintsBadge } from '../components/PatronSaintsManager';
import { avatarColor, initials } from '../components/SaintAvatar';
import { useDialog, ModalCloseButton, useSubmitLock, SubmitButton, LoadingState, ErrorState } from '../components/ui';
import { getErrorMessage } from '../services/api';
import { UFS } from './platform/platformShared';
import { maskCep } from './MyPlanPage.billing';
import './DiocesesPage.css';
import { useAuth } from '../contexts/AuthContext';

const API_URL = import.meta.env.VITE_API_URL;

interface Diocese {
  id: string;
  name: string;
  city: string;
  state: string;
  address: string;
  zipCode: string;
  phone?: string;
  email?: string;
  createdAt: string;
  _count?: { parishes: number };
}

const EMPTY_FORM = {
  name: '',
  city: '',
  state: '',
  address: '',
  zipCode: '',
  phone: '',
  email: '',
};

const dioceseToForm = (diocese: Diocese) => ({
  name: diocese.name,
  city: diocese.city,
  state: diocese.state,
  address: diocese.address,
  zipCode: maskCep(diocese.zipCode),
  phone: diocese.phone || '',
  email: diocese.email || '',
});

/** Busca sem acento e sem caixa ("sao jose" acha "São José"). */
const normalizeText = (text: string | null | undefined) =>
  (text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** A carga do território gravou a cidade como endereço quando não havia: não repete no cartão. */
const enderecoProprio = (address: string | null | undefined, city: string | null | undefined) =>
  address && normalizeText(address.trim()) !== normalizeText((city ?? '').trim()) ? address : '';

const DiocesesPage: React.FC = () => {
  const { user: currentUser } = useAuth();
  // Criar e excluir diocese: só o administrador do sistema (o diocesano edita a própria)
  const isSystemAdmin = currentUser?.role === 'SYSTEM_ADMIN';
  const [dioceses, setDioceses] = useState<Diocese[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [editingDiocese, setEditingDiocese] = useState<Diocese | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  // Santos padroeiros (vínculo por diocese): só os das dioceses carregadas
  const { patronsByEntity, refresh: refreshPatrons } = usePatronSaints('diocese', dioceses.map((diocese) => diocese.id));
  const [patronTarget, setPatronTarget] = useState<Diocese | null>(null);

  const [formData, setFormData] = useState(EMPTY_FORM);
  const salvar = useSubmitLock();

  useEffect(() => {
    fetchDioceses();
  }, []);

  const fetchDioceses = async () => {
    setLoadError(null);
    try {
      const token = localStorage.getItem('token');
      const response = await axios.get(`${API_URL}/dioceses`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setDioceses(response.data);
    } catch (error) {
      // Falha ao carregar não pode virar "Nenhuma diocese encontrada"
      setLoadError(getErrorMessage(error, 'Não foi possível carregar as dioceses.'));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    await salvar.run(async () => {
      try {
        const token = localStorage.getItem('token');

        if (editingDiocese) {
          await axios.patch(
            `${API_URL}/dioceses/${editingDiocese.id}`,
            formData,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          notify.success('Diocese salva.');
        } else {
          await axios.post(`${API_URL}/dioceses`, formData, {
            headers: { Authorization: `Bearer ${token}` },
          });
          notify.success('Diocese cadastrada.');
        }

        setShowModal(false);
        resetForm();
        fetchDioceses();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar a diocese.'));
      }
    });
  };

  const handleEdit = (diocese: Diocese) => {
    setEditingDiocese(diocese);
    setFormData(dioceseToForm(diocese));
    setShowModal(true);
  };

  const handleDelete = async (diocese: Diocese) => {
    // A exclusão é física; com paróquias o servidor recusa (409), então já avisa aqui
    const parishCount = diocese._count?.parishes ?? 0;
    if (parishCount > 0) {
      notify.warning(
        `“${diocese.name}” tem ${parishCount === 1 ? '1 paróquia' : `${parishCount} paróquias`}. ` +
          'Mova ou exclua as paróquias antes de excluir a diocese.',
      );
      return;
    }
    // Digitar o nome evita apagar a diocese errada entre os 281 cartões
    const confirmed = await confirm.delete(`a diocese “${diocese.name}”`, {
      detail: 'A diocese não tem paróquias.',
      typeToConfirm: diocese.name,
    });
    if (!confirmed) return;

    try {
      const token = localStorage.getItem('token');
      await axios.delete(`${API_URL}/dioceses/${diocese.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      notify.success('Diocese excluída.');
      fetchDioceses();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir a diocese.'));
    }
  };

  const resetForm = () => {
    setFormData(EMPTY_FORM);
    setEditingDiocese(null);
  };

  const closeModal = () => {
    setShowModal(false);
    resetForm();
  };
  const formDirty =
    JSON.stringify(formData) !== JSON.stringify(editingDiocese ? dioceseToForm(editingDiocese) : EMPTY_FORM);
  const dialog = useDialog({ open: showModal, onClose: closeModal, isDirty: formDirty });

  const term = normalizeText(searchTerm.trim());
  const filteredDioceses = dioceses.filter((diocese) =>
    !term ||
    normalizeText(diocese.name).includes(term) ||
    normalizeText(diocese.city).includes(term) ||
    normalizeText(diocese.state).includes(term)
  );

  if (loading) return <LoadingState label="Carregando dioceses…" />;

  return (
    <div className="dioceses-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="diocese" />Dioceses</h1>
        {isSystemAdmin && (
          <button className="btn-primary" onClick={() => setShowModal(true)}>
            + Nova diocese
          </button>
        )}
      </div>

      <div className="filters">
        <input
          type="text"
          placeholder="Buscar por nome, cidade ou estado…"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="search-input"
          aria-label="Buscar diocese por nome, cidade ou estado"
        />
      </div>

      {loadError && dioceses.length === 0 ? (
        <ErrorState message={loadError} onRetry={fetchDioceses} />
      ) : (
      <div className="dioceses-grid">
        {filteredDioceses.length === 0 ? (
          <p className="no-results">{term ? 'Nenhuma diocese para essa busca.' : 'Nenhuma diocese cadastrada.'}</p>
        ) : (
          filteredDioceses.map((diocese) => (
            <div key={diocese.id} className="entity-card">
              <div className="entity-card-header">
                <div className="entity-monogram" style={{ background: avatarColor(diocese.name) }}>
                  {initials(diocese.name)}
                </div>
                <div className="entity-heading">
                  <h3 className="entity-title">{diocese.name}</h3>
                  <div className="entity-chips">
                    <span className="entity-chip">{diocese.city} - {diocese.state}</span>
                  </div>
                </div>
              </div>
              <div className="entity-card-body">
                {enderecoProprio(diocese.address, diocese.city) && (
                  <div className="entity-field">
                    <span className="entity-field-label">Endereço</span>
                    <span className="entity-field-value">{diocese.address}</span>
                  </div>
                )}
                {diocese.zipCode && (
                  <div className="entity-field">
                    <span className="entity-field-label">CEP</span>
                    <span className="entity-field-value">{diocese.zipCode}</span>
                  </div>
                )}
                {diocese.phone && (
                  <div className="entity-field">
                    <span className="entity-field-label">Telefone</span>
                    <span className="entity-field-value">{diocese.phone}</span>
                  </div>
                )}
                {diocese.email && (
                  <div className="entity-field">
                    <span className="entity-field-label">E-mail</span>
                    <span className="entity-field-value">{diocese.email}</span>
                  </div>
                )}
                <PatronSaintsBadge patrons={patronsByEntity[diocese.id]} />
              </div>
              <div className="entity-card-footer">
                <button className="entity-btn primary" onClick={() => handleEdit(diocese)}>
                  Editar
                </button>
                <button className="entity-btn accent" onClick={() => setPatronTarget(diocese)}>
                  Padroeiro
                </button>
                {isSystemAdmin && (
                  <button className="entity-btn danger" onClick={() => handleDelete(diocese)}>
                    Excluir
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
      )}

      {showModal && (
        <div className="modal-overlay" {...dialog.overlayProps}>
          <div className="modal-content" {...dialog.dialogProps}>
            <ModalCloseButton onClick={closeModal} />
            <h2 {...dialog.titleProps}>{editingDiocese ? 'Editar diocese' : 'Nova diocese'}</h2>
            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label htmlFor="diocese-nome">Nome *</label>
                <input
                  id="diocese-nome"
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="diocese-cidade">Cidade *</label>
                  <input
                    id="diocese-cidade"
                    type="text"
                    required
                    value={formData.city}
                    onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="diocese-estado">Estado *</label>
                  <select
                    id="diocese-estado"
                    required
                    value={UFS.includes(formData.state) ? formData.state : ''}
                    onChange={(e) => setFormData({ ...formData, state: e.target.value })}
                  >
                    <option value="">Selecione a UF</option>
                    {UFS.map((uf) => (
                      <option key={uf} value={uf}>
                        {uf}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="diocese-endereco">Endereço *</label>
                <input
                  id="diocese-endereco"
                  type="text"
                  required
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                />
              </div>

              <div className="form-group">
                {/* Na edição o CEP é opcional: a carga do território trouxe dioceses sem CEP */}
                <label htmlFor="diocese-cep">{editingDiocese ? 'CEP' : 'CEP *'}</label>
                <input
                  id="diocese-cep"
                  type="text"
                  inputMode="numeric"
                  autoComplete="postal-code"
                  required={!editingDiocese}
                  pattern="\d{5}-\d{3}"
                  title="Use o formato 00000-000"
                  placeholder="00000-000"
                  value={formData.zipCode}
                  onChange={(e) => setFormData({ ...formData, zipCode: maskCep(e.target.value) })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="diocese-telefone">Telefone</label>
                <input
                  id="diocese-telefone"
                  type="text"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="diocese-email">E-mail</label>
                <input
                  id="diocese-email"
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                />
              </div>

              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeModal}>
                  Cancelar
                </button>
                <SubmitButton className="btn-submit" busy={salvar.busy}>
                  {editingDiocese ? 'Salvar' : 'Cadastrar'}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {patronTarget && (
        <PatronSaintsManager
          level="diocese"
          entityId={patronTarget.id}
          entityName={patronTarget.name}
          onClose={(changed) => {
            setPatronTarget(null);
            if (changed) refreshPatrons();
          }}
        />
      )}
    </div>
  );
};

export default DiocesesPage;
