import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import api, { getErrorMessage } from '../../services/api';
import axios from 'axios';
import { formatDate, formatDateTime } from '../../utils/dateFormat';
import RoomSelect from '../../components/RoomSelect';
import { DateInput, DateTimeInput } from '../../components/DateInput';
import { notify, confirm } from '../../services/notification.service';
import SearchSelect from '../../components/SearchSelect';
import { useAuth } from '../../contexts/AuthContext';
import { ROLE_LEVELS } from '../../utils/userManagement';
import {
  useDialog,
  ModalCloseButton,
  useSubmitLock,
  SubmitButton,
  confirmAction,
  ErrorState,
} from '../../components/ui';
import './PastoralsPage.css';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';

interface Member {
  id: string;
  fullName: string;
  email?: string;
  phone?: string;
}

interface PastoralMember {
  id: string;
  role: string;
  isActive: boolean;
  joinedAt: string;
  leftAt?: string;
  member: Member;
}

interface GlobalPastoral {
  id: string;
  name: string;
  description?: string;
  color?: string;
}

interface Community {
  id: string;
  name: string;
}

interface PastoralGroupMember {
  id: string;
  role?: string;
  isActive: boolean;
  member: { id: string; fullName: string };
}

interface PastoralGroup {
  id: string;
  name: string;
  description?: string;
  photoUrl?: string;
  status: string;
  communityPastoralId: string;
  parentGroupId?: string;
  members?: PastoralGroupMember[];
}

/** Papéis dentro do grupo — "Coordenador" é reconhecido como LÍDER da equipe
 *  (aparece no escalar grupo e habilita a resposta pelo grupo no app). */
const GROUP_MEMBER_ROLES = ['Membro', 'Coordenador', 'Vice-Coordenador'];

/** O backend normaliza "Coordenador" para o canônico COORDINATOR — exibe o rótulo pt. */
const groupRoleLabel = (role?: string | null) => {
  if (role === 'COORDINATOR') return 'Coordenador';
  return role && GROUP_MEMBER_ROLES.includes(role) ? role : 'Membro';
};

interface Meeting {
  id: string;
  title: string;
  description?: string;
  date: string;
  startDate?: string;
  location?: string;
  notes?: string;
  participants?: any[];
  eventPastorals?: any[];
}

interface Activity {
  id: string;
  title: string;
  description?: string;
  startDate: string;
  endDate?: string;
  location?: string;
}

interface CommunityPastoral {
  id: string;
  description?: string;
  mission?: string;
  notes?: string;
  status: string;
  createdAt: string;
  globalPastoral: GlobalPastoral;
  community: Community;
  members: PastoralMember[];
  groups?: PastoralGroup[];
}

type MemberViewMode = 'cards' | 'list';

const MEMBER_VIEW_STORAGE_KEY = 'community-pastoral-members-view-mode';

// 'COORDINATOR' (em ingles) e o valor gravado pelo backend quando o vinculo de
// coordenador vem do cadastro de Usuario (role PASTORAL_COORDINATOR) - e o valor
// que o controle de acesso (hierarchy.service.ts) realmente verifica. 'Coordenador'
// e o rotulo em portugues usado quando o vinculo e criado manualmente nesta tela.
// As duas formas precisam ser tratadas como equivalentes na exibicao/ordenacao.
const ROLE_PRIORITY: Record<string, number> = {
  Coordenador: 0,
  COORDINATOR: 0,
  'Vice-Coordenador': 1,
  Secretario: 2,
  'Secretário': 2,
  Tesoureiro: 3,
  Membro: 4,
};

const ROLE_LABELS: Record<string, string> = {
  COORDINATOR: 'Coordenador',
};

/** Funções oferecidas nos selects — a função é texto livre no backend, então
 *  "Outra função…" cobre papéis próprios de cada pastoral (Salmista, Músico…). */
const MEMBER_ROLE_OPTIONS = ['Coordenador', 'Vice-Coordenador', 'Secretário', 'Tesoureiro', 'Catequista', 'Membro'];

const formatRoleLabel = (role: string) => ROLE_LABELS[role] || role;

/** Só estas funções dão gestão da pastoral (mesma lista do backend); o vice não. */
const isCoordinatorRole = (role?: string | null) => role === 'Coordenador' || role === 'COORDINATOR';

const COORDINATOR_HINT = 'Quem é coordenador passa a gerir esta pastoral no painel e no aplicativo.';
const VICE_HINT = 'Vice-coordenador não tem acesso de gestão.';

/** Reuniões e atividades: as dos últimos 90 dias e todas as próximas (não a história inteira). */
const EVENTS_WINDOW_DAYS = 90;
const eventsWindowStart = () => new Date(Date.now() - EVENTS_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();

const getRoleClassName = (role: string) => {
  switch (role) {
    case 'Coordenador':
    case 'COORDINATOR':
      return 'role-coordenador';
    case 'Vice-Coordenador':
      return 'role-vice-coordenador';
    case 'Secretario':
    case 'Secretário':
      return 'role-secretario';
    case 'Tesoureiro':
      return 'role-tesoureiro';
    default:
      return 'role-membro';
  }
};

const getInitials = (name: string) =>
  name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');

const compareTextValues = (left?: string | null, right?: string | null) =>
  (left || '').localeCompare(right || '', 'pt-BR');

const CommunityPastoralDetailsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  // Editar/desativar a pastoral e excluir grupo: a API só aceita da coordenação da comunidade para cima
  const canManagePastoralData = (ROLE_LEVELS[user?.role ?? ''] ?? 99) <= ROLE_LEVELS.COMMUNITY_COORDINATOR;
  const backPath = canManagePastoralData ? '/admin/pastorals/community' : '/admin/pastorals/my';
  const [pastoral, setPastoral] = useState<CommunityPastoral | null>(null);
  // Falha da carga principal: 'forbidden' (403), 'notFound' (404) ou a mensagem do erro
  const [loadError, setLoadError] = useState<{ kind: 'forbidden' | 'notFound' | 'other'; message: string } | null>(null);
  const [allMembersError, setAllMembersError] = useState(false);
  const [groupsError, setGroupsError] = useState(false);
  const [meetingsError, setMeetingsError] = useState(false);
  const [activitiesError, setActivitiesError] = useState(false);
  const [members, setMembers] = useState<PastoralMember[]>([]);
  const [allMembers, setAllMembers] = useState<Member[]>([]);
  const [groups, setGroups] = useState<PastoralGroup[]>([]);
  // Modal de integrantes do grupo
  const [groupMembersId, setGroupMembersId] = useState<string | null>(null);
  const [groupMemberToAdd, setGroupMemberToAdd] = useState('');
  const [groupMemberRole, setGroupMemberRole] = useState('Membro');
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAddMemberModal, setShowAddMemberModal] = useState(false);
  const [showEditRoleModal, setShowEditRoleModal] = useState(false);
  const [showEditPastoralModal, setShowEditPastoralModal] = useState(false);
  const [showAddGroupModal, setShowAddGroupModal] = useState(false);
  const [showEditGroupModal, setShowEditGroupModal] = useState(false);
  const [editingMember, setEditingMember] = useState<PastoralMember | null>(null);
  const [editingGroup, setEditingGroup] = useState<PastoralGroup | null>(null);

  // Pedidos "quero participar" (Onda 4)
  interface JoinRequestRow {
    id: string;
    status: 'PENDING' | 'APPROVED' | 'REJECTED';
    message?: string | null;
    createdAt: string;
    member: { id: string; fullName: string; phone?: string | null; email?: string | null };
  }
  const [joinRequests, setJoinRequests] = useState<JoinRequestRow[]>([]);
  const [joinRequestsError, setJoinRequestsError] = useState(false);
  const [joinBusy, setJoinBusy] = useState<string | null>(null);
  const loadJoinRequests = useCallback(async () => {
    if (!id) return;
    try {
      const res = await api.get(`/pastorals/community/${id}/join-requests`);
      setJoinRequests(res.data ?? []);
      setJoinRequestsError(false);
    } catch {
      setJoinRequests([]);
      setJoinRequestsError(true);
    }
  }, [id]);
  useEffect(() => {
    void loadJoinRequests();
  }, [loadJoinRequests]);
  const reviewJoinRequest = async (request: JoinRequestRow, approve: boolean) => {
    let reason: string | undefined;
    if (!approve) {
      const motivo = await confirm.withTextarea(
        `Recusar o pedido de ${request.member.fullName}?`,
        'Motivo da recusa (opcional — a pessoa recebe o aviso)',
        '',
        'Recusar pedido',
        { optional: true },
      );
      if (motivo === null) return;
      reason = motivo.trim() || undefined;
    }
    setJoinBusy(request.id);
    try {
      await api.patch(`/pastorals/join-requests/${request.id}/${approve ? 'approve' : 'reject'}`, reason ? { reason } : {});
      notify.success(approve ? 'Pedido aprovado — o membro já faz parte da equipe' : 'Pedido recusado');
      await loadJoinRequests();
      if (approve) {
        await fetchPastoralDetails();
        await fetchAllMembers();
      }
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível responder o pedido'));
      // O pedido pode ter sido encerrado pelo servidor ou respondido por outra pessoa
      void loadJoinRequests();
    } finally {
      setJoinBusy(null);
    }
  };
  const [editFormData, setEditFormData] = useState({
    description: '',
    mission: '',
    notes: '',
  });
  const [groupFormData, setGroupFormData] = useState({
    name: '',
    description: '',
  });
  const [meetingFormData, setMeetingFormData] = useState({
    title: '',
    description: '',
    date: '',
    location: '',
  });
  const [showAddMeetingModal, setShowAddMeetingModal] = useState(false);
  const [showAddActivityModal, setShowAddActivityModal] = useState(false);
  const [activityFormData, setActivityFormData] = useState({
    title: '',
    description: '',
    startDate: '',
    endDate: '',
    location: '',
  });
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [memberRole, setMemberRole] = useState('Membro');
  const [memberRoleCustom, setMemberRoleCustom] = useState('');
  const [editRole, setEditRole] = useState('');
  const [editRoleCustom, setEditRoleCustom] = useState('');
  const [memberSearchTerm, setMemberSearchTerm] = useState('');
  const [memberRoleFilter, setMemberRoleFilter] = useState('all');
  const [memberViewMode, setMemberViewMode] = useState<MemberViewMode>(() => {
    if (typeof window === 'undefined') {
      return 'cards';
    }

    return window.localStorage.getItem(MEMBER_VIEW_STORAGE_KEY) === 'list'
      ? 'list'
      : 'cards';
  });

  useEffect(() => {
    fetchPastoralDetails();
    fetchAllMembers();
    fetchGroups();
  }, [id]);

  useEffect(() => {
    if (!pastoral?.community.id) {
      return;
    }

    fetchMeetings(pastoral.community.id);
    fetchActivities(pastoral.community.id);
  }, [id, pastoral?.community.id]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    window.localStorage.setItem(MEMBER_VIEW_STORAGE_KEY, memberViewMode);
  }, [memberViewMode]);

  const fetchPastoralDetails = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await axios.get(`${API_URL}/pastorals/community/${id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      const membersResponse = await axios.get(`${API_URL}/pastorals/members`, {
        params: { communityPastoralId: id },
        headers: { Authorization: `Bearer ${token}` },
      });
      setPastoral(response.data);
      setMembers(membersResponse.data);
      setLoadError(null);
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      const kind = status === 403 ? 'forbidden' : status === 404 ? 'notFound' : 'other';
      const message = getErrorMessage(error, 'Não foi possível carregar a pastoral');
      setLoadError({ kind, message });
      // Recarga depois de uma ação: a tela continua com os dados que já tinha
      if (kind === 'other' && pastoral) notify.error(message);
    } finally {
      setLoading(false);
    }
  };

  const retryLoad = () => {
    setLoading(true);
    void fetchPastoralDetails();
    void fetchAllMembers();
    void fetchGroups();
    void loadJoinRequests();
  };

  const fetchAllMembers = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await axios.get(`${API_URL}/pastorals/community/${id}/available-members`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setAllMembers(
        response.data.map((member: any) => ({
          id: member.id,
          fullName: member.fullName || 'Membro sem nome',
          email: member.email || '',
          phone: member.phone || '',
        })),
      );
      setAllMembersError(false);
    } catch {
      setAllMembersError(true);
    }
  };

  const fetchGroups = async () => {
    try {
      const token = localStorage.getItem('token');
      const response = await axios.get(`${API_URL}/pastorals/groups`, {
        params: { communityPastoralId: id },
        headers: { Authorization: `Bearer ${token}` },
      });
      setGroups(response.data);
      setGroupsError(false);
    } catch {
      setGroupsError(true);
    }
  };

  const handleAddGroupMember = async () => {
    if (!groupMembersId || !groupMemberToAdd) {
      notify.warning('Selecione o membro para adicionar ao grupo');
      return;
    }
    try {
      const token = localStorage.getItem('token');
      await axios.post(
        `${API_URL}/pastorals/members`,
        {
          memberId: groupMemberToAdd,
          pastoralGroupId: groupMembersId,
          role: groupMemberRole || 'Membro',
        },
        { headers: { Authorization: `Bearer ${token}` } },
      );
      notify.success('Integrante adicionado ao grupo.');
      setGroupMemberToAdd('');
      setGroupMemberRole('Membro');
      fetchGroups();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível adicionar o integrante'));
    }
  };

  const handleChangeGroupMemberRole = async (groupMember: PastoralGroupMember, role: string) => {
    try {
      const token = localStorage.getItem('token');
      await axios.patch(
        `${API_URL}/pastorals/members/${groupMember.id}`,
        { role },
        { headers: { Authorization: `Bearer ${token}` } },
      );
      notify.success(
        /coorden|coordin|líder/i.test(role)
          ? `${groupMember.member.fullName} agora é líder do grupo.`
          : 'Papel atualizado.',
      );
      fetchGroups();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível atualizar o papel'));
    }
  };

  const handleRemoveGroupMember = async (groupMember: PastoralGroupMember, groupName: string) => {
    const confirmed = await confirmAction({
      title: `Tirar ${groupMember.member.fullName} do grupo ${groupName}?`,
      text: 'A pessoa continua na pastoral; só deixa de fazer parte deste grupo.',
      confirmLabel: 'Tirar do grupo',
      danger: true,
    });
    if (!confirmed) return;
    try {
      const token = localStorage.getItem('token');
      await axios.delete(`${API_URL}/pastorals/members/${groupMember.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      notify.success('Integrante removido do grupo.');
      fetchGroups();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível remover o integrante'));
    }
  };

  const handleAddGroup = async () => {
    if (!groupFormData.name.trim()) {
      notify.warning('Informe o nome do grupo');
      return;
    }

    try {
      const token = localStorage.getItem('token');
      await axios.post(
        `${API_URL}/pastorals/groups`,
        {
          ...groupFormData,
          communityPastoralId: id,
          status: 'ACTIVE',
        },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      notify.success('Grupo criado.');
      setShowAddGroupModal(false);
      setGroupFormData({ name: '', description: '' });
      fetchGroups();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível criar o grupo'));
    }
  };

  const handleEditGroup = (group: PastoralGroup) => {
    setEditingGroup(group);
    setGroupFormData({
      name: group.name,
      description: group.description || '',
    });
    setShowEditGroupModal(true);
  };

  const handleUpdateGroup = async () => {
    if (!editingGroup || !groupFormData.name.trim()) {
      notify.warning('Informe o nome do grupo');
      return;
    }

    try {
      const token = localStorage.getItem('token');
      await axios.patch(
        `${API_URL}/pastorals/groups/${editingGroup.id}`,
        groupFormData,
        { headers: { Authorization: `Bearer ${token}` } },
      );

      notify.success('Grupo atualizado.');
      setShowEditGroupModal(false);
      setEditingGroup(null);
      setGroupFormData({ name: '', description: '' });
      fetchGroups();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível atualizar o grupo'));
    }
  };

  const handleRemoveGroup = async (groupId: string, groupName: string) => {
    const confirmed = await confirmAction({
      title: `Excluir o grupo "${groupName}"?`,
      text: 'Os integrantes continuam na pastoral, mas o grupo deixa de existir e não pode mais ser escalado. Esta ação não pode ser desfeita.',
      confirmLabel: 'Excluir grupo',
      danger: true,
    });
    if (!confirmed) return;

    try {
      const token = localStorage.getItem('token');
      await axios.delete(`${API_URL}/pastorals/groups/${groupId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      notify.success('Grupo excluído.');
      fetchGroups();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir o grupo'));
    }
  };

  /** Eventos desta pastoral na comunidade (o filtro pela pastoral é feito aqui). */
  const fetchPastoralEvents = async (type: 'PASTORAL_MEETING' | 'PASTORAL_ACTIVITY', communityId: string) => {
    const token = localStorage.getItem('token');
    const response = await axios.get(`${API_URL}/events`, {
      params: { type, communityId, from: eventsWindowStart() },
      headers: { Authorization: `Bearer ${token}` },
    });
    return (response.data as any[]).filter((event) =>
      event.eventPastorals?.some((eventPastoral: any) => eventPastoral.communityPastoralId === id),
    );
  };

  /**
   * Segundo passo da reunião/atividade: liga o evento à pastoral. Se falhar,
   * apaga o evento recém-criado — senão ele ficaria solto, fora desta tela, e a
   * nova tentativa criaria outro.
   */
  const linkEventToPastoral = async (eventId: string) => {
    const headers = { Authorization: `Bearer ${localStorage.getItem('token')}` };
    try {
      await axios.post(
        `${API_URL}/events/${eventId}/pastorals`,
        { communityPastoralId: id, role: 'Organizadora', isLeader: true },
        { headers },
      );
    } catch (error) {
      await axios.delete(`${API_URL}/events/${eventId}`, { headers }).catch(() => undefined);
      throw error;
    }
  };

  const fetchMeetings = async (communityId?: string) => {
    if (!communityId) {
      return;
    }

    try {
      setMeetings(await fetchPastoralEvents('PASTORAL_MEETING', communityId));
      setMeetingsError(false);
    } catch {
      setMeetingsError(true);
    }
  };

  const handleAddMeeting = async () => {
    if (!meetingFormData.title.trim() || !meetingFormData.date || !pastoral) {
      notify.warning('Título e data são obrigatórios');
      return;
    }

    try {
      const token = localStorage.getItem('token');
      const eventResponse = await axios.post(
        `${API_URL}/events`,
        {
          title: meetingFormData.title,
          description: meetingFormData.description,
          type: 'PASTORAL_MEETING',
          startDate: meetingFormData.date,
          location: meetingFormData.location,
          communityId: pastoral.community.id,
          isPublic: false,
          status: 'PUBLISHED',
        },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      await linkEventToPastoral(eventResponse.data.id);

      notify.success('Reunião criada.');
      setShowAddMeetingModal(false);
      setMeetingFormData({ title: '', description: '', date: '', location: '' });
      fetchMeetings(pastoral.community.id);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível criar a reunião'));
    }
  };

  const fetchActivities = async (communityId?: string) => {
    if (!communityId) {
      return;
    }

    try {
      setActivities(await fetchPastoralEvents('PASTORAL_ACTIVITY', communityId));
      setActivitiesError(false);
    } catch {
      setActivitiesError(true);
    }
  };

  const handleAddActivity = async () => {
    if (!activityFormData.title.trim() || !activityFormData.startDate || !pastoral) {
      notify.warning('Título e data de início são obrigatórios');
      return;
    }

    try {
      const token = localStorage.getItem('token');
      const eventResponse = await axios.post(
        `${API_URL}/events`,
        {
          title: activityFormData.title,
          description: activityFormData.description,
          type: 'PASTORAL_ACTIVITY',
          startDate: activityFormData.startDate,
          endDate: activityFormData.endDate || undefined,
          location: activityFormData.location,
          communityId: pastoral.community.id,
          isPublic: false,
          status: 'PUBLISHED',
        },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      await linkEventToPastoral(eventResponse.data.id);

      notify.success('Atividade criada.');
      setShowAddActivityModal(false);
      setActivityFormData({
        title: '',
        description: '',
        startDate: '',
        endDate: '',
        location: '',
      });
      fetchActivities(pastoral.community.id);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível criar a atividade'));
    }
  };

  const handleEditRole = (member: PastoralMember) => {
    setEditingMember(member);
    // Função fora da lista (ex.: veio de importação) cai em "Outra função…"
    const current = formatRoleLabel(member.role);
    if (MEMBER_ROLE_OPTIONS.includes(current)) {
      setEditRole(current);
      setEditRoleCustom('');
    } else {
      setEditRole('__other');
      setEditRoleCustom(member.role);
    }
    setShowEditRoleModal(true);
  };

  const handleOpenEditPastoral = () => {
    if (!pastoral) return;

    setEditFormData({
      description: pastoral.description || '',
      mission: pastoral.mission || '',
      notes: pastoral.notes || '',
    });
    setShowEditPastoralModal(true);
  };

  const handleUpdatePastoral = async () => {
    if (!pastoral) return;

    try {
      const token = localStorage.getItem('token');
      // Só os campos que a API aceita; vazio vira null (igual à lista de pastorais)
      await axios.patch(
        `${API_URL}/pastorals/community/${pastoral.id}`,
        {
          description: editFormData.description.trim() || null,
          mission: editFormData.mission.trim() || null,
          notes: editFormData.notes.trim() || null,
        },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      await fetchPastoralDetails();
      setShowEditPastoralModal(false);
      notify.success('Pastoral atualizada.');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível atualizar a pastoral'));
    }
  };

  const handleToggleStatus = async () => {
    if (!pastoral) return;

    const isCurrentlyActive = pastoral.status === 'ACTIVE';
    const name = `${pastoral.globalPastoral.name} (${pastoral.community.name})`;
    const confirmed = await confirmAction(
      isCurrentlyActive
        ? {
            title: `Desativar a pastoral ${name}?`,
            text: 'Ela passa a aparecer como inativa. Membros, grupos e histórico ficam guardados e você pode ativá-la de novo depois.',
            confirmLabel: 'Desativar',
            danger: true,
          }
        : {
            title: `Ativar a pastoral ${name}?`,
            text: 'Ela volta a aparecer como ativa para a comunidade.',
            confirmLabel: 'Ativar',
          },
    );
    if (!confirmed) return;

    try {
      const token = localStorage.getItem('token');
      await axios.patch(
        `${API_URL}/pastorals/community/${pastoral.id}`,
        { status: isCurrentlyActive ? 'INACTIVE' : 'ACTIVE' },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      await fetchPastoralDetails();
      notify.success(`Pastoral ${isCurrentlyActive ? 'desativada' : 'ativada'}.`);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível mudar a situação da pastoral'));
    }
  };

  /** Coordenadores vigentes (com acesso de gestão) da pastoral. */
  const activeCoordinators = () => members.filter((member) => member.isActive !== false && isCoordinatorRole(member.role));

  /**
   * A função "Coordenador" dá ou tira acesso de gestão no backend: confirma antes,
   * dizendo o efeito. Devolve false se a pessoa desistiu.
   */
  const confirmCoordinationChange = async (memberName: string, wasCoordinator: boolean, willBeCoordinator: boolean) => {
    if (wasCoordinator === willBeCoordinator) return true;
    if (willBeCoordinator) {
      return confirmAction({
        title: `${memberName} passará a coordenar esta pastoral`,
        text: `${COORDINATOR_HINT} Confirme só se essa pessoa deve ter esse acesso.`,
        confirmLabel: 'Tornar coordenador',
      });
    }
    const onlyOne = activeCoordinators().length <= 1;
    return confirmAction({
      title: `${memberName} deixará de gerir esta pastoral`,
      text: onlyOne
        ? 'É o único coordenador: a pastoral ficará sem ninguém para geri-la no painel e no aplicativo. Se for você mesmo, defina outro coordenador antes de sair.'
        : 'A pessoa perde o acesso de gestão desta pastoral no painel e no aplicativo.',
      confirmLabel: 'Continuar',
      cancelLabel: 'Voltar',
      danger: true,
    });
  };

  const handleUpdateRole = async () => {
    if (!editingMember) return;
    const resolvedRole = editRole === '__other' ? editRoleCustom.trim() : editRole;
    if (!resolvedRole) {
      notify.warning('Informe a função (ex.: Catequista, Salmista…)');
      return;
    }
    const memberName = editingMember.member?.fullName || 'Este membro';
    if (!(await confirmCoordinationChange(memberName, isCoordinatorRole(editingMember.role), isCoordinatorRole(resolvedRole)))) {
      return;
    }

    try {
      const token = localStorage.getItem('token');
      await axios.patch(
        `${API_URL}/pastorals/members/${editingMember.id}`,
        { role: resolvedRole },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      setShowEditRoleModal(false);
      setEditingMember(null);
      notify.success('Função atualizada.');
      await fetchPastoralDetails();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível atualizar a função'));
    }
  };

  const handleAddMember = async () => {
    if (!selectedMemberId) {
      notify.warning('Selecione um membro');
      return;
    }
    const resolvedMemberRole = memberRole === '__other' ? memberRoleCustom.trim() : memberRole;
    if (!resolvedMemberRole) {
      notify.warning('Informe a função (ex.: Catequista, Salmista…)');
      return;
    }
    const memberName = allMembers.find((member) => member.id === selectedMemberId)?.fullName || 'Este membro';
    if (!(await confirmCoordinationChange(memberName, false, isCoordinatorRole(resolvedMemberRole)))) {
      return;
    }

    try {
      const token = localStorage.getItem('token');
      await axios.post(
        `${API_URL}/pastorals/members`,
        {
          memberId: selectedMemberId,
          communityPastoralId: id,
          role: resolvedMemberRole,
          isActive: true,
        },
        { headers: { Authorization: `Bearer ${token}` } },
      );

      notify.success('Membro adicionado.');
      setShowAddMemberModal(false);
      setSelectedMemberId('');
      setMemberRole('Membro');
      fetchPastoralDetails();
      fetchAllMembers();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível adicionar o membro'));
    }
  };

  const handleRemoveMember = async (pastoralMember: PastoralMember) => {
    const memberName = pastoralMember.member?.fullName || 'Membro sem nome';
    const wasCoordinator = isCoordinatorRole(pastoralMember.role);
    const coordinationNote = wasCoordinator
      ? activeCoordinators().length <= 1
        ? ' É o único coordenador: a pastoral ficará sem ninguém para geri-la. Se for você mesmo, defina outro coordenador antes de sair.'
        : ' A pessoa também deixa de gerir esta pastoral.'
      : '';
    const confirmed = await confirmAction({
      title: `Remover ${memberName} da pastoral?`,
      text: `Também sairá dos grupos desta pastoral.${coordinationNote}`,
      confirmLabel: 'Remover',
      danger: true,
    });
    if (!confirmed) return;

    try {
      const token = localStorage.getItem('token');
      await axios.delete(`${API_URL}/pastorals/members/${pastoralMember.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      notify.success('Membro removido.');
      fetchPastoralDetails();
      fetchAllMembers();
      // A API também tira a pessoa dos grupos desta pastoral
      fetchGroups();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível remover o membro'));
    }
  };

  // Trava de envio por formulário (clique duplo não grava duas vezes)
  const groupMemberLock = useSubmitLock();
  const meetingLock = useSubmitLock();
  const activityLock = useSubmitLock();
  const addGroupLock = useSubmitLock();
  const editGroupLock = useSubmitLock();
  const editPastoralLock = useSubmitLock();
  const editRoleLock = useSubmitLock();
  const addMemberLock = useSubmitLock();

  // Modais: papel de diálogo, Esc, foco preso; com dados digitados, clicar fora não fecha
  const groupMembersDialog = useDialog({ open: !!groupMembersId, onClose: () => setGroupMembersId(null) });
  const meetingDialog = useDialog({
    open: showAddMeetingModal,
    onClose: () => setShowAddMeetingModal(false),
    isDirty: Object.values(meetingFormData).some((value) => value.trim() !== ''),
  });
  const activityDialog = useDialog({
    open: showAddActivityModal,
    onClose: () => setShowAddActivityModal(false),
    isDirty: Object.values(activityFormData).some((value) => value.trim() !== ''),
  });
  const addGroupDialog = useDialog({
    open: showAddGroupModal,
    onClose: () => setShowAddGroupModal(false),
    isDirty: Object.values(groupFormData).some((value) => value.trim() !== ''),
  });
  const editGroupDialog = useDialog({
    open: showEditGroupModal,
    onClose: () => setShowEditGroupModal(false),
    isDirty:
      !!editingGroup &&
      (groupFormData.name !== editingGroup.name || groupFormData.description !== (editingGroup.description || '')),
  });
  const editPastoralDialog = useDialog({
    open: showEditPastoralModal,
    onClose: () => setShowEditPastoralModal(false),
    isDirty:
      !!pastoral &&
      (editFormData.description !== (pastoral.description || '') ||
        editFormData.mission !== (pastoral.mission || '') ||
        editFormData.notes !== (pastoral.notes || '')),
  });
  const editRoleDialog = useDialog({
    open: showEditRoleModal,
    onClose: () => setShowEditRoleModal(false),
    isDirty:
      !!editingMember &&
      (editRole === '__other' ? editRoleCustom.trim() !== editingMember.role : editRole !== formatRoleLabel(editingMember.role)),
  });
  const addMemberDialog = useDialog({
    open: showAddMemberModal,
    onClose: () => setShowAddMemberModal(false),
    isDirty: !!selectedMemberId || memberRoleCustom.trim() !== '',
  });

  if (loading) {
    return (
      <div className="pastorals-page community-pastoral-page">
        <p>Carregando…</p>
      </div>
    );
  }

  // Sem acesso ou pastoral inexistente: sempre com o caminho de volta
  if (!pastoral || (loadError && loadError.kind !== 'other')) {
    return (
      <div className="pastorals-page community-pastoral-page">
        <button type="button" onClick={() => navigate(backPath)} className="back-button">
          ← Voltar para as pastorais
        </button>
        {loadError?.kind === 'forbidden' ? (
          <ErrorState
            title="Você não tem acesso a esta pastoral"
            message="Só a coordenação desta pastoral e da comunidade pode abrir esta página. Se você acabou de deixar a coordenação, ela não aparece mais para você."
          />
        ) : loadError?.kind === 'notFound' || !loadError ? (
          <ErrorState
            title="Pastoral não encontrada"
            message="Ela pode ter sido excluída. Volte à lista de pastorais."
          />
        ) : (
          <ErrorState message={loadError.message} onRetry={retryLoad} />
        )}
      </div>
    );
  }

  const availableMembers = allMembers
    .filter(
      (member) => !members.some((pastoralMember) => pastoralMember.member?.id === member.id),
    )
    .sort((left, right) => compareTextValues(left.fullName, right.fullName));

  const sortedMembers = [...members].sort((left, right) => {
    const priorityDiff = (ROLE_PRIORITY[left.role] ?? 99) - (ROLE_PRIORITY[right.role] ?? 99);

    if (priorityDiff !== 0) {
      return priorityDiff;
    }

    return compareTextValues(left.member?.fullName, right.member?.fullName);
  });

  const sortedGroups = [...groups].sort((left, right) => {
    if (left.status !== right.status) {
      return left.status === 'ACTIVE' ? -1 : 1;
    }

    return compareTextValues(left.name, right.name);
  });

  const memberRoleOptions = [...new Set(sortedMembers.map((member) => member.role).filter(Boolean))]
    .sort((left, right) => (ROLE_PRIORITY[left] ?? 99) - (ROLE_PRIORITY[right] ?? 99));

  const normalizedMemberSearch = memberSearchTerm.trim().toLowerCase();
  const filteredMembers = sortedMembers.filter((pastoralMember) => {
    const matchesRole =
      memberRoleFilter === 'all' || pastoralMember.role === memberRoleFilter;

    const matchesSearch =
      normalizedMemberSearch.length === 0 ||
      [
        pastoralMember.member?.fullName,
        pastoralMember.member?.email,
        pastoralMember.member?.phone,
        pastoralMember.role,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(normalizedMemberSearch));

    return matchesRole && matchesSearch;
  });

  const sortedMeetings = [...meetings].sort(
    (left, right) =>
      new Date(left.startDate || left.date).getTime() -
      new Date(right.startDate || right.date).getTime(),
  );

  const sortedActivities = [...activities].sort(
    (left, right) => new Date(left.startDate).getTime() - new Date(right.startDate).getTime(),
  );

  const pastoralSummary =
    pastoral.description?.trim() ||
    `Equipe pastoral vinculada à comunidade ${pastoral.community.name}.`;

  const leadershipLabel =
    sortedMembers
      .filter(
        (member) =>
          member.role === 'Coordenador' ||
          member.role === 'COORDINATOR' ||
          member.role === 'Vice-Coordenador',
      )
      .map((member) => {
        const name = member.member?.fullName || 'Membro sem nome';
        // O vice aparece junto, mas não tem acesso de gestão
        return member.role === 'Vice-Coordenador' ? `${name} (vice)` : name;
      })
      .join(' • ') || 'Coordenação não definida';

  const nextMeeting =
    sortedMeetings.find(
      (meeting) => new Date(meeting.startDate || meeting.date).getTime() >= Date.now(),
    ) || sortedMeetings[0];

  const renderEmptyState = (title: string, description: string) => (
    <div className="community-pastoral-empty-state">
      <strong>{title}</strong>
      <p>{description}</p>
    </div>
  );

  return (
    <div className="pastorals-page community-pastoral-page">
      <div className="community-pastoral-hero">
        <div className="community-pastoral-hero-main">
          <button
            type="button"
            onClick={() => navigate(backPath)}
            className="back-button"
          >
            ← Voltar
          </button>

          <div className="community-pastoral-context-row">
            <span className="community-pastoral-context-pill">
              Comunidade {pastoral.community.name}
            </span>
            <span
              className={`community-pastoral-status-badge ${
                pastoral.status === 'ACTIVE' ? 'active' : 'inactive'
              }`}
            >
              {pastoral.status === 'ACTIVE' ? 'Pastoral ativa' : 'Pastoral inativa'}
            </span>
          </div>

          <h1>{pastoral.globalPastoral.name}</h1>
          <p className="community-pastoral-summary">{pastoralSummary}</p>
        </div>

        <div className="community-pastoral-hero-actions">
          {canManagePastoralData && (
            <>
              <button type="button" onClick={handleOpenEditPastoral} className="edit-button">
                Editar pastoral
              </button>
              <button
                type="button"
                onClick={handleToggleStatus}
                className={`toggle-status-button ${
                  pastoral.status === 'ACTIVE'
                    ? 'toggle-status-button--warning'
                    : 'toggle-status-button--success'
                }`}
              >
                {pastoral.status === 'ACTIVE' ? 'Desativar pastoral' : 'Ativar pastoral'}
              </button>
            </>
          )}
          <button type="button" onClick={() => setShowAddMemberModal(true)} className="add-button">
            Adicionar membro
          </button>
          {!canManagePastoralData && (
            <p className="community-pastoral-modal-note" style={{ flexBasis: '100%', textAlign: 'right' }}>
              Para alterar os dados da pastoral, fale com a coordenação da comunidade.
            </p>
          )}
        </div>

        <div className="community-pastoral-meta-grid">
          <div className="community-pastoral-meta-card">
            <span className="community-pastoral-meta-label">Coordenação</span>
            <strong className="community-pastoral-meta-value">{leadershipLabel}</strong>
          </div>
          <div className="community-pastoral-meta-card">
            <span className="community-pastoral-meta-label">Próxima reunião</span>
            <strong className="community-pastoral-meta-value">
              {nextMeeting
                ? formatDateTime(nextMeeting.startDate || nextMeeting.date)
                : 'Nenhuma reunião agendada'}
            </strong>
          </div>
          <div className="community-pastoral-meta-card">
            <span className="community-pastoral-meta-label">Criada em</span>
            <strong className="community-pastoral-meta-value">{formatDate(pastoral.createdAt)}</strong>
          </div>
        </div>
      </div>

      <div className="community-pastoral-stat-grid">
        <div className="community-pastoral-stat-card community-pastoral-stat-card--blue">
          <span className="community-pastoral-stat-label">Membros ativos</span>
          <strong className="community-pastoral-stat-value">{sortedMembers.length}</strong>
        </div>
        <div className="community-pastoral-stat-card community-pastoral-stat-card--violet">
          <span className="community-pastoral-stat-label">Grupos</span>
          <strong className="community-pastoral-stat-value">{sortedGroups.length}</strong>
        </div>
        <div className="community-pastoral-stat-card community-pastoral-stat-card--amber">
          <span className="community-pastoral-stat-label">Reuniões</span>
          <strong className="community-pastoral-stat-value">{sortedMeetings.length}</strong>
        </div>
        <div className="community-pastoral-stat-card community-pastoral-stat-card--green">
          <span className="community-pastoral-stat-label">Atividades</span>
          <strong className="community-pastoral-stat-value">{sortedActivities.length}</strong>
        </div>
      </div>

      <div className="community-pastoral-content-grid">
        {joinRequestsError && joinRequests.length === 0 && (
          <ErrorState
            compact
            title="Não foi possível carregar os pedidos de participação"
            message="Os pedidos feitos pelo aplicativo não apareceram agora."
            onRetry={() => void loadJoinRequests()}
          />
        )}

        {joinRequests.length > 0 && (
          <section className="community-pastoral-section community-pastoral-section--requests">
            <div className="community-pastoral-section-header">
              <div className="community-pastoral-section-heading">
                <span className="community-pastoral-section-kicker">Quero participar</span>
                <h2>Pedidos de participação ({joinRequests.length})</h2>
                <p>Fiéis que pediram pelo app para entrar nesta pastoral — aprovar cria o vínculo na hora.</p>
              </div>
            </div>
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr><th>Fiel</th><th>Contato</th><th>Recado</th><th>Pedido em</th><th>Ações</th></tr>
                </thead>
                <tbody>
                  {joinRequests.map((request) => (
                    <tr key={request.id}>
                      <td>{request.member.fullName}</td>
                      <td>{request.member.phone || request.member.email || '—'}</td>
                      <td>{request.message || '—'}</td>
                      <td>{new Date(request.createdAt).toLocaleDateString('pt-BR')}</td>
                      <td className="actions-cell">
                        <button className="btn-small success" disabled={joinBusy === request.id} onClick={() => void reviewJoinRequest(request, true)}>Aprovar</button>
                        <button className="btn-small danger" disabled={joinBusy === request.id} onClick={() => void reviewJoinRequest(request, false)}>Recusar</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section
          className={`community-pastoral-section community-pastoral-section--members ${
            memberViewMode === 'list' ? 'community-pastoral-section--list' : ''
          }`}
        >
          <div className="community-pastoral-section-header">
            <div className="community-pastoral-section-heading">
              <span className="community-pastoral-section-kicker">Equipe pastoral</span>
              <h2>Membros</h2>
              <p>Equipe vinculada e apta a atuar nesta pastoral.</p>
            </div>
            <div className="community-pastoral-action-group">
              <div className="community-pastoral-view-toggle" role="group" aria-label="Modo de exibição dos membros">
                <button
                  type="button"
                  className={`community-pastoral-view-button ${
                    memberViewMode === 'cards' ? 'is-active' : ''
                  }`}
                  aria-pressed={memberViewMode === 'cards'}
                  onClick={() => setMemberViewMode('cards')}
                >
                  Cartões
                </button>
                <button
                  type="button"
                  className={`community-pastoral-view-button ${
                    memberViewMode === 'list' ? 'is-active' : ''
                  }`}
                  aria-pressed={memberViewMode === 'list'}
                  onClick={() => setMemberViewMode('list')}
                >
                  Lista
                </button>
              </div>
              <button onClick={() => setShowAddMemberModal(true)} className="add-button">
                Adicionar membro
              </button>
            </div>
          </div>

          {sortedMembers.length > 0 && (
            <div className="community-pastoral-member-toolbar">
              <div className="community-pastoral-member-search-group">
                <input
                  type="text"
                  value={memberSearchTerm}
                  onChange={(event) => setMemberSearchTerm(event.target.value)}
                  className="community-pastoral-member-search"
                  placeholder="Buscar por nome, e-mail, telefone ou função"
                  aria-label="Buscar membro da pastoral"
                />
              </div>
              <div className="community-pastoral-member-filter-group">
                <select
                  value={memberRoleFilter}
                  onChange={(event) => setMemberRoleFilter(event.target.value)}
                  className="community-pastoral-member-filter"
                  aria-label="Filtrar por função"
                >
                  <option value="all">Todas as funções</option>
                  {memberRoleOptions.map((role) => (
                    <option key={role} value={role}>
                      {formatRoleLabel(role)}
                    </option>
                  ))}
                </select>
                <span className="community-pastoral-member-count">
                  Exibindo {filteredMembers.length} de {sortedMembers.length}
                </span>
              </div>
            </div>
          )}

          {sortedMembers.length === 0 ? (
            renderEmptyState(
              'Nenhum membro vinculado',
              'Adicione membros da comunidade para formar a equipe desta pastoral.',
            )
          ) : filteredMembers.length === 0 ? (
            renderEmptyState(
              'Nenhum membro encontrado',
              'Ajuste a busca ou o filtro para localizar outro membro da equipe.',
            )
          ) : memberViewMode === 'list' ? (
            <div className="community-pastoral-member-list-wrapper">
              <div className="community-pastoral-member-list-head">
                <span>Membro</span>
                <span>Função</span>
                <span>Telefone</span>
                <span>Desde</span>
                <span className="community-pastoral-member-list-head-actions">Ações</span>
              </div>
              <div className="community-pastoral-member-list">
                {filteredMembers.map((pastoralMember) => (
                <article key={pastoralMember.id} className="community-pastoral-member-row">
                  <div className="community-pastoral-member-row-primary">
                    <div className="community-pastoral-member-avatar">
                      {getInitials(pastoralMember.member?.fullName || 'Membro')}
                    </div>
                    <div className="community-pastoral-member-copy">
                      <h3>{pastoralMember.member?.fullName || 'Membro sem nome'}</h3>
                      <p>{pastoralMember.member?.email || 'Sem e-mail cadastrado'}</p>
                    </div>
                  </div>

                  <div className="community-pastoral-member-row-cell" data-label="Função">
                    <span className={`role-badge ${getRoleClassName(pastoralMember.role)}`}>
                      {formatRoleLabel(pastoralMember.role)}
                    </span>
                  </div>

                  <div className="community-pastoral-member-row-cell" data-label="Telefone">
                    <strong className="community-pastoral-row-value">
                      {pastoralMember.member?.phone || 'Não informado'}
                    </strong>
                  </div>

                  <div className="community-pastoral-member-row-cell" data-label="Desde">
                    <strong className="community-pastoral-row-value">
                      {formatDate(pastoralMember.joinedAt)}
                    </strong>
                  </div>

                  <div className="community-pastoral-action-row community-pastoral-action-row--inline">
                    <button
                      onClick={() => handleEditRole(pastoralMember)}
                      className="edit-button"
                    >
                      Editar
                    </button>
                    <button
                      onClick={() => handleRemoveMember(pastoralMember)}
                      className="remove-button"
                    >
                      Remover
                    </button>
                  </div>
                </article>
                ))}
              </div>
            </div>
          ) : (
            <div className="community-pastoral-member-grid">
              {filteredMembers.map((pastoralMember) => (
                <article key={pastoralMember.id} className="community-pastoral-member-card">
                  <div className="community-pastoral-member-top">
                    <div className="community-pastoral-member-identity">
                      <div className="community-pastoral-member-avatar">
                        {getInitials(pastoralMember.member?.fullName || 'Membro')}
                      </div>
                      <div className="community-pastoral-member-copy">
                        <h3>{pastoralMember.member?.fullName || 'Membro sem nome'}</h3>
                        <p>{pastoralMember.member?.email || 'Sem e-mail cadastrado'}</p>
                      </div>
                    </div>
                    <span className={`role-badge ${getRoleClassName(pastoralMember.role)}`}>
                      {formatRoleLabel(pastoralMember.role)}
                    </span>
                  </div>

                  <div className="community-pastoral-detail-list">
                    <div className="community-pastoral-detail-item">
                      <span className="community-pastoral-detail-label">Telefone</span>
                      <span className="community-pastoral-detail-value">
                        {pastoralMember.member?.phone || 'Não informado'}
                      </span>
                    </div>
                    <div className="community-pastoral-detail-item">
                      <span className="community-pastoral-detail-label">Desde</span>
                      <span className="community-pastoral-detail-value">
                        {formatDate(pastoralMember.joinedAt)}
                      </span>
                    </div>
                  </div>

                  <div className="community-pastoral-action-row">
                    <button
                      onClick={() => handleEditRole(pastoralMember)}
                      className="edit-button"
                    >
                      Editar função
                    </button>
                    <button
                      onClick={() => handleRemoveMember(pastoralMember)}
                      className="remove-button"
                    >
                      Remover
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="community-pastoral-section">
          <div className="community-pastoral-section-header">
            <div className="community-pastoral-section-heading">
              <span className="community-pastoral-section-kicker">Agenda interna</span>
              <h2>Reuniões</h2>
              <p>Encontros desta equipe pastoral dos últimos {EVENTS_WINDOW_DAYS} dias e os próximos.</p>
            </div>
            <div className="community-pastoral-action-group">
              <button onClick={() => setShowAddMeetingModal(true)} className="add-button">
                Agendar reunião
              </button>
            </div>
          </div>

          {meetingsError ? (
            <ErrorState
              compact
              title="Não foi possível carregar as reuniões"
              onRetry={() => void fetchMeetings(pastoral.community.id)}
            />
          ) : sortedMeetings.length === 0 ? (
            renderEmptyState(
              'Sem reuniões cadastradas',
              'Cadastre os próximos encontros para organizar a rotina da equipe.',
            )
          ) : (
            <div className="community-pastoral-collection-list">
              {sortedMeetings.map((meeting) => {
                const totalAssignments = meeting.eventPastorals?.[0]?.assignments?.length || 0;
                const checkedInAssignments =
                  meeting.eventPastorals?.[0]?.assignments?.filter(
                    (assignment: any) => assignment.checkedInAt,
                  ).length || 0;

                return (
                  <article key={meeting.id} className="community-pastoral-collection-card">
                    <div className="community-pastoral-collection-header">
                      <h3>{meeting.title}</h3>
                      <span className="community-pastoral-mini-badge is-blue">Reunião</span>
                    </div>

                    <div className="community-pastoral-detail-list community-pastoral-detail-list--compact">
                      <div className="community-pastoral-detail-item">
                        <span className="community-pastoral-detail-label">Quando</span>
                        <span className="community-pastoral-detail-value">
                          {formatDateTime(meeting.startDate || meeting.date)}
                        </span>
                      </div>
                      <div className="community-pastoral-detail-item">
                        <span className="community-pastoral-detail-label">Local</span>
                        <span className="community-pastoral-detail-value">
                          {meeting.location || 'A definir'}
                        </span>
                      </div>
                      {totalAssignments > 0 && (
                        <div className="community-pastoral-detail-item">
                          <span className="community-pastoral-detail-label">Presenças</span>
                          <span className="community-pastoral-detail-value">
                            {checkedInAssignments}/{totalAssignments}
                          </span>
                        </div>
                      )}
                    </div>

                    {meeting.description && (
                      <p className="community-pastoral-collection-description">
                        {meeting.description}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section className="community-pastoral-section">
          <div className="community-pastoral-section-header">
            <div className="community-pastoral-section-heading">
              <span className="community-pastoral-section-kicker">Ações pastorais</span>
              <h2>Atividades</h2>
              <p>Eventos, ações e iniciativas organizadas pela pastoral.</p>
            </div>
            <div className="community-pastoral-action-group">
              <button onClick={() => setShowAddActivityModal(true)} className="add-button">
                Criar atividade
              </button>
            </div>
          </div>

          {activitiesError ? (
            <ErrorState
              compact
              title="Não foi possível carregar as atividades"
              onRetry={() => void fetchActivities(pastoral.community.id)}
            />
          ) : sortedActivities.length === 0 ? (
            renderEmptyState(
              'Sem atividades cadastradas',
              'Crie ações pastorais para registrar o calendário e os compromissos da equipe.',
            )
          ) : (
            <div className="community-pastoral-collection-list">
              {sortedActivities.map((activity) => (
                <article key={activity.id} className="community-pastoral-collection-card">
                  <div className="community-pastoral-collection-header">
                    <h3>{activity.title}</h3>
                    <span className="community-pastoral-mini-badge is-green">Atividade</span>
                  </div>

                  <div className="community-pastoral-detail-list community-pastoral-detail-list--compact">
                    <div className="community-pastoral-detail-item">
                      <span className="community-pastoral-detail-label">Início</span>
                      <span className="community-pastoral-detail-value">
                        {formatDate(activity.startDate)}
                      </span>
                    </div>
                    {activity.endDate && (
                      <div className="community-pastoral-detail-item">
                        <span className="community-pastoral-detail-label">Término</span>
                        <span className="community-pastoral-detail-value">
                          {formatDate(activity.endDate)}
                        </span>
                      </div>
                    )}
                    <div className="community-pastoral-detail-item">
                      <span className="community-pastoral-detail-label">Local</span>
                      <span className="community-pastoral-detail-value">
                        {activity.location || 'A definir'}
                      </span>
                    </div>
                  </div>

                  {activity.description && (
                    <p className="community-pastoral-collection-description">
                      {activity.description}
                    </p>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="community-pastoral-section">
          <div className="community-pastoral-section-header">
            <div className="community-pastoral-section-heading">
              <span className="community-pastoral-section-kicker">Organização interna</span>
              <h2>Grupos e equipes</h2>
              <p>Equipes auxiliares, frentes ou divisões internas da pastoral.</p>
            </div>
            <div className="community-pastoral-action-group">
              <button onClick={() => setShowAddGroupModal(true)} className="add-button">
                Adicionar grupo
              </button>
            </div>
          </div>

          {groupsError ? (
            <ErrorState
              compact
              title="Não foi possível carregar os grupos"
              onRetry={() => void fetchGroups()}
            />
          ) : sortedGroups.length === 0 ? (
            renderEmptyState(
              'Sem grupos cadastrados',
              'Use grupos para organizar frentes internas ou equipes de apoio.',
            )
          ) : (
            <div className="community-pastoral-collection-list">
              {sortedGroups.map((group) => {
                const activeMembers = (group.members ?? []).filter((m) => m.isActive);
                const leader = activeMembers.find((m) => /coorden|coordin|líder/i.test(m.role || ''));
                return (
                  <article key={group.id} className="group-card">
                    <div className="group-card-main">
                      <div className="group-card-avatar" aria-hidden="true">
                        {group.name.charAt(0).toUpperCase()}
                      </div>
                      <div className="group-card-body">
                        <div className="group-card-title-row">
                          <h3>{group.name}</h3>
                          <span
                            className={`community-pastoral-mini-badge ${
                              group.status === 'ACTIVE' ? 'is-green' : 'is-slate'
                            }`}
                          >
                            {group.status === 'ACTIVE' ? 'Ativo' : 'Inativo'}
                          </span>
                        </div>
                        {group.description ? (
                          <p className="group-card-desc">{group.description}</p>
                        ) : null}
                        <div className="group-card-chips">
                          <span className="group-chip">
                            👥 {activeMembers.length} integrante{activeMembers.length === 1 ? '' : 's'}
                          </span>
                          {leader ? (
                            <span className="group-chip is-leader" title="Líder do grupo (papel Coordenador)">
                              ⭐ {leader.member.fullName}
                            </span>
                          ) : (
                            <span
                              className="group-chip is-warn"
                              title="Defina o papel Coordenador em um integrante — ele responde pela equipe nas escalas"
                            >
                              ⚠ Sem líder definido
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="group-card-actions">
                      <button
                        onClick={() => {
                          setGroupMembersId(group.id);
                          setGroupMemberToAdd('');
                          setGroupMemberRole('Membro');
                        }}
                        className="group-btn primary"
                      >
                        👥 Integrantes
                      </button>
                      <button onClick={() => handleEditGroup(group)} className="group-btn">
                        Editar
                      </button>
                      {canManagePastoralData && (
                        <button
                          onClick={() => handleRemoveGroup(group.id, group.name)}
                          className="group-btn danger"
                        >
                          Remover
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {groupMembersId && (() => {
        const activeGroup = groups.find((g) => g.id === groupMembersId);
        if (!activeGroup) return null;
        const groupMembers = (activeGroup.members ?? []).filter((m) => m.isActive);
        const availableMembers = members.filter(
          (pm: any) =>
            pm.isActive !== false &&
            pm.member?.id &&
            !groupMembers.some((gm) => gm.member.id === pm.member.id),
        );
        return (
          <div className="modal-overlay" {...groupMembersDialog.overlayProps}>
            <div className="modal-content" {...groupMembersDialog.dialogProps}>
              <ModalCloseButton onClick={() => setGroupMembersId(null)} />
              <h2 {...groupMembersDialog.titleProps}>Integrantes — {activeGroup.name}</h2>
              <p style={{ color: '#666', fontSize: '0.88rem', margin: '0 0 1rem' }}>
                O papel <strong>Coordenador</strong> define o líder: ele aparece no “Escalar grupo”
                e pode confirmar/recusar a escala pelo grupo no aplicativo.
              </p>

              {groupMembers.length === 0 ? (
                <p style={{ color: '#888', fontStyle: 'italic' }}>Nenhum integrante ainda.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 260, overflowY: 'auto', marginBottom: '1rem' }}>
                  {groupMembers.map((gm) => (
                    <div
                      key={gm.id}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 10,
                        border: '1px solid #e2e8f0',
                        borderRadius: 10,
                        padding: '8px 12px',
                      }}
                    >
                      <span style={{ flex: '1 1 160px', fontWeight: 600, overflowWrap: 'anywhere' }}>
                        {gm.member.fullName}
                        {/coorden|coordin|líder/i.test(gm.role || '') ? ' ⭐' : ''}
                      </span>
                      <select
                        className="group-select"
                        aria-label={`Função de ${gm.member.fullName} no grupo`}
                        value={groupRoleLabel(gm.role)}
                        onChange={(event) => handleChangeGroupMemberRole(gm, event.target.value)}
                        style={{ flex: '1 1 140px' }}
                      >
                        {GROUP_MEMBER_ROLES.map((role) => (
                          <option key={role} value={role}>
                            {role}
                          </option>
                        ))}
                      </select>
                      <button
                        className="remove-button"
                        style={{ padding: '6px 12px' }}
                        onClick={() => handleRemoveGroupMember(gm, activeGroup.name)}
                      >
                        Remover
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="form-group">
                <label htmlFor="grupo-integrante">Adicionar integrante (membros desta pastoral)</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <select
                    id="grupo-integrante"
                    className="group-select"
                    value={groupMemberToAdd}
                    onChange={(event) => setGroupMemberToAdd(event.target.value)}
                    style={{ flex: '2 1 200px' }}
                  >
                    <option value="">Selecione o membro</option>
                    {availableMembers.map((pm: any) => (
                      <option key={pm.member.id} value={pm.member.id}>
                        {pm.member.fullName}
                      </option>
                    ))}
                  </select>
                  <select
                    className="group-select"
                    aria-label="Função no grupo"
                    value={groupMemberRole}
                    onChange={(event) => setGroupMemberRole(event.target.value)}
                    style={{ flex: '1 1 140px' }}
                  >
                    {GROUP_MEMBER_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </select>
                  <SubmitButton
                    type="button"
                    className="add-button"
                    busy={groupMemberLock.busy}
                    onClick={() => void groupMemberLock.run(handleAddGroupMember)}
                  >
                    Adicionar
                  </SubmitButton>
                </div>
                {availableMembers.length === 0 && (
                  <p style={{ color: '#888', fontSize: '0.82rem', marginTop: 6 }}>
                    Todos os membros da pastoral já estão neste grupo — adicione novos membros à
                    pastoral pelo botão “Adicionar membro” no topo da página.
                  </p>
                )}
              </div>

              <div className="modal-actions ui-modal-footer">
                <button className="btn-cancel" onClick={() => setGroupMembersId(null)}>
                  Fechar
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {showAddMeetingModal && (
        <div className="modal-overlay" {...meetingDialog.overlayProps}>
          <div className="modal-content" {...meetingDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowAddMeetingModal(false)} />
            <h2 {...meetingDialog.titleProps}>Agendar reunião</h2>
            <div className="form-group">
              <label htmlFor="reuniao-titulo">Título *</label>
              <input
                id="reuniao-titulo"
                type="text"
                value={meetingFormData.title}
                onChange={(event) =>
                  setMeetingFormData({ ...meetingFormData, title: event.target.value })
                }
                placeholder="Ex.: Reunião mensal"
                required
              />
            </div>
            <div className="form-group">
              <label htmlFor="reuniao-data">Data e hora *</label>
              <DateTimeInput
                id="reuniao-data"
                timeLabel="Hora da reunião"
                value={meetingFormData.date}
                onChange={(value) =>
                  setMeetingFormData({ ...meetingFormData, date: value })
                }
                required
              />
            </div>
            <div className="form-group">
              <label htmlFor="reuniao-local">Local</label>
              <RoomSelect
                id="reuniao-local"
                communityId={pastoral?.community.id}
                value={meetingFormData.location}
                onChange={(location) => setMeetingFormData({ ...meetingFormData, location })}
                placeholder="Ex.: Salão paroquial"
              />
            </div>
            <div className="form-group">
              <label htmlFor="reuniao-descricao">Descrição</label>
              <textarea
                id="reuniao-descricao"
                value={meetingFormData.description}
                onChange={(event) =>
                  setMeetingFormData({ ...meetingFormData, description: event.target.value })
                }
                rows={3}
                placeholder="Descreva a pauta da reunião…"
              />
            </div>
            <div className="modal-actions ui-modal-footer">
              <button onClick={() => setShowAddMeetingModal(false)} className="cancel-button">
                Cancelar
              </button>
              <SubmitButton
                type="button"
                className="submit-button"
                busy={meetingLock.busy}
                onClick={() => void meetingLock.run(handleAddMeeting)}
              >
                Agendar
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {showAddActivityModal && (
        <div className="modal-overlay" {...activityDialog.overlayProps}>
          <div className="modal-content" {...activityDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowAddActivityModal(false)} />
            <h2 {...activityDialog.titleProps}>Criar atividade</h2>
            <div className="form-group">
              <label htmlFor="atividade-titulo">Título *</label>
              <input
                id="atividade-titulo"
                type="text"
                value={activityFormData.title}
                onChange={(event) =>
                  setActivityFormData({ ...activityFormData, title: event.target.value })
                }
                placeholder="Ex.: Visita aos enfermos"
                required
              />
            </div>
            <div className="form-group">
              <label htmlFor="atividade-inicio">Data de início *</label>
              <DateInput
                id="atividade-inicio"
                value={activityFormData.startDate}
                onChange={(value) =>
                  setActivityFormData({ ...activityFormData, startDate: value })
                }
                required
              />
            </div>
            <div className="form-group">
              <label htmlFor="atividade-termino">Data de término</label>
              <DateInput
                id="atividade-termino"
                value={activityFormData.endDate}
                onChange={(value) =>
                  setActivityFormData({ ...activityFormData, endDate: value })
                }
              />
            </div>
            <div className="form-group">
              <label htmlFor="atividade-local">Local</label>
              <RoomSelect
                id="atividade-local"
                communityId={pastoral?.community.id}
                value={activityFormData.location}
                onChange={(location) => setActivityFormData({ ...activityFormData, location })}
                placeholder="Ex.: Hospital Regional"
              />
            </div>
            <div className="form-group">
              <label htmlFor="atividade-descricao">Descrição</label>
              <textarea
                id="atividade-descricao"
                value={activityFormData.description}
                onChange={(event) =>
                  setActivityFormData({ ...activityFormData, description: event.target.value })
                }
                rows={3}
                placeholder="Descreva a atividade…"
              />
            </div>
            <div className="modal-actions ui-modal-footer">
              <button onClick={() => setShowAddActivityModal(false)} className="cancel-button">
                Cancelar
              </button>
              <SubmitButton
                type="button"
                className="submit-button"
                busy={activityLock.busy}
                onClick={() => void activityLock.run(handleAddActivity)}
              >
                Criar
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {showAddGroupModal && (
        <div className="modal-overlay" {...addGroupDialog.overlayProps}>
          <div className="modal-content" {...addGroupDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowAddGroupModal(false)} />
            <h2 {...addGroupDialog.titleProps}>Adicionar grupo</h2>
            <div className="form-group">
              <label htmlFor="subgrupo-nome">Nome *</label>
              <input
                id="subgrupo-nome"
                type="text"
                value={groupFormData.name}
                onChange={(event) =>
                  setGroupFormData({ ...groupFormData, name: event.target.value })
                }
                placeholder="Ex.: Coral, Ministros da Eucaristia"
                required
              />
            </div>
            <div className="form-group">
              <label htmlFor="subgrupo-descricao">Descrição</label>
              <textarea
                id="subgrupo-descricao"
                value={groupFormData.description}
                onChange={(event) =>
                  setGroupFormData({ ...groupFormData, description: event.target.value })
                }
                rows={3}
                placeholder="Descreva o grupo…"
              />
            </div>
            <div className="modal-actions ui-modal-footer">
              <button onClick={() => setShowAddGroupModal(false)} className="cancel-button">
                Cancelar
              </button>
              <SubmitButton
                type="button"
                className="submit-button"
                busy={addGroupLock.busy}
                onClick={() => void addGroupLock.run(handleAddGroup)}
              >
                Adicionar
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {showEditGroupModal && (
        <div className="modal-overlay" {...editGroupDialog.overlayProps}>
          <div className="modal-content" {...editGroupDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowEditGroupModal(false)} />
            <h2 {...editGroupDialog.titleProps}>Editar grupo</h2>
            <div className="form-group">
              <label htmlFor="subgrupo-editar-nome">Nome *</label>
              <input
                id="subgrupo-editar-nome"
                type="text"
                value={groupFormData.name}
                onChange={(event) =>
                  setGroupFormData({ ...groupFormData, name: event.target.value })
                }
                required
              />
            </div>
            <div className="form-group">
              <label htmlFor="subgrupo-editar-descricao">Descrição</label>
              <textarea
                id="subgrupo-editar-descricao"
                value={groupFormData.description}
                onChange={(event) =>
                  setGroupFormData({ ...groupFormData, description: event.target.value })
                }
                rows={3}
              />
            </div>
            <div className="modal-actions ui-modal-footer">
              <button onClick={() => setShowEditGroupModal(false)} className="cancel-button">
                Cancelar
              </button>
              <SubmitButton
                type="button"
                className="submit-button"
                busy={editGroupLock.busy}
                onClick={() => void editGroupLock.run(handleUpdateGroup)}
              >
                Salvar
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {showEditPastoralModal && (
        <div className="modal-overlay" {...editPastoralDialog.overlayProps}>
          <div className="modal-content" {...editPastoralDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowEditPastoralModal(false)} />
            <h2 {...editPastoralDialog.titleProps}>Editar pastoral</h2>
            <div className="form-group">
              <label htmlFor="pastoral-descricao">Descrição</label>
              <textarea
                id="pastoral-descricao"
                value={editFormData.description}
                onChange={(event) =>
                  setEditFormData({ ...editFormData, description: event.target.value })
                }
                rows={3}
                placeholder="Descreva a pastoral…"
              />
            </div>
            <div className="form-group">
              <label htmlFor="pastoral-missao">Missão</label>
              <textarea
                id="pastoral-missao"
                value={editFormData.mission}
                onChange={(event) =>
                  setEditFormData({ ...editFormData, mission: event.target.value })
                }
                rows={3}
                placeholder="Qual a missão desta pastoral?"
              />
            </div>
            <div className="form-group">
              <label htmlFor="pastoral-observacoes">Observações</label>
              <textarea
                id="pastoral-observacoes"
                value={editFormData.notes}
                onChange={(event) => setEditFormData({ ...editFormData, notes: event.target.value })}
                rows={2}
                placeholder="Informações adicionais…"
              />
            </div>
            <div className="modal-actions ui-modal-footer">
              <button onClick={() => setShowEditPastoralModal(false)} className="cancel-button">
                Cancelar
              </button>
              <SubmitButton
                type="button"
                className="submit-button"
                busy={editPastoralLock.busy}
                onClick={() => void editPastoralLock.run(handleUpdatePastoral)}
              >
                Salvar
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {showEditRoleModal && (
        <div className="modal-overlay" {...editRoleDialog.overlayProps}>
          <div className="modal-content" {...editRoleDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowEditRoleModal(false)} />
            <h2 {...editRoleDialog.titleProps}>Editar função</h2>
            <p>
              <strong>Membro:</strong> {editingMember?.member?.fullName || 'Membro sem nome'}
            </p>
            <div className="form-group">
              <label htmlFor="funcao-editar">Função *</label>
              <select id="funcao-editar" value={editRole} onChange={(event) => setEditRole(event.target.value)}>
                {MEMBER_ROLE_OPTIONS.map((role) => (
                  <option key={role} value={role}>{role}</option>
                ))}
                <option value="__other">Outra função…</option>
              </select>
              {isCoordinatorRole(editRole) && <p className="community-pastoral-modal-note">{COORDINATOR_HINT}</p>}
              {editRole === 'Vice-Coordenador' && <p className="community-pastoral-modal-note">{VICE_HINT}</p>}
            </div>
            {editRole === '__other' && (
              <div className="form-group">
                <label htmlFor="funcao-editar-outra">Qual função? *</label>
                <input
                  id="funcao-editar-outra"
                  type="text"
                  maxLength={40}
                  placeholder="Ex.: Salmista, Músico, Acólito…"
                  value={editRoleCustom}
                  onChange={(event) => setEditRoleCustom(event.target.value)}
                />
              </div>
            )}
            <div className="modal-actions ui-modal-footer">
              <button onClick={() => setShowEditRoleModal(false)} className="cancel-button">
                Cancelar
              </button>
              <SubmitButton
                type="button"
                className="submit-button"
                busy={editRoleLock.busy}
                onClick={() => void editRoleLock.run(handleUpdateRole)}
              >
                Salvar
              </SubmitButton>
            </div>
          </div>
        </div>
      )}

      {showAddMemberModal && (
        <div className="modal-overlay" {...addMemberDialog.overlayProps}>
          <div className="modal-content" {...addMemberDialog.dialogProps}>
            <ModalCloseButton onClick={() => setShowAddMemberModal(false)} />
            <h2 {...addMemberDialog.titleProps}>Adicionar membro</h2>
            <div className="form-group">
              <label htmlFor="integrante-membro">Membro *</label>
              <SearchSelect
                id="integrante-membro"
                options={availableMembers.map((member) => ({
                  value: member.id,
                  label: member.fullName,
                  sublabel: member.email || undefined,
                }))}
                value={selectedMemberId}
                onChange={setSelectedMemberId}
                placeholder="Selecione um membro"
                searchPlaceholder="Buscar membro pelo nome…"
              />
              {allMembersError ? (
                <ErrorState
                  compact
                  title="Não foi possível carregar os membros da comunidade"
                  onRetry={() => void fetchAllMembers()}
                />
              ) : availableMembers.length === 0 && (
                <p className="community-pastoral-modal-note">
                  Todos os membros ativos da comunidade já estão vinculados a esta pastoral.
                </p>
              )}
            </div>

            <div className="form-group">
              <label htmlFor="integrante-funcao">Função *</label>
              <select
                id="integrante-funcao"
                value={memberRole}
                onChange={(event) => setMemberRole(event.target.value)}
                required
              >
                {MEMBER_ROLE_OPTIONS.map((role) => (
                  <option key={role} value={role}>{role}</option>
                ))}
                <option value="__other">Outra função…</option>
              </select>
              {isCoordinatorRole(memberRole) && (
                <p className="community-pastoral-modal-note">{COORDINATOR_HINT}</p>
              )}
              {memberRole === 'Vice-Coordenador' && (
                <p className="community-pastoral-modal-note">{VICE_HINT}</p>
              )}
            </div>
            {memberRole === '__other' && (
              <div className="form-group">
                <label htmlFor="integrante-funcao-outra">Qual função? *</label>
                <input
                  id="integrante-funcao-outra"
                  type="text"
                  maxLength={40}
                  placeholder="Ex.: Salmista, Músico, Acólito…"
                  value={memberRoleCustom}
                  onChange={(event) => setMemberRoleCustom(event.target.value)}
                />
              </div>
            )}

            <div className="modal-actions ui-modal-footer">
              <button onClick={() => setShowAddMemberModal(false)} className="cancel-button">
                Cancelar
              </button>
              <SubmitButton
                type="button"
                className="submit-button"
                busy={addMemberLock.busy}
                onClick={() => void addMemberLock.run(handleAddMember)}
              >
                Adicionar
              </SubmitButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CommunityPastoralDetailsPage;
