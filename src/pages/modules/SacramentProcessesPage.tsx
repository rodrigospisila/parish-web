import React, { useState, useEffect, useCallback } from 'react';
import TitleIcon from '../../components/TitleIcon';
import { DateInput } from '../../components/DateInput';
import SacramentCertificateDialog from '../../components/SacramentCertificateDialog';
import api, { getErrorMessage } from '../../services/api';
import { formatCivilDate, civilDateInputValue } from '../../utils/dateFormat';
import { notify } from '../../services/notification.service';
import MemberPickerSelect from '../../components/team/MemberPickerSelect';
import {
  useDialog,
  ModalCloseButton,
  useSubmitLock,
  SubmitButton,
  confirmAction,
  ErrorState,
  CommunitySearchSelect,
} from '../../components/ui';
import './ModulePages.css';

interface ChecklistItem {
  label: string;
  done: boolean;
}

interface SacramentProcess {
  id: string;
  type: string;
  status: string;
  scheduledDate?: string | null;
  celebrant?: string | null;
  documentsChecklist?: ChecklistItem[] | null;
  member: { id: string; fullName: string };
  communityId: string;
  /** Assento gerado na celebração + numeração (livro/folha/termo) */
  sacramentId?: string | null;
  book?: string | null;
  page?: string | null;
  term?: string | null;
}

/** Certidão só com livro + folha + termo e assento gravado; senão sai a declaração para conferência */
const hasNumbering = (process: SacramentProcess) =>
  !!(process.sacramentId && process.book?.trim() && process.page?.trim() && process.term?.trim());

const SACRAMENT_LABELS: Record<string, string> = {
  BAPTISM: 'Batismo',
  FIRST_COMMUNION: 'Primeira Eucaristia',
  CONFIRMATION: 'Crisma',
  MARRIAGE: 'Matrimônio',
  HOLY_ORDERS: 'Ordem',
  ANOINTING_OF_THE_SICK: 'Unção dos Enfermos',
};

const COLUMNS: Array<{ status: string; label: string }> = [
  { status: 'REQUESTED', label: 'Solicitado' },
  { status: 'DOCUMENTS', label: 'Documentos' },
  { status: 'COURSE', label: 'Preparação' },
  { status: 'SCHEDULED', label: 'Agendado' },
  { status: 'CELEBRATED', label: 'Celebrado' },
  { status: 'CANCELLED', label: 'Cancelado' },
];

const NEXT_STATUS: Record<string, string | null> = {
  REQUESTED: 'DOCUMENTS',
  DOCUMENTS: 'COURSE',
  COURSE: 'SCHEDULED',
  SCHEDULED: null, // avança via "Celebrar"
  CELEBRATED: null,
  CANCELLED: null,
};

/** Decisão sobre o sacramento já INFORMADO (409 SACRAMENT_INFORMED_DECISION_REQUIRED do celebrate) */
const INFORMED_DECISION_REQUIRED = 'SACRAMENT_INFORMED_DECISION_REQUIRED';
type InformedResolution = 'RECORD_INFORMED' | 'CONDITIONAL';
const INFORMED_RESOLUTION_LABELS: Record<InformedResolution, string> = {
  RECORD_INFORMED: 'Lavrar o assento sobre o registro informado',
  CONDITIONAL: 'Celebrar sob condição (cân. 845 §2 e 869)',
};
const DECISION_REASON_MIN = 10;

const EMPTY_CELEBRATE_FORM = { date: '', minister: '', book: '', page: '', term: '', place: '' };

const SacramentProcessesPage: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [processes, setProcesses] = useState<SacramentProcess[]>([]);
  const [loadError, setLoadError] = useState('');

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createForm, setCreateForm] = useState({ type: 'BAPTISM', memberId: '', communityId: '', scheduledDate: '', celebrant: '' });

  const [checklistProcess, setChecklistProcess] = useState<SacramentProcess | null>(null);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [newItem, setNewItem] = useState('');

  const [celebrateProcess, setCelebrateProcess] = useState<SacramentProcess | null>(null);
  const [celebrateForm, setCelebrateForm] = useState(EMPTY_CELEBRATE_FORM);
  // Como o formulário abriu (data de hoje e celebrante já preenchidos): só a mudança pede confirmação ao fechar
  const [celebrateInitial, setCelebrateInitial] = useState(JSON.stringify(EMPTY_CELEBRATE_FORM));

  // Corrigir data prevista e celebrante; `advanceTo` muda a etapa depois de salvar
  const [editProcess, setEditProcess] = useState<SacramentProcess | null>(null);
  const [editForm, setEditForm] = useState({ scheduledDate: '', celebrant: '' });
  const [editAdvanceTo, setEditAdvanceTo] = useState<string | null>(null);
  /**
   * 409 SACRAMENT_INFORMED_DECISION_REQUIRED: o membro já tem o sacramento
   * irrepetível só INFORMADO. O servidor manda a mensagem e as opções; a
   * celebração é reenviada com a decisão (`informedResolution`) e o motivo.
   */
  const [informedDecision, setInformedDecision] = useState<{ message: string; options: InformedResolution[] } | null>(
    null,
  );
  const [decisionChoice, setDecisionChoice] = useState<InformedResolution | ''>('');
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionError, setDecisionError] = useState('');
  const [celebrating, setCelebrating] = useState(false);

  /** Fecha o modal de celebração e limpa a decisão pendente */
  const closeCelebrate = () => {
    setCelebrateProcess(null);
    setInformedDecision(null);
    setDecisionChoice('');
    setDecisionReason('');
    setDecisionError('');
  };

  // Certidão (2ª via) com finalidade opcional
  const [certificateProcess, setCertificateProcess] = useState<SacramentProcess | null>(null);

  const createLock = useSubmitLock();
  const checklistLock = useSubmitLock();
  const editLock = useSubmitLock();
  const createDialog = useDialog({
    open: showCreateModal,
    onClose: () => setShowCreateModal(false),
    isDirty: !!(createForm.memberId || createForm.communityId || createForm.scheduledDate || createForm.celebrant.trim()),
  });
  const checklistDialog = useDialog({
    open: !!checklistProcess,
    onClose: () => setChecklistProcess(null),
    isDirty:
      !!checklistProcess &&
      JSON.stringify(checklist) !==
        JSON.stringify(Array.isArray(checklistProcess.documentsChecklist) ? checklistProcess.documentsChecklist : []),
  });
  const celebrateDialog = useDialog({
    open: !!celebrateProcess,
    onClose: closeCelebrate,
    isDirty: JSON.stringify(celebrateForm) !== celebrateInitial || !!decisionReason.trim(),
  });
  const editDialog = useDialog({
    open: !!editProcess,
    onClose: () => setEditProcess(null),
    isDirty:
      !!editProcess &&
      (editForm.scheduledDate !== civilDateInputValue(editProcess.scheduledDate) ||
        editForm.celebrant !== (editProcess.celebrant ?? '')),
  });

  const fetchData = useCallback(async () => {
    try {
      const processesRes = await api.get('/sacrament-processes');
      setProcesses(processesRes.data);
      setLoadError('');
    } catch (error) {
      // Sem a lista, o quadro mostra o erro com "Tentar de novo" em vez de colunas vazias
      setLoadError(getErrorMessage(error, 'Não foi possível carregar os processos.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createForm.memberId) {
      notify.warning('Escolha o membro que vai receber o sacramento.');
      return;
    }
    if (!createForm.communityId) {
      notify.warning('Escolha a comunidade do processo.');
      return;
    }
    await createLock.run(async () => {
      try {
        await api.post('/sacrament-processes', {
          type: createForm.type,
          memberId: createForm.memberId,
          communityId: createForm.communityId,
          // Data civil AAAA-MM-DD: o backend ancora no fuso de Brasília
          scheduledDate: createForm.scheduledDate || undefined,
          celebrant: createForm.celebrant || undefined,
        });
        notify.success('Processo aberto.');
        setShowCreateModal(false);
        setCreateForm({ type: 'BAPTISM', memberId: '', communityId: '', scheduledDate: '', celebrant: '' });
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível abrir o processo.'));
      }
    });
  };

  const handleStatus = async (process: SacramentProcess, status: string) => {
    try {
      await api.patch(`/sacrament-processes/${process.id}/status`, { status });
      notify.success('Etapa atualizada.');
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível mudar a etapa.'));
    }
  };

  const openEdit = (process: SacramentProcess, advanceTo: string | null = null) => {
    setEditProcess(process);
    setEditForm({ scheduledDate: civilDateInputValue(process.scheduledDate), celebrant: process.celebrant ?? '' });
    setEditAdvanceTo(advanceTo);
  };

  /** Agendar pede a data: sem ela, "Avançar" abre a edição antes de mudar a etapa */
  const handleAdvance = (process: SacramentProcess) => {
    const next = NEXT_STATUS[process.status];
    if (!next) return;
    if (next === 'SCHEDULED' && !process.scheduledDate) {
      openEdit(process, next);
      return;
    }
    void handleStatus(process, next);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editProcess) return;
    if (editAdvanceTo === 'SCHEDULED' && !editForm.scheduledDate) {
      notify.warning('Informe a data prevista para agendar.');
      return;
    }
    await editLock.run(async () => {
      try {
        await api.patch(`/sacrament-processes/${editProcess.id}`, {
          // Data civil AAAA-MM-DD; vazio limpa o campo
          scheduledDate: editForm.scheduledDate || null,
          celebrant: editForm.celebrant.trim() || null,
        });
        if (editAdvanceTo) {
          await api.patch(`/sacrament-processes/${editProcess.id}/status`, { status: editAdvanceTo });
        }
        notify.success(editAdvanceTo ? 'Processo agendado.' : 'Processo atualizado.');
        setEditProcess(null);
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar o processo.'));
        fetchData();
      }
    });
  };

  const openCelebrate = (process: SacramentProcess) => {
    // Hoje (Brasília) e o celebrante previsto já preenchidos: quem registra só confere
    const initial = {
      ...EMPTY_CELEBRATE_FORM,
      date: civilDateInputValue(new Date()),
      minister: process.celebrant ?? '',
    };
    setCelebrateForm(initial);
    setCelebrateInitial(JSON.stringify(initial));
    setCelebrateProcess(process);
  };

  const handleCancelProcess = async (process: SacramentProcess) => {
    const ok = await confirmAction({
      title: 'Cancelar processo',
      text: `Cancelar a preparação de ${process.member.fullName} (${SACRAMENT_LABELS[process.type] ?? process.type})?`,
      confirmLabel: 'Sim, cancelar',
      cancelLabel: 'Voltar',
      danger: true,
    });
    if (!ok) return;
    await handleStatus(process, 'CANCELLED');
  };

  const openChecklist = (process: SacramentProcess) => {
    setChecklistProcess(process);
    setChecklist(Array.isArray(process.documentsChecklist) ? process.documentsChecklist : []);
    setNewItem('');
  };

  const handleSaveChecklist = async () => {
    if (!checklistProcess) return;
    try {
      await api.patch(`/sacrament-processes/${checklistProcess.id}/checklist`, { documentsChecklist: checklist });
      notify.success('Lista de documentos salva.');
      setChecklistProcess(null);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível salvar a lista de documentos.'));
    }
  };

  const handleCelebrate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!celebrateProcess || celebrating) return;
    setDecisionError('');
    if (!celebrateForm.date || !celebrateForm.minister.trim()) {
      notify.warning('Informe a data da celebração e o ministro.');
      return;
    }
    // Decisão pedida pelo servidor: opção e motivo obrigatórios antes de reenviar
    if (informedDecision) {
      if (!decisionChoice) {
        setDecisionError('Escolha uma das opções.');
        return;
      }
      if (decisionReason.trim().length < DECISION_REASON_MIN) {
        setDecisionError(`Informe o motivo (pelo menos ${DECISION_REASON_MIN} caracteres).`);
        return;
      }
    }
    // Sem livro, folha e termo o assento fica sem numeração: confirma antes de gravar
    const missingNumbering = !celebrateForm.book.trim() || !celebrateForm.page.trim() || !celebrateForm.term.trim();
    if (missingNumbering && !informedDecision) {
      const ok = await confirmAction({
        title: 'Registrar sem livro, folha e termo?',
        text:
          'Sem a numeração completa será emitida apenas a declaração. ' +
          'Depois, complete a numeração no cadastro do membro, em Sacramentos.',
        confirmLabel: 'Registrar assim mesmo',
        cancelLabel: 'Voltar e preencher',
      });
      if (!ok) return;
    }
    setCelebrating(true);
    try {
      await api.patch(`/sacrament-processes/${celebrateProcess.id}/celebrate`, {
        date: celebrateForm.date,
        minister: celebrateForm.minister.trim(),
        book: celebrateForm.book || undefined,
        page: celebrateForm.page || undefined,
        term: celebrateForm.term || undefined,
        place: celebrateForm.place || undefined,
        ...(informedDecision && decisionChoice
          ? { informedResolution: decisionChoice, resolutionReason: decisionReason.trim() }
          : {}),
      });
      notify.success(
        missingNumbering
          ? 'Celebração registrada. Complete livro, folha e termo no cadastro do membro, em Sacramentos.'
          : 'Sacramento celebrado e registrado no livro.',
      );
      closeCelebrate();
      setCelebrateForm(EMPTY_CELEBRATE_FORM);
      setCelebrateInitial(JSON.stringify(EMPTY_CELEBRATE_FORM));
      fetchData();
    } catch (error: any) {
      const data = error?.response?.data;
      if (error?.response?.status === 409 && data?.code === INFORMED_DECISION_REQUIRED) {
        const options: InformedResolution[] = (Array.isArray(data.options) ? data.options : []).filter(
          (option: unknown): option is InformedResolution =>
            typeof option === 'string' && option in INFORMED_RESOLUTION_LABELS,
        );
        setInformedDecision({ message: getErrorMessage(error, 'Decisão necessária para celebrar.'), options });
        // Opção que deixou de valer (ex.: batismo de outra denominação só aceita "sob condição")
        setDecisionChoice((current) =>
          current && options.includes(current) ? current : options.length === 1 ? options[0] : '',
        );
        return;
      }
      if (informedDecision) setDecisionError(getErrorMessage(error, 'Não foi possível registrar a celebração.'));
      else notify.error(getErrorMessage(error, 'Não foi possível registrar a celebração.'));
    } finally {
      setCelebrating(false);
    }
  };

  const checklistProgress = (process: SacramentProcess) => {
    const items = Array.isArray(process.documentsChecklist) ? process.documentsChecklist : [];
    if (!items.length) return null;
    const done = items.filter((i) => i.done).length;
    return `${done} de ${items.length}`;
  };

  if (loading) return <div className="module-page"><div className="loading">Carregando…</div></div>;

  return (
    <div className="module-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="cruz" /> Preparação de sacramentos</h1>
        <div className="header-actions">
          <button className="btn-primary" onClick={() => setShowCreateModal(true)}>+ Novo processo</button>
        </div>
      </div>

      {loadError && (
        <ErrorState
          title="Não foi possível carregar os processos"
          message={loadError}
          onRetry={() => {
            setLoading(true);
            void fetchData();
          }}
        />
      )}

      {!loadError && (
      <div className="kanban">
        {COLUMNS.map((column) => {
          const cards = processes.filter((p) => p.status === column.status);
          return (
            <div key={column.status} className="kanban-column">
              <h4>{column.label} <span>{cards.length}</span></h4>
              {cards.map((process) => (
                <div key={process.id} className="kanban-card">
                  <strong>{process.member.fullName}</strong>
                  <span className="status-badge blue">{SACRAMENT_LABELS[process.type] ?? process.type}</span>
                  {process.scheduledDate && (
                    <p style={{ margin: '0.3rem 0 0 0', color: '#666' }}>
                      Data: {formatCivilDate(process.scheduledDate)}
                    </p>
                  )}
                  {process.celebrant && (
                    <p style={{ margin: '0.3rem 0 0 0', color: '#666' }}>Celebrante: {process.celebrant}</p>
                  )}
                  {checklistProgress(process) && (
                    <p style={{ margin: '0.3rem 0 0 0', color: '#666' }}>
                      Documentos: <span style={{ whiteSpace: 'nowrap' }}>{checklistProgress(process)}</span>
                    </p>
                  )}
                  <div className="kanban-actions">
                    {process.status !== 'CELEBRATED' && process.status !== 'CANCELLED' && (
                      <>
                        <button className="btn-small" onClick={() => openChecklist(process)}>Documentos</button>
                        <button className="btn-small" onClick={() => openEdit(process)}>Editar</button>
                        {NEXT_STATUS[process.status] && (
                          <button className="btn-small" onClick={() => handleAdvance(process)}>
                            Avançar →
                          </button>
                        )}
                        {process.status === 'SCHEDULED' && (
                          <button className="btn-small success" onClick={() => openCelebrate(process)}>Celebrar</button>
                        )}
                        {/* Texto curto: "Cancelar processo" quebrava em duas linhas no cartão estreito */}
                        <button
                          className="btn-small danger-ghost"
                          aria-label={`Cancelar o processo de ${process.member.fullName}`}
                          title="Cancelar processo"
                          onClick={() => void handleCancelProcess(process)}
                        >
                          Cancelar
                        </button>
                      </>
                    )}
                    {process.status === 'CELEBRATED' && (
                      <button
                        className="btn-small"
                        onClick={() => setCertificateProcess(process)}
                        title={hasNumbering(process) ? 'Emitir a certidão' : 'Sem livro/folha/termo: sai a declaração para conferência'}
                      >
                        {hasNumbering(process) ? 'Certidão (2ª via)' : 'Declaração'}
                      </button>
                    )}
                    {process.status === 'CANCELLED' && (
                      <>
                        <button className="btn-small" onClick={() => openEdit(process)}>Editar</button>
                        <button className="btn-small" onClick={() => handleStatus(process, 'REQUESTED')}>Reabrir</button>
                      </>
                    )}
                  </div>
                </div>
              ))}
              {cards.length === 0 && <p className="kanban-empty">Nenhum processo nesta etapa</p>}
            </div>
          );
        })}
      </div>
      )}

      {showCreateModal && (
        <div className="module-modal-overlay" {...createDialog.overlayProps}>
          <div className="module-modal" {...createDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowCreateModal(false)} />
            <h2 {...createDialog.titleProps}>Novo processo de sacramento</h2>
            <form onSubmit={handleCreate}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="processo-sacramento">Sacramento *</label>
                  <select id="processo-sacramento" value={createForm.type} onChange={(e) => setCreateForm({ ...createForm, type: e.target.value })}>
                    {Object.entries(SACRAMENT_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="processo-comunidade">Comunidade *</label>
                  <CommunitySearchSelect
                    id="processo-comunidade"
                    value={createForm.communityId}
                    onChange={(communityId) => setCreateForm({ ...createForm, communityId })}
                    placeholder="Selecione a comunidade"
                    searchPlaceholder="Buscar comunidade…"
                  />
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="processo-membro">Membro *</label>
                <MemberPickerSelect
                  id="processo-membro"
                  serverSearch
                  localOptions={[]}
                  value={createForm.memberId}
                  onChange={(memberId) => setCreateForm({ ...createForm, memberId })}
                  placeholder="Escolha o membro"
                />
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="processo-data">Data prevista</label>
                  <DateInput id="processo-data" value={createForm.scheduledDate} onChange={(value) => setCreateForm({ ...createForm, scheduledDate: value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="processo-celebrante">Celebrante</label>
                  <input id="processo-celebrante" type="text" placeholder="Ex.: Pe. João" value={createForm.celebrant} onChange={(e) => setCreateForm({ ...createForm, celebrant: e.target.value })} />
                </div>
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowCreateModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={createLock.busy}>Abrir processo</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {checklistProcess && (
        <div className="module-modal-overlay" {...checklistDialog.overlayProps}>
          <div className="module-modal" {...checklistDialog.dialogProps}>
            <ModalCloseButton onClick={() => setChecklistProcess(null)} />
            <h2 {...checklistDialog.titleProps}>Lista de documentos — {checklistProcess.member.fullName}</h2>
            <div className="checklist" style={{ marginBottom: '1rem' }}>
              {checklist.map((item, index) => (
                <label key={index}>
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={(e) => {
                      const next = [...checklist];
                      next[index] = { ...item, done: e.target.checked };
                      setChecklist(next);
                    }}
                  />
                  {item.label}
                  <button
                    type="button"
                    className="btn-small danger"
                    style={{ marginLeft: 'auto' }}
                    aria-label={`Remover ${item.label} da lista`}
                    onClick={() => setChecklist(checklist.filter((_, i) => i !== index))}
                  >
                    Remover
                  </button>
                </label>
              ))}
              {checklist.length === 0 && <p style={{ color: 'var(--parish-text-muted)' }}>Nenhum documento na lista (ex.: certidão de nascimento, comprovante de batismo).</p>}
            </div>
            <div className="inline-form" style={{ marginBottom: '1rem' }}>
              <input
                type="text"
                style={{ flex: 1 }}
                placeholder="Novo documento exigido"
                aria-label="Novo documento exigido"
                value={newItem}
                onChange={(e) => setNewItem(e.target.value)}
              />
              <button
                type="button"
                className="btn-small success"
                onClick={() => {
                  if (!newItem.trim()) return;
                  setChecklist([...checklist, { label: newItem.trim(), done: false }]);
                  setNewItem('');
                }}
              >
                Adicionar
              </button>
            </div>
            <div className="modal-actions ui-modal-footer">
              <button type="button" className="btn-cancel" onClick={() => setChecklistProcess(null)}>Cancelar</button>
              <SubmitButton
                type="button"
                className="btn-submit"
                busy={checklistLock.busy}
                onClick={() => void checklistLock.run(handleSaveChecklist)}
              >
                Salvar lista
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {celebrateProcess && (
        <div className="module-modal-overlay" {...celebrateDialog.overlayProps}>
          <div className="module-modal" {...celebrateDialog.dialogProps}>
            <ModalCloseButton onClick={closeCelebrate} />
            <h2 {...celebrateDialog.titleProps}>Celebrar {SACRAMENT_LABELS[celebrateProcess.type] ?? celebrateProcess.type} — {celebrateProcess.member.fullName}</h2>
            <p style={{ color: '#666', marginTop: '-0.75rem', marginBottom: '1rem', fontSize: '0.9rem' }}>
              Gera o registro sacramental oficial com numeração de livro/folha/termo e habilita a certidão em PDF.
            </p>
            <p className="module-warning-note" role="note">
              Este registro é definitivo. Sem livro, folha e termo será emitida apenas a declaração; complete a
              numeração no cadastro do membro, em Sacramentos.
            </p>
            <form onSubmit={handleCelebrate}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="celebracao-data">Data da celebração *</label>
                  <DateInput
                    id="celebracao-data"
                    required
                    max={civilDateInputValue(new Date())}
                    value={celebrateForm.date}
                    onChange={(value) => setCelebrateForm({ ...celebrateForm, date: value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="celebracao-ministro">Ministro *</label>
                  <input id="celebracao-ministro" type="text" required placeholder="Ex.: Pe. João" value={celebrateForm.minister} onChange={(e) => setCelebrateForm({ ...celebrateForm, minister: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="celebracao-livro">Livro</label>
                  <input id="celebracao-livro" type="text" value={celebrateForm.book} onChange={(e) => setCelebrateForm({ ...celebrateForm, book: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="celebracao-folha">Folha</label>
                  <input id="celebracao-folha" type="text" value={celebrateForm.page} onChange={(e) => setCelebrateForm({ ...celebrateForm, page: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="celebracao-termo">Termo</label>
                  <input id="celebracao-termo" type="text" value={celebrateForm.term} onChange={(e) => setCelebrateForm({ ...celebrateForm, term: e.target.value })} />
                </div>
                <div className="form-group">
                  <label htmlFor="celebracao-local">Local</label>
                  <input id="celebracao-local" type="text" value={celebrateForm.place} onChange={(e) => setCelebrateForm({ ...celebrateForm, place: e.target.value })} />
                </div>
              </div>
              {informedDecision && (
                <div
                  role="alert"
                  style={{ border: '1px solid #e0b252', background: '#fff8e6', borderRadius: 8, padding: '0.75rem 1rem', marginBottom: '1rem' }}
                >
                  <p style={{ margin: '0 0 0.75rem', color: '#5c4400', fontSize: '0.9rem' }}>{informedDecision.message}</p>
                  {informedDecision.options.length > 0 ? (
                    <>
                      <div className="form-group" role="radiogroup" aria-labelledby="informed-resolution-label">
                        <label id="informed-resolution-label">Como prosseguir *</label>
                        {informedDecision.options.map((option) => (
                          <label key={option} style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 'normal' }}>
                            <input
                              type="radio"
                              name="informed-resolution"
                              value={option}
                              checked={decisionChoice === option}
                              onChange={() => setDecisionChoice(option)}
                              style={{ width: 'auto' }}
                            />
                            {INFORMED_RESOLUTION_LABELS[option]}
                          </label>
                        ))}
                      </div>
                      <div className="form-group">
                        <label htmlFor="informed-resolution-reason">Motivo *</label>
                        <textarea
                          id="informed-resolution-reason"
                          rows={2}
                          maxLength={500}
                          required
                          minLength={DECISION_REASON_MIN}
                          placeholder="Ex.: assento conferido no Livro 3, fl. 12, nunca lavrado no sistema"
                          value={decisionReason}
                          onChange={(e) => setDecisionReason(e.target.value)}
                        />
                        <small style={{ color: '#888' }}>
                          Obrigatório (mín. {DECISION_REASON_MIN} caracteres). Fica no histórico de auditoria.
                        </small>
                      </div>
                    </>
                  ) : (
                    <p style={{ margin: 0, fontSize: '0.85rem', color: '#5c4400' }}>
                      Nenhuma opção disponível: cancele o processo.
                    </p>
                  )}
                  {decisionError && <div className="error-message">{decisionError}</div>}
                </div>
              )}
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeCelebrate}>Cancelar</button>
                <button
                  type="submit"
                  className="btn-submit"
                  disabled={celebrating || (!!informedDecision && informedDecision.options.length === 0)}
                >
                  {celebrating ? 'Registrando…' : informedDecision ? 'Confirmar e registrar' : 'Registrar celebração'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editProcess && (
        <div className="module-modal-overlay" {...editDialog.overlayProps}>
          <div className="module-modal" {...editDialog.dialogProps}>
            <ModalCloseButton onClick={() => setEditProcess(null)} />
            <h2 {...editDialog.titleProps}>
              {editAdvanceTo === 'SCHEDULED' ? 'Agendar' : 'Editar'} {SACRAMENT_LABELS[editProcess.type] ?? editProcess.type} — {editProcess.member.fullName}
            </h2>
            {editAdvanceTo === 'SCHEDULED' && (
              <p style={{ color: '#666', marginTop: '-0.75rem', marginBottom: '1rem', fontSize: '0.9rem' }}>
                Para passar para Agendado, informe a data prevista.
              </p>
            )}
            <form onSubmit={handleSaveEdit}>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="processo-editar-data">Data prevista{editAdvanceTo === 'SCHEDULED' ? ' *' : ''}</label>
                  <DateInput
                    id="processo-editar-data"
                    required={editAdvanceTo === 'SCHEDULED'}
                    value={editForm.scheduledDate}
                    onChange={(value) => setEditForm({ ...editForm, scheduledDate: value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="processo-editar-celebrante">Celebrante</label>
                  <input
                    id="processo-editar-celebrante"
                    type="text"
                    placeholder="Ex.: Pe. João"
                    value={editForm.celebrant}
                    onChange={(e) => setEditForm({ ...editForm, celebrant: e.target.value })}
                  />
                </div>
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setEditProcess(null)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={editLock.busy}>
                  {editAdvanceTo === 'SCHEDULED' ? 'Salvar e agendar' : 'Salvar'}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {certificateProcess && (
        <SacramentCertificateDialog
          path={`/sacrament-processes/${certificateProcess.id}/certificate.pdf`}
          personName={certificateProcess.member.fullName}
          sacramentLabel={SACRAMENT_LABELS[certificateProcess.type] ?? certificateProcess.type}
          hasNumbering={hasNumbering(certificateProcess)}
          onClose={() => setCertificateProcess(null)}
        />
      )}
    </div>
  );
};

export default SacramentProcessesPage;
