import React, { useState, useEffect } from 'react';
import TitleIcon from '../../components/TitleIcon';
import axios from 'axios';
import { notify } from '../../services/notification.service';
import { getErrorMessage } from '../../services/api';
import { initials } from '../../components/SaintAvatar';
import { useDialog, ModalCloseButton, useSubmitLock, SubmitButton, confirmAction, ErrorState } from '../../components/ui';
import './PastoralsPage.css';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';

interface GlobalPastoral {
  id: string;
  name: string;
  description?: string;
  mission?: string;
  iconUrl?: string;
  colorHex?: string;
  status: string;
  /** Esta pastoral é a Catequese / Iniciação à Vida Cristã (substitui a detecção pelo nome) */
  isCatechesis?: boolean;
  createdAt: string;
}

const GlobalPastoralsPage: React.FC = () => {
  const [pastorals, setPastorals] = useState<GlobalPastoral[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingPastoral, setEditingPastoral] = useState<GlobalPastoral | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  const [formData, setFormData] = useState({
    name: '',
    description: '',
    mission: '',
    iconUrl: '',
    colorHex: '#075AA9',
    status: 'ACTIVE',
    isCatechesis: false,
  });
  // Formulário como foi aberto: com alteração, clicar fora não fecha e o Esc pergunta
  const [formSnapshot, setFormSnapshot] = useState('');
  const salvar = useSubmitLock();

  const closeModal = () => {
    setShowModal(false);
    resetForm();
  };
  const dialog = useDialog({
    open: showModal,
    onClose: closeModal,
    isDirty: showModal && JSON.stringify(formData) !== formSnapshot,
  });

  useEffect(() => {
    fetchPastorals();
  }, []);

  const fetchPastorals = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await axios.get(`${API_URL}/pastorals/global`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setPastorals(response.data);
      setLoadError('');
    } catch (error) {
      // Sem a lista, a tela mostra o erro com "Tentar de novo" em vez de "nenhuma pastoral"
      setLoadError(getErrorMessage(error, 'Não foi possível carregar as pastorais globais.'));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await salvar.run(async () => {
      // "É a Catequese" muda na hora quem vê a catequese no Início, em todas as comunidades
      const wasCatechesis = editingPastoral?.isCatechesis === true;
      if (formData.isCatechesis !== wasCatechesis) {
        const ok = await confirmAction({
          title: formData.isCatechesis
            ? `Marcar "${formData.name.trim()}" como a Catequese?`
            : `Desmarcar "${formData.name.trim()}" como a Catequese?`,
          text: formData.isCatechesis
            ? 'Em todas as comunidades, quem coordena esta pastoral passa a ver as turmas, pendências e alertas da catequese no Início.'
            : 'Em todas as comunidades, quem coordena esta pastoral deixa de ver as turmas, pendências e alertas da catequese no Início.',
          confirmLabel: formData.isCatechesis ? 'Marcar' : 'Desmarcar',
        });
        if (!ok) return;
      }
      try {
        const token = localStorage.getItem('token');
        const url = editingPastoral
          ? `${API_URL}/pastorals/global/${editingPastoral.id}`
          : `${API_URL}/pastorals/global`;
      
        const method = editingPastoral ? 'patch' : 'post';

        await axios[method](url, formData, {
          headers: { Authorization: `Bearer ${token}` },
        });

        notify.success(editingPastoral ? 'Pastoral atualizada com sucesso!' : 'Pastoral criada com sucesso!');
        setShowModal(false);
        resetForm();
        fetchPastorals();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar a pastoral.'));
      }
    });
  };

  const handleEdit = (pastoral: GlobalPastoral) => {
    setEditingPastoral(pastoral);
    const loaded = {
      name: pastoral.name,
      description: pastoral.description || '',
      mission: pastoral.mission || '',
      iconUrl: pastoral.iconUrl || '',
      colorHex: pastoral.colorHex || '#075AA9',
      status: pastoral.status,
      isCatechesis: pastoral.isCatechesis === true,
    };
    setFormData(loaded);
    setFormSnapshot(JSON.stringify(loaded));
    setShowModal(true);
  };

  const handleDelete = async (pastoral: GlobalPastoral) => {
    // Excluir apagaria a pastoral de todas as comunidades: o servidor recusa se
    // estiver em uso e a mensagem orienta a marcar como Inativa
    const confirmed = await confirmAction({
      title: `Excluir a pastoral global "${pastoral.name}"?`,
      text: 'Só é possível excluir uma pastoral que nenhuma comunidade usa. Se ela estiver em uso, edite e marque como Inativa. Esta ação não pode ser desfeita.',
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;

    try {
      const token = localStorage.getItem('token');
      await axios.delete(`${API_URL}/pastorals/global/${pastoral.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      notify.success('Pastoral excluída com sucesso!');
      fetchPastorals();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir a pastoral.'));
    }
  };

  const resetForm = () => {
    const empty = {
      name: '',
      description: '',
      mission: '',
      iconUrl: '',
      colorHex: '#075AA9',
      status: 'ACTIVE',
      isCatechesis: false,
    };
    setFormData(empty);
    setFormSnapshot(JSON.stringify(empty));
    setEditingPastoral(null);
  };

  const filteredPastorals = pastorals.filter((p) =>
    p.name.toLowerCase().includes(searchTerm.toLowerCase())
  );

  if (loading) return <div className="loading">Carregando...</div>;

  return (
    <div className="pastorals-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="igreja" /> Pastorais globais</h1>
        <p>Cadastro global de pastorais (somente administradores da plataforma)</p>
      </div>

      <div className="actions-bar">
        <input
          type="text"
          placeholder="Buscar pastoral..."
          aria-label="Buscar pastoral"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="search-input"
        />
        <button
          onClick={() => {
            resetForm();
            setShowModal(true);
          }}
          className="btn-primary"
        >
          + Nova Pastoral Global
        </button>
      </div>

      <div className="pastorals-grid">
        {filteredPastorals.map((pastoral) => (
          <div
            key={pastoral.id}
            className="entity-card"
            style={{ borderLeft: `4px solid ${pastoral.colorHex || '#075AA9'}` }}
          >
            <div className="entity-card-header">
              <div className="entity-monogram" style={{ background: pastoral.colorHex || '#075AA9' }}>
                {initials(pastoral.name)}
              </div>
              <div className="entity-heading">
                <h3 className="entity-title">{pastoral.name}</h3>
                <div className="entity-chips">
                  <span className={`status-badge ${pastoral.status === 'ACTIVE' ? 'green' : 'gray'}`}>
                    {pastoral.status === 'ACTIVE' ? 'Ativo' : 'Inativo'}
                  </span>
                  {pastoral.isCatechesis && (
                    <span className="status-badge blue" title="Pastoral da Catequese / Iniciação à Vida Cristã">
                      Catequese
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="entity-card-body">
              {pastoral.description && (
                <p style={{ margin: '0 0 0.5rem 0', color: '#5a6a7a', fontSize: '0.9rem' }}>{pastoral.description}</p>
              )}
              {pastoral.mission && (
                <div className="entity-field">
                  <span className="entity-field-label">Missão</span>
                  <span className="entity-field-value">{pastoral.mission}</span>
                </div>
              )}
            </div>

            <div className="entity-card-footer">
              <button onClick={() => handleEdit(pastoral)} className="entity-btn primary">
                Editar
              </button>
              <button onClick={() => handleDelete(pastoral)} className="entity-btn danger">
                Excluir
              </button>
            </div>
          </div>
        ))}
      </div>

      {loadError && (
        <ErrorState
          title="Não foi possível carregar as pastorais globais"
          message={loadError}
          onRetry={() => {
            setLoading(true);
            void fetchPastorals();
          }}
        />
      )}

      {!loadError && filteredPastorals.length === 0 && (
        <div className="empty-state">
          <p>Nenhuma pastoral global encontrada.</p>
        </div>
      )}

      {showModal && (
        <div className="modal-overlay" {...dialog.overlayProps}>
          <div className="modal-content" {...dialog.dialogProps}>
            <ModalCloseButton onClick={closeModal} />
            <h2 {...dialog.titleProps}>{editingPastoral ? 'Editar Pastoral Global' : 'Nova Pastoral Global'}</h2>

            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label htmlFor="pastoral-global-nome">Nome *</label>
                <input
                  id="pastoral-global-nome"
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="pastoral-global-descricao">Descrição</label>
                <textarea
                  id="pastoral-global-descricao"
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  rows={3}
                />
              </div>

              <div className="form-group">
                <label htmlFor="pastoral-global-missao">Missão</label>
                <textarea
                  id="pastoral-global-missao"
                  value={formData.mission}
                  onChange={(e) => setFormData({ ...formData, mission: e.target.value })}
                  rows={3}
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="pastoral-global-cor">Cor</label>
                  <input
                    id="pastoral-global-cor"
                    type="color"
                    value={formData.colorHex}
                    onChange={(e) => setFormData({ ...formData, colorHex: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="pastoral-global-status">Status</label>
                  <select
                    id="pastoral-global-status"
                    value={formData.status}
                    onChange={(e) => setFormData({ ...formData, status: e.target.value })}
                  >
                    <option value="ACTIVE">Ativo</option>
                    <option value="INACTIVE">Inativo</option>
                  </select>
                </div>
              </div>

              <div className="form-group">
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', fontWeight: 'normal' }}>
                  <input
                    type="checkbox"
                    checked={formData.isCatechesis}
                    onChange={(e) => setFormData({ ...formData, isCatechesis: e.target.checked })}
                    style={{ marginTop: 3, width: 16, height: 16, flexShrink: 0 }}
                  />
                  <span>
                    <strong>Esta pastoral é a Catequese / Iniciação à Vida Cristã</strong>
                    <br />
                    <small style={{ color: '#66788c' }}>
                      Quem coordena esta pastoral na comunidade enxerga as turmas, pendências e alertas da catequese
                      no Início. Não depende mais do nome da pastoral.
                    </small>
                  </span>
                </label>
              </div>

              <div className="form-actions ui-modal-footer">
                <button type="button" onClick={closeModal} className="btn-secondary">
                  Cancelar
                </button>
                <SubmitButton className="btn-primary" busy={salvar.busy}>
                  {editingPastoral ? 'Atualizar' : 'Criar'}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default GlobalPastoralsPage;
