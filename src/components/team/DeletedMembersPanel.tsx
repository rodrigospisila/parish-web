import React, { useCallback, useEffect, useState } from 'react';
import api, { getErrorMessage } from '../../services/api';
import { notify } from '../../services/notification.service';
import { formatBirthDate, formatDate } from '../../utils/dateFormat';
import { formatPhoneDisplay } from '../../utils/phone';
import {
  confirmAction,
  EmptyState,
  ErrorState,
  LoadingState,
  ModalCloseButton,
  useDialog,
} from '../ui';

interface DeletedMember {
  id: string;
  fullName: string;
  birthDate?: string | null;
  phone?: string | null;
  email?: string | null;
  deletedAt: string;
  community?: { id: string; name: string } | null;
}

interface Props {
  onClose: () => void;
  /** Um cadastro voltou para a lista de membros */
  onRestored: () => void;
}

const ANONYMIZE_WORD = 'ANONIMIZAR';

/**
 * Membros › Excluídos: cadastros excluídos (exclusão reversível) com
 * "Restaurar" e, para pedido de eliminação (LGPD), "Anonimizar".
 */
const DeletedMembersPanel: React.FC<Props> = ({ onClose, onRestored }) => {
  const [items, setItems] = useState<DeletedMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [anonymizingId, setAnonymizingId] = useState<string | null>(null);
  const [anonymizeWord, setAnonymizeWord] = useState('');

  const dialog = useDialog({ open: true, onClose });

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const { data } = await api.get<DeletedMember[]>('/members/deleted');
      setItems(Array.isArray(data) ? data : []);
    } catch (error) {
      setLoadError(getErrorMessage(error, 'Não foi possível carregar os cadastros excluídos'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const removeFromList = (id: string) => setItems((current) => current.filter((item) => item.id !== id));

  const handleRestore = async (member: DeletedMember) => {
    if (busyId) return;
    const ok = await confirmAction({
      title: `Restaurar ${member.fullName}?`,
      text:
        'O cadastro volta para a lista de membros. As pastorais, comunidades secundárias e escalas ' +
        'que ele tinha não voltam sozinhas, e o CPF pode precisar ser digitado de novo.',
      confirmLabel: 'Restaurar',
    });
    if (!ok) return;
    setBusyId(member.id);
    try {
      await api.post(`/members/${member.id}/restore`);
      notify.success(`${member.fullName} voltou para a lista de membros.`);
      removeFromList(member.id);
      onRestored();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível restaurar o cadastro'));
    } finally {
      setBusyId(null);
    }
  };

  const startAnonymize = (id: string) => {
    setAnonymizingId(anonymizingId === id ? null : id);
    setAnonymizeWord('');
  };

  const handleAnonymize = async (member: DeletedMember) => {
    if (busyId || anonymizeWord.trim().toUpperCase() !== ANONYMIZE_WORD) return;
    const ok = await confirmAction({
      title: `Anonimizar ${member.fullName}?`,
      text:
        'Nome, CPF, RG, endereço, contatos e observações deste cadastro serão apagados de vez. ' +
        'Os assentos de sacramento e os lançamentos financeiros continuam guardados. Não há como desfazer.',
      confirmLabel: 'Anonimizar',
      danger: true,
    });
    if (!ok) return;
    setBusyId(member.id);
    try {
      await api.post(`/members/${member.id}/anonymize`);
      notify.success('Cadastro anonimizado: os dados pessoais foram apagados.');
      setAnonymizingId(null);
      setAnonymizeWord('');
      removeFromList(member.id);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível anonimizar o cadastro'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="module-modal-overlay" {...dialog.overlayProps}>
      <div className="module-modal team-modal team-deleted" {...dialog.dialogProps}>
        <ModalCloseButton onClick={onClose} />
        <h2 className="team-modal__title" {...dialog.titleProps}>
          Membros excluídos
        </h2>
        <p className="team-modal__lead">
          Excluir tira o cadastro das listas, mas guarda os dados. Aqui você pode restaurar quem foi excluído por
          engano ou, se a pessoa pediu para apagar os dados (LGPD), anonimizar o cadastro.
        </p>

        {loading ? (
          <LoadingState label="Carregando cadastros excluídos…" compact />
        ) : loadError ? (
          <ErrorState message={loadError} onRetry={() => void load()} compact />
        ) : items.length === 0 ? (
          <EmptyState title="Nenhum cadastro excluído" description="Quando alguém for excluído, aparece aqui." compact />
        ) : (
          <ul className="team-deleted__list">
            {items.map((member) => {
              const anonymizing = anonymizingId === member.id;
              const wordId = `excluido-${member.id}-anonimizar`;
              return (
                <li key={member.id} className="team-deleted__item">
                  <div className="team-deleted__info">
                    <strong>{member.fullName}</strong>
                    <span className="team-deleted__meta">
                      {[
                        member.community?.name,
                        member.birthDate ? `Nasc. ${formatBirthDate(member.birthDate)}` : '',
                        member.phone ? formatPhoneDisplay(member.phone) : '',
                        `Excluído em ${formatDate(member.deletedAt)}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                  <div className="team-deleted__actions">
                    <button
                      type="button"
                      className="team-btn is-primary is-small"
                      onClick={() => void handleRestore(member)}
                      disabled={busyId !== null}
                    >
                      {busyId === member.id && !anonymizing ? 'Restaurando…' : 'Restaurar'}
                    </button>
                    <button
                      type="button"
                      className="team-btn is-danger is-small"
                      aria-expanded={anonymizing}
                      onClick={() => startAnonymize(member.id)}
                      disabled={busyId !== null}
                    >
                      Anonimizar
                    </button>
                  </div>
                  {anonymizing && (
                    <div className="team-deleted__anonymize">
                      <label htmlFor={wordId}>
                        Apaga de vez os dados pessoais. Para confirmar, digite {ANONYMIZE_WORD}:
                      </label>
                      <div className="team-deleted__anonymize-row">
                        <input
                          id={wordId}
                          type="text"
                          autoComplete="off"
                          value={anonymizeWord}
                          onChange={(e) => setAnonymizeWord(e.target.value)}
                        />
                        <button
                          type="button"
                          className="team-btn is-danger is-small"
                          onClick={() => void handleAnonymize(member)}
                          disabled={busyId !== null || anonymizeWord.trim().toUpperCase() !== ANONYMIZE_WORD}
                        >
                          {busyId === member.id ? 'Anonimizando…' : 'Confirmar'}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <div className="team-actions">
          <button type="button" className="team-btn" onClick={onClose}>
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
};

export default DeletedMembersPanel;
