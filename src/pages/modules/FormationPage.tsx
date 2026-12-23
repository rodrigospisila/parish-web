import React, { useState, useEffect, useCallback, useRef } from 'react';
import TitleIcon from '../../components/TitleIcon';
import api, { getErrorMessage } from '../../services/api';
import { notify } from '../../services/notification.service';
import MemberPickerSelect from '../../components/team/MemberPickerSelect';
import { DateInput } from '../../components/DateInput';
import { useAuth } from '../../contexts/AuthContext';
import { ROLE_LEVELS } from '../../utils/userManagement';
import { civilDateInputValue } from '../../utils/dateFormat';
import {
  useDialog,
  ModalCloseButton,
  useSubmitLock,
  SubmitButton,
  confirmAction,
  ErrorState,
  EmptyState,
  saveBlob,
} from '../../components/ui';
import './ModulePages.css';

interface Track {
  id: string;
  name: string;
  description?: string | null;
  _count?: { courses: number };
}

interface Course {
  id: string;
  name: string;
  description?: string | null;
  validityMonths?: number | null;
  requiredForRole?: string | null;
  trackId?: string | null;
  track?: { name: string } | null;
  _count: { enrollments: number };
}

interface Enrollment {
  id: string;
  status: string;
  completedAt?: string | null;
  expiresAt?: string | null;
  certificateIssuedAt?: string | null;
  member: { id: string; fullName: string };
}

interface PendingRow {
  enrollmentId: string;
  member: { id: string; fullName: string };
  course: string;
  situation: 'pendente' | 'vencida';
  expiresAt?: string | null;
}

const EMPTY_TRACK_FORM = { name: '', description: '' };
const EMPTY_COURSE_FORM = { name: '', description: '', trackId: '', validityMonths: '', requiredForRole: '' };

const FormationPage: React.FC = () => {
  const { user } = useAuth();
  const roleLevel = ROLE_LEVELS[user?.role ?? ''] ?? 99;
  // Trilha e curso pertencem a uma paróquia: diocese e plataforma sem paróquia não cadastram
  const hasParish = !!user?.parishId;
  const canManageTracks = hasParish && roleLevel <= ROLE_LEVELS.PARISH_ADMIN;
  const canManageCourses = hasParish && roleLevel <= ROLE_LEVELS.COMMUNITY_COORDINATOR;
  const needsParishLogin = !hasParish && roleLevel <= ROLE_LEVELS.COMMUNITY_COORDINATOR;

  const [tab, setTab] = useState<'courses' | 'tracks' | 'pending'>('courses');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tracks, setTracks] = useState<Track[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [pending, setPending] = useState<PendingRow[]>([]);

  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);
  const [enrollments, setEnrollments] = useState<Enrollment[]>([]);

  const [showTrackModal, setShowTrackModal] = useState(false);
  const [trackForm, setTrackForm] = useState(EMPTY_TRACK_FORM);
  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [trackInitial, setTrackInitial] = useState(JSON.stringify(EMPTY_TRACK_FORM));

  const [showCourseModal, setShowCourseModal] = useState(false);
  const [courseForm, setCourseForm] = useState(EMPTY_COURSE_FORM);
  const [editingCourse, setEditingCourse] = useState<Course | null>(null);
  const [courseInitial, setCourseInitial] = useState(JSON.stringify(EMPTY_COURSE_FORM));

  // Concluir com a data em que a formação terminou (padrão: hoje)
  const [completeTarget, setCompleteTarget] = useState<{ enrollmentId: string; memberName: string } | null>(null);
  const [completeDate, setCompleteDate] = useState('');

  const [showEnrollModal, setShowEnrollModal] = useState(false);
  const [enrollMemberId, setEnrollMemberId] = useState('');

  const trackLock = useSubmitLock();
  const courseLock = useSubmitLock();
  const enrollLock = useSubmitLock();
  const completeLock = useSubmitLock();
  const trackDialog = useDialog({
    open: showTrackModal,
    onClose: () => setShowTrackModal(false),
    isDirty: JSON.stringify(trackForm) !== trackInitial,
  });
  const courseDialog = useDialog({
    open: showCourseModal,
    onClose: () => setShowCourseModal(false),
    isDirty: JSON.stringify(courseForm) !== courseInitial,
  });
  const completeDialog = useDialog({
    open: !!completeTarget,
    onClose: () => setCompleteTarget(null),
  });
  const enrollDialog = useDialog({
    open: showEnrollModal,
    onClose: () => setShowEnrollModal(false),
    isDirty: !!enrollMemberId,
  });

  const fetchData = useCallback(async () => {
    try {
      const [tracksRes, coursesRes, pendingRes] = await Promise.all([
        api.get('/formation/tracks'),
        api.get('/formation/courses'),
        api.get('/formation/pending'),
      ]);
      setTracks(tracksRes.data);
      setCourses(coursesRes.data);
      setPending(pendingRes.data);
      setLoadError('');
    } catch (error) {
      // Sem os dados, a tela mostra o erro com "Tentar de novo" em vez de "nenhum curso"
      setLoadError(getErrorMessage(error, 'Não foi possível carregar a formação.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // O painel do curso abre depois da grade: rola até ele e leva o foco ao título
  const coursePanelRef = useRef<HTMLDivElement>(null);
  const coursePanelTitleRef = useRef<HTMLHeadingElement>(null);
  const selectedCourseId = selectedCourse?.id;
  useEffect(() => {
    if (!selectedCourseId) return;
    coursePanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    coursePanelTitleRef.current?.focus({ preventScroll: true });
  }, [selectedCourseId]);

  const openCourse = async (course: Course) => {
    setSelectedCourse(course);
    try {
      const res = await api.get(`/formation/courses/${course.id}/enrollments`);
      setEnrollments(res.data);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível carregar as inscrições.'));
      setEnrollments([]);
    }
  };

  const refreshDetail = async () => {
    if (selectedCourse) await openCourse(selectedCourse);
    fetchData();
  };

  const openTrackModal = (track: Track | null) => {
    const initial = track ? { name: track.name, description: track.description ?? '' } : EMPTY_TRACK_FORM;
    setEditingTrack(track);
    setTrackForm(initial);
    setTrackInitial(JSON.stringify(initial));
    setShowTrackModal(true);
  };

  const handleSaveTrack = async (e: React.FormEvent) => {
    e.preventDefault();
    await trackLock.run(async () => {
      try {
        if (editingTrack) {
          await api.patch(`/formation/tracks/${editingTrack.id}`, {
            name: trackForm.name.trim(),
            description: trackForm.description.trim() || null,
          });
        } else {
          await api.post('/formation/tracks', {
            name: trackForm.name.trim(),
            description: trackForm.description.trim() || undefined,
          });
        }
        notify.success(editingTrack ? 'Trilha atualizada.' : 'Trilha criada.');
        setShowTrackModal(false);
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar a trilha.'));
      }
    });
  };

  const handleDeleteTrack = async (track: Track) => {
    const ok = await confirmAction({
      title: `Excluir a trilha ${track.name}?`,
      text: 'Os cursos desta trilha continuam cadastrados, só que sem trilha.',
      confirmLabel: 'Excluir trilha',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/formation/tracks/${track.id}`);
      notify.success('Trilha excluída.');
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir a trilha.'));
    }
  };

  const openCourseModal = (course: Course | null) => {
    const initial = course
      ? {
          name: course.name,
          description: course.description ?? '',
          trackId: course.trackId ?? '',
          validityMonths: course.validityMonths ? String(course.validityMonths) : '',
          requiredForRole: course.requiredForRole ?? '',
        }
      : EMPTY_COURSE_FORM;
    setEditingCourse(course);
    setCourseForm(initial);
    setCourseInitial(JSON.stringify(initial));
    setShowCourseModal(true);
  };

  const handleSaveCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    await courseLock.run(async () => {
      try {
        if (editingCourse) {
          // Na edição, campo vazio limpa o valor
          await api.patch(`/formation/courses/${editingCourse.id}`, {
            name: courseForm.name.trim(),
            description: courseForm.description.trim() || null,
            trackId: courseForm.trackId || null,
            validityMonths: courseForm.validityMonths ? Number(courseForm.validityMonths) : null,
            requiredForRole: courseForm.requiredForRole.trim() || null,
          });
        } else {
          await api.post('/formation/courses', {
            name: courseForm.name.trim(),
            description: courseForm.description.trim() || undefined,
            trackId: courseForm.trackId || undefined,
            validityMonths: courseForm.validityMonths ? Number(courseForm.validityMonths) : undefined,
            requiredForRole: courseForm.requiredForRole.trim() || undefined,
          });
        }
        notify.success(editingCourse ? 'Curso atualizado.' : 'Curso criado.');
        setShowCourseModal(false);
        if (editingCourse && selectedCourse?.id === editingCourse.id) {
          setSelectedCourse({ ...selectedCourse, name: courseForm.name.trim() });
        }
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar o curso.'));
      }
    });
  };

  const handleDeleteCourse = async (course: Course) => {
    const ok = await confirmAction({
      title: `Excluir o curso ${course.name}?`,
      text: 'Só dá para excluir curso sem inscrições. O curso sai da lista de formação.',
      confirmLabel: 'Excluir curso',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/formation/courses/${course.id}`);
      notify.success('Curso excluído.');
      if (selectedCourse?.id === course.id) setSelectedCourse(null);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir o curso.'));
    }
  };

  const handleEnroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCourse) return;
    if (!enrollMemberId) {
      notify.warning('Escolha o membro que será inscrito.');
      return;
    }
    await enrollLock.run(async () => {
      try {
        await api.post(`/formation/courses/${selectedCourse.id}/enroll`, { memberId: enrollMemberId });
        notify.success('Participante inscrito.');
        setShowEnrollModal(false);
        setEnrollMemberId('');
        refreshDetail();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível inscrever o participante.'));
      }
    });
  };

  const openComplete = (enrollmentId: string, memberName: string) => {
    setCompleteTarget({ enrollmentId, memberName });
    setCompleteDate(civilDateInputValue(new Date()));
  };

  const handleComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completeTarget) return;
    if (!completeDate) {
      notify.warning('Informe a data de conclusão.');
      return;
    }
    await completeLock.run(async () => {
      try {
        await api.patch(`/formation/enrollments/${completeTarget.enrollmentId}/complete`, { date: completeDate });
        notify.success('Formação concluída.');
        setCompleteTarget(null);
        refreshDetail();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível concluir a formação.'));
      }
    });
  };

  const handleRemoveEnrollment = async (enrollment: Enrollment) => {
    const ok = await confirmAction({
      title: `Retirar ${enrollment.member.fullName} deste curso?`,
      text: 'A inscrição é apagada. Se a pessoa voltar, faça uma nova inscrição.',
      confirmLabel: 'Retirar inscrição',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/formation/enrollments/${enrollment.id}`);
      notify.success('Inscrição retirada.');
      refreshDetail();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível retirar a inscrição.'));
    }
  };

  const handleReopenEnrollment = async (enrollment: Enrollment) => {
    const ok = await confirmAction({
      title: `Desfazer a conclusão de ${enrollment.member.fullName}?`,
      text: 'A formação volta para "Em formação" e a data de conclusão é apagada.',
      confirmLabel: 'Desfazer conclusão',
    });
    if (!ok) return;
    try {
      await api.patch(`/formation/enrollments/${enrollment.id}/reopen`, {});
      notify.success('Conclusão desfeita.');
      refreshDetail();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível desfazer a conclusão.'));
    }
  };

  const downloadCertificate = async (enrollmentId: string, memberName: string) => {
    try {
      // PDF gerado na hora: o prazo padrão de 30 s pode não bastar
      const res = await api.get(`/formation/enrollments/${enrollmentId}/certificate.pdf`, {
        responseType: 'blob',
        timeout: 120_000,
      });
      saveBlob(
        new Blob([res.data], { type: 'application/pdf' }),
        `certificado_${memberName.replace(/\s+/g, '_').toLowerCase()}.pdf`,
      );
      // Emitir o certificado trava "Desfazer conclusão": atualiza a tabela
      if (selectedCourse) void openCourse(selectedCourse);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível gerar o certificado.'));
    }
  };

  const formatDate = (value?: string | null) => (value ? new Date(value).toLocaleDateString('pt-BR') : '—');

  if (loading) return <div className="module-page"><div className="loading">Carregando…</div></div>;

  return (
    <div className="module-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="ministro" /> Formação de Agentes</h1>
        {(canManageTracks || canManageCourses) && (
          <div className="header-actions">
            {canManageTracks && (
              <button className="btn-secondary" onClick={() => openTrackModal(null)}>+ Trilha</button>
            )}
            {canManageCourses && (
              <button className="btn-primary" onClick={() => openCourseModal(null)}>+ Curso</button>
            )}
          </div>
        )}
      </div>

      {needsParishLogin && (
        <p className="module-hint">Trilhas e cursos pertencem a uma paróquia: entre como a paróquia para cadastrar.</p>
      )}

      {loadError && (
        <ErrorState
          title="Não foi possível carregar a formação"
          message={loadError}
          onRetry={() => {
            setLoading(true);
            void fetchData();
          }}
        />
      )}

      <div className="module-tabs">
        <button className={`tab-btn ${tab === 'courses' ? 'active' : ''}`} aria-pressed={tab === 'courses'} onClick={() => setTab('courses')}>
          Cursos ({courses.length})
        </button>
        <button className={`tab-btn ${tab === 'tracks' ? 'active' : ''}`} aria-pressed={tab === 'tracks'} onClick={() => setTab('tracks')}>
          Trilhas ({tracks.length})
        </button>
        <button className={`tab-btn ${tab === 'pending' ? 'active' : ''}`} aria-pressed={tab === 'pending'} onClick={() => setTab('pending')}>
          Pendências e vencidas ({pending.length})
        </button>
      </div>

      {!loadError && tab === 'courses' && (
        <>
          <div className="module-grid">
            {courses.map((course) => (
              <div key={course.id} className={`module-card${selectedCourse?.id === course.id ? ' is-selected' : ''}`}>
                <h3>{course.name}</h3>
                {course.track && <p><strong>Trilha:</strong> {course.track.name}</p>}
                {course.requiredForRole && <p><strong>Exigido para:</strong> {course.requiredForRole}</p>}
                <p>
                  <strong>Validade:</strong>{' '}
                  {course.validityMonths ? `${course.validityMonths} meses (renovável)` : 'não expira'}
                </p>
                <p><span className="status-badge blue">{course._count.enrollments} {course._count.enrollments === 1 ? 'inscrito' : 'inscritos'}</span></p>
                <div className="card-footer">
                  <button className="btn-small" onClick={() => openCourse(course)}>Abrir curso</button>
                  {canManageCourses && (
                    <>
                      <button className="btn-small" onClick={() => openCourseModal(course)}>Editar</button>
                      <button className="btn-small danger" onClick={() => void handleDeleteCourse(course)}>Excluir</button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
          {courses.length === 0 && (
            <EmptyState
              title="Nenhum curso de formação cadastrado"
              description="Cadastre os cursos que os agentes de pastoral precisam fazer e acompanhe quem já concluiu."
              action={canManageCourses ? { label: '+ Curso', onClick: () => openCourseModal(null) } : undefined}
              compact
            />
          )}

          {selectedCourse && (
            <div ref={coursePanelRef} className="detail-panel">
              <h2 ref={coursePanelTitleRef} tabIndex={-1}>Curso: {selectedCourse.name}</h2>
              <div className="detail-section">
                <div className="inline-form">
                  <button className="btn-small success" onClick={() => setShowEnrollModal(true)}>+ Inscrever participante</button>
                  <button className="btn-small" onClick={() => setSelectedCourse(null)}>Fechar</button>
                </div>
              </div>
              <div className="table-container">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Participante</th>
                      <th>Situação</th>
                      <th>Conclusão</th>
                      <th>Validade</th>
                      <th>Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {enrollments.map((enrollment) => {
                      const expired = enrollment.expiresAt && new Date(enrollment.expiresAt).getTime() < Date.now();
                      return (
                        <tr key={enrollment.id}>
                          <td><strong>{enrollment.member.fullName}</strong></td>
                          <td>
                            {enrollment.status === 'COMPLETED'
                              ? <span className={`status-badge ${expired ? 'red' : 'green'}`}>{expired ? 'Vencida' : 'Concluída'}</span>
                              : <span className="status-badge yellow">Em formação</span>}
                          </td>
                          <td>{formatDate(enrollment.completedAt)}</td>
                          <td>{enrollment.expiresAt ? formatDate(enrollment.expiresAt) : 'não expira'}</td>
                          <td className="actions-cell">
                            {enrollment.status !== 'COMPLETED' && (
                              <>
                                <button className="btn-small success" onClick={() => openComplete(enrollment.id, enrollment.member.fullName)}>
                                  Concluir
                                </button>
                                <button className="btn-small danger" onClick={() => void handleRemoveEnrollment(enrollment)}>
                                  Retirar inscrição
                                </button>
                              </>
                            )}
                            {enrollment.status === 'COMPLETED' && (
                              <>
                                <button className="btn-small" onClick={() => downloadCertificate(enrollment.id, enrollment.member.fullName)}>
                                  📄 Certificado
                                </button>
                                {!enrollment.certificateIssuedAt && (
                                  <button className="btn-small" onClick={() => void handleReopenEnrollment(enrollment)}>
                                    Desfazer conclusão
                                  </button>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {enrollments.length === 0 && <div className="empty-state">Nenhum inscrito neste curso.</div>}
              </div>
            </div>
          )}
        </>
      )}

      {!loadError && tab === 'tracks' && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Trilha</th>
                <th>Descrição</th>
                <th>Cursos</th>
                {canManageTracks && <th>Ações</th>}
              </tr>
            </thead>
            <tbody>
              {tracks.map((track) => (
                <tr key={track.id}>
                  <td><strong>{track.name}</strong></td>
                  <td>{track.description || '—'}</td>
                  <td>{track._count?.courses ?? 0}</td>
                  {canManageTracks && (
                    <td className="actions-cell">
                      <button className="btn-small" onClick={() => openTrackModal(track)}>Editar</button>
                      <button className="btn-small danger" onClick={() => void handleDeleteTrack(track)}>Excluir</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {tracks.length === 0 && (
            <EmptyState
              title="Nenhuma trilha de formação cadastrada"
              description="A trilha reúne os cursos de um mesmo caminho de formação (ex.: ministros da Eucaristia)."
              action={canManageTracks ? { label: '+ Trilha', onClick: () => openTrackModal(null) } : undefined}
              compact
            />
          )}
        </div>
      )}

      {!loadError && tab === 'pending' && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Agente</th>
                <th>Curso</th>
                <th>Situação</th>
                <th>Venceu em</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {pending.map((row) => (
                <tr key={row.enrollmentId}>
                  <td><strong>{row.member.fullName}</strong></td>
                  <td>{row.course}</td>
                  <td>
                    <span className={`status-badge ${row.situation === 'vencida' ? 'red' : 'yellow'}`}>
                      {row.situation === 'vencida' ? 'Formação vencida' : 'Em formação'}
                    </span>
                  </td>
                  <td>{formatDate(row.expiresAt)}</td>
                  <td className="actions-cell">
                    {row.situation === 'pendente' && (
                      <button className="btn-small success" onClick={() => openComplete(row.enrollmentId, row.member.fullName)}>
                        Concluir
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pending.length === 0 && <EmptyState title="Nenhuma pendência" description="Todos os agentes estão com a formação em dia." compact />}
        </div>
      )}

      {showTrackModal && (
        <div className="module-modal-overlay" {...trackDialog.overlayProps}>
          <div className="module-modal" {...trackDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowTrackModal(false)} />
            <h2 {...trackDialog.titleProps}>{editingTrack ? 'Editar trilha' : 'Nova Trilha de Formação'}</h2>
            <form onSubmit={handleSaveTrack}>
              <div className="form-group">
                <label htmlFor="trilha-nome">Nome *</label>
                <input id="trilha-nome" type="text" required value={trackForm.name} onChange={(e) => setTrackForm({ ...trackForm, name: e.target.value })} />
              </div>
              <div className="form-group">
                <label htmlFor="trilha-descricao">Descrição</label>
                <textarea id="trilha-descricao" rows={3} value={trackForm.description} onChange={(e) => setTrackForm({ ...trackForm, description: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowTrackModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={trackLock.busy}>{editingTrack ? 'Salvar' : 'Criar'}</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showCourseModal && (
        <div className="module-modal-overlay" {...courseDialog.overlayProps}>
          <div className="module-modal" {...courseDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowCourseModal(false)} />
            <h2 {...courseDialog.titleProps}>{editingCourse ? 'Editar curso' : 'Novo Curso'}</h2>
            <form onSubmit={handleSaveCourse}>
              <div className="form-group">
                <label htmlFor="curso-nome">Nome *</label>
                <input id="curso-nome" type="text" required value={courseForm.name} onChange={(e) => setCourseForm({ ...courseForm, name: e.target.value })} />
              </div>
              <div className="form-group">
                <label htmlFor="curso-trilha">Trilha (opcional)</label>
                <select id="curso-trilha" value={courseForm.trackId} onChange={(e) => setCourseForm({ ...courseForm, trackId: e.target.value })}>
                  <option value="">Sem trilha</option>
                  {tracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="curso-validade">Validade (meses)</label>
                  <input
                    id="curso-validade"
                    type="number"
                    min={1}
                    max={240}
                    placeholder="vazio = não expira"
                    value={courseForm.validityMonths}
                    onChange={(e) => setCourseForm({ ...courseForm, validityMonths: e.target.value })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="curso-funcao">Exigido para a função</label>
                  <input
                    id="curso-funcao"
                    type="text"
                    placeholder="Ex.: Ministro"
                    value={courseForm.requiredForRole}
                    onChange={(e) => setCourseForm({ ...courseForm, requiredForRole: e.target.value })}
                  />
                </div>
              </div>
              <div className="form-group">
                <label htmlFor="curso-descricao">Descrição</label>
                <textarea id="curso-descricao" rows={3} value={courseForm.description} onChange={(e) => setCourseForm({ ...courseForm, description: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowCourseModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={courseLock.busy}>{editingCourse ? 'Salvar' : 'Criar'}</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {completeTarget && (
        <div className="module-modal-overlay" {...completeDialog.overlayProps}>
          <div className="module-modal" {...completeDialog.dialogProps}>
            <ModalCloseButton onClick={() => setCompleteTarget(null)} />
            <h2 {...completeDialog.titleProps}>Concluir formação — {completeTarget.memberName}</h2>
            <form onSubmit={handleComplete}>
              <div className="form-group">
                <label htmlFor="formacao-conclusao">Data de conclusão *</label>
                <DateInput
                  id="formacao-conclusao"
                  required
                  max={civilDateInputValue(new Date())}
                  value={completeDate}
                  onChange={setCompleteDate}
                />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setCompleteTarget(null)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={completeLock.busy}>Concluir</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {showEnrollModal && selectedCourse && (
        <div className="module-modal-overlay" {...enrollDialog.overlayProps}>
          <div className="module-modal" {...enrollDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowEnrollModal(false)} />
            <h2 {...enrollDialog.titleProps}>Inscrever em {selectedCourse.name}</h2>
            <form onSubmit={handleEnroll}>
              <div className="form-group">
                <label htmlFor="inscricao-membro">Membro *</label>
                <MemberPickerSelect
                  id="inscricao-membro"
                  serverSearch
                  localOptions={[]}
                  value={enrollMemberId}
                  onChange={setEnrollMemberId}
                  placeholder="Escolha o membro"
                />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={() => setShowEnrollModal(false)}>Cancelar</button>
                <SubmitButton className="btn-submit" busy={enrollLock.busy}>Inscrever</SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default FormationPage;
