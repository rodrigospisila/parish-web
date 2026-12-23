import React, { useState, useEffect, useMemo } from 'react';
import TitleIcon from '../components/TitleIcon';
import axios from 'axios';
import { ROLE_LABELS, useAuth } from '../contexts/AuthContext';
import { notify, confirm } from '../services/notification.service';
import { avatarColor, initials } from '../components/SaintAvatar';
import TempPasswordModal from '../components/TempPasswordModal';
import api, { getErrorMessage } from '../services/api';
import { scopeCommunityIdOf } from '../utils/userScope';
import { canIssueTempPassword, canManageUserTarget, isHolderPeerTarget } from '../utils/userManagement';
import { formatPhoneDisplay, maskBrPhone, phoneForApi, phoneForApiOnEdit, phoneInputValue } from '../utils/phone';
import { csvInstantDate, downloadCsv } from '../utils/csvExport';
import { ROLE_SHORT_LABELS } from '../utils/auditLabels';
import { displayEmail } from '../utils/displayEmail';
import InviteModal from '../components/team/InviteModal';
import InvitesPanel from '../components/team/InvitesPanel';
import { invitableRoles } from '../components/team/teamApi';
import {
  CommunitySearchSelect,
  confirmAction,
  ErrorState,
  ModalCloseButton,
  runEach,
  SubmitButton,
  useDialog,
  useLatestRequest,
  useSubmitLock,
} from '../components/ui';
import { isPagedResponse, useDebouncedValue, type PagedResponse } from '../utils/useDebouncedValue';
import './UsersPage.css';

const API_URL = import.meta.env.VITE_API_URL;

// Conta criada por convite só com celular: o e-mail técnico nunca aparece
const NO_EMAIL_LABEL = 'Sem e-mail — entra pelo celular';

/** Nomes para a confirmação em lote: os primeiros e "e mais N" */
const namesPreview = (names: string[], max = 5): string =>
  names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} e mais ${names.length - max}`;

interface Diocese {
  id: string;
  name: string;
}

interface Parish {
  id: string;
  name: string;
  dioceseId: string;
}

interface Community {
  id: string;
  name: string;
  parishId: string;
  parish?: Parish;
}

interface UserCommunity {
  id: string;
  community: Community;
}

interface Pastoral {
  id: string;
  name: string;
  communityId: string;
  communityName?: string;
  membershipRole?: string;
  /** Papel do vínculo na pastoral (GET /users): 'COORDINATOR'/'Coordenador' = coordenação */
  role?: string;
  /** Coordenação vigente (backend novo) */
  isCoordinator?: boolean;
}

/** Valores de vínculo que significam coordenação (mesma regra do backend) */
const COORDINATOR_MEMBERSHIP_ROLES = ['COORDINATOR', 'Coordenador'];

/**
 * Pastorais que a pessoa COORDENA — é com elas que o formulário de
 * Coordenador de Pastoral começa. `pastoralIds` é participação: mandá-lo de
 * volta no PATCH promovia cada participação a coordenação.
 */
const coordinatedPastoralIdsOf = (user: {
  coordinatedPastoralIds?: string[];
  pastorals?: Pastoral[];
}): string[] => {
  if (Array.isArray(user.coordinatedPastoralIds)) return user.coordinatedPastoralIds;
  return (user.pastorals ?? [])
    .filter((pastoral) => pastoral.isCoordinator || COORDINATOR_MEMBERSHIP_ROLES.includes(pastoral.role ?? ''))
    .map((pastoral) => pastoral.id);
};

interface User {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: string;
  clergyTitle?: 'BISHOP' | 'PRIEST' | 'DEACON' | null;
  isActive: boolean;
  /** Titular da paróquia (PARISH_ADMIN) */
  parishHolder?: boolean | null;
  diocese?: Diocese;
  dioceseId?: string;
  parishId?: string;
  communityId?: string;
  communities?: UserCommunity[];
  pastoralIds?: string[];
  /** Pastorais que a pessoa coordena (backend novo) */
  coordinatedPastoralIds?: string[];
  pastorals?: Pastoral[];
  createdAt: string;
}

type ViewMode = 'cards' | 'table';
type SortField = 'name' | 'email' | 'role' | 'createdAt';
type SortDirection = 'asc' | 'desc';

const UsersPage: React.FC = () => {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [dioceses, setDioceses] = useState<Diocese[]>([]);
  const [parishes, setParishes] = useState<Parish[]>([]);
  const [communities, setCommunities] = useState<Community[]>([]);
  const [pastorals, setPastorals] = useState<Pastoral[]>([]);
  const [loading, setLoading] = useState(true);
  // Falha ao carregar a lista: aparece como erro com "Tentar de novo", nunca como lista vazia
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  
  // Novos estados para visualização híbrida
  // Preferência de visualização persistida por página
  const [viewMode, setViewModeState] = useState<ViewMode>(
    () => (localStorage.getItem('parish:viewMode:users') === 'table' ? 'table' : 'cards'),
  );
  const setViewMode = (mode: ViewMode) => {
    setViewModeState(mode);
    localStorage.setItem('parish:viewMode:users', mode);
  };
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);
  const [filterRole, setFilterRole] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterCommunityId, setFilterCommunityId] = useState('');
  // Nome da comunidade escolhida na busca do servidor (etiqueta do filtro)
  const [filterCommunityName, setFilterCommunityName] = useState('');
  // Lista paginada no servidor (API nova); a antiga devolve todas as contas e a tela filtra
  const [serverPaged, setServerPaged] = useState(true);
  const [totalUsers, setTotalUsers] = useState(0);
  const debouncedSearch = useDebouncedValue(searchTerm.trim(), 350);
  const latestUsers = useLatestRequest();
  // Conta que vai receber a senha provisória (modal com confirmação)
  const [tempPasswordTarget, setTempPasswordTarget] = useState<User | null>(null);
  // Convite por link (Onda 1 — C2): ação principal; senha manual vira opção avançada
  const [activeTab, setActiveTab] = useState<'users' | 'invites'>('users');
  const [showInvite, setShowInvite] = useState(false);
  const [inviteRefresh, setInviteRefresh] = useState(0);

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    phone: '',
    password: '',
    role: 'FAITHFUL',
    clergyTitle: '' as '' | 'BISHOP' | 'PRIEST' | 'DEACON',
    dioceseId: '',
    parishId: '',
    communityId: '',
    communityIds: [] as string[],
    pastoralIds: [] as string[],
    consentGiven: false,
  });

  // Busca local para filtrar as listas de selecao (uteis quando ha muitas pastorais/comunidades)
  const [pastoralSearch, setPastoralSearch] = useState('');
  const [communitySearch, setCommunitySearch] = useState('');

  // Hierarquia de papéis (nomes de ROLE_LABELS, os mesmos do menu, convites e auditoria)
  const allRoles = [
    { value: 'SYSTEM_ADMIN', label: ROLE_LABELS.SYSTEM_ADMIN, level: 1 },
    { value: 'DIOCESAN_ADMIN', label: ROLE_LABELS.DIOCESAN_ADMIN, level: 2 },
    { value: 'PARISH_ADMIN', label: ROLE_LABELS.PARISH_ADMIN, level: 3 },
    { value: 'COMMUNITY_COORDINATOR', label: ROLE_LABELS.COMMUNITY_COORDINATOR, level: 4 },
    { value: 'PASTORAL_COORDINATOR', label: ROLE_LABELS.PASTORAL_COORDINATOR, level: 5 },
    { value: 'VOLUNTEER', label: ROLE_LABELS.VOLUNTEER, level: 6 },
    { value: 'FAITHFUL', label: ROLE_LABELS.FAITHFUL, level: 7 },
  ];

  // Filtrar roles disponíveis baseado no usuário logado
  const availableRoles = useMemo(() => {
    if (!currentUser) return [];
    
    const currentUserLevel = allRoles.find(r => r.value === currentUser.role)?.level || 999;
    
    // Só pode criar usuários de nível inferior — exceto o titular editando outro
    // administrador paroquial não titular da paróquia (mesma regra do backend)
    const holderEditingPeer = !!editingUser && isHolderPeerTarget(currentUser, editingUser);
    // O administrador do sistema editando outro administrador do sistema: o papel
    // atual precisa estar na lista (sem ele o seletor mostraria outro papel)
    const keepsOwnLevel = !!editingUser && currentUser.role === 'SYSTEM_ADMIN' && editingUser.role === 'SYSTEM_ADMIN';
    return allRoles.filter(
      (r) =>
        r.level > currentUserLevel ||
        (holderEditingPeer && r.value === 'PARISH_ADMIN') ||
        (keepsOwnLevel && r.value === 'SYSTEM_ADMIN'),
    );
  }, [currentUser, editingUser]);

  // Quem pode abrir a tela (mesmos papéis do GET /users no backend)
  const canManageUsers = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR'].includes(
    currentUser?.role ?? '',
  );
  // Comunidade de ESCOPO (no backend novo, communityId do gestor é só a de fé)
  const actorScopeCommunityId = scopeCommunityIdOf(currentUser);

  /**
   * Mesma regra do backend (assertUserScope): fora o administrador do sistema,
   * só se gerencia quem tem papel ESTRITAMENTE abaixo do seu e está no seu
   * escopo (diocese / paróquia / comunidade). Sem isso o painel mostrava
   * Editar/Desativar/2FA/Excluir que terminavam em 403.
   */
  const canManageTarget = (target: User): boolean => canManageUsers && canManageUserTarget(currentUser, target);

  /**
   * Escopo amplo (plataforma / diocese): o território tem ~12,8 mil paróquias
   * e ~53 mil comunidades. Nada de baixar tudo — os seletores vão em cascata
   * (diocese → paróquias da diocese → comunidades da paróquia) pelas listas
   * leves `?dioceseId=` / `?parishId=`.
   */
  const wideScope = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN'].includes(currentUser?.role ?? '');

  // Filtrar dioceses disponíveis baseado no usuário logado
  const availableDioceses = useMemo(() => {
    if (!currentUser) return [];
    
    if (currentUser.role === 'SYSTEM_ADMIN') {
      return dioceses; // Todas as dioceses
    }
    
    if (currentUser.role === 'DIOCESAN_ADMIN') {
      // Apenas sua diocese
      return dioceses.filter(d => d.id === currentUser.dioceseId);
    }
    
    // PARISH_ADMIN e COMMUNITY_COORDINATOR não veem o campo
    return [];
  }, [currentUser, dioceses]);

  // Filtrar paróquias disponíveis baseado no usuário logado e diocese selecionada
  const availableParishes = useMemo(() => {
    if (!currentUser) return [];
    
    if (currentUser.role === 'SYSTEM_ADMIN') {
      // Todas as paróquias da diocese selecionada
      return parishes.filter(p => p.dioceseId === formData.dioceseId);
    }
    
    if (currentUser.role === 'DIOCESAN_ADMIN') {
      // Apenas paróquias da sua diocese
      return parishes.filter(p => p.dioceseId === currentUser.dioceseId);
    }
    
    // PARISH_ADMIN e COMMUNITY_COORDINATOR não veem o campo
    return [];
  }, [currentUser, parishes, formData.dioceseId]);

  // Filtrar comunidades disponíveis baseado no usuário logado e paróquia selecionada
  const availableCommunities = useMemo(() => {
    if (!currentUser) return [];
    
    if (currentUser.role === 'SYSTEM_ADMIN' || currentUser.role === 'DIOCESAN_ADMIN') {
      // Todas as comunidades da paróquia selecionada
      return communities.filter(c => c.parishId === formData.parishId);
    }
    
    if (currentUser.role === 'PARISH_ADMIN') {
      // Apenas comunidades da sua paróquia
      return communities.filter(c => c.parishId === currentUser.parishId);
    }
    
    // COMMUNITY_COORDINATOR não vê o campo
    return [];
  }, [currentUser, communities, formData.parishId, formData.role]);

  const availablePastorals = useMemo(() => {
    if (formData.role !== 'PASTORAL_COORDINATOR' || !currentUser) {
      return [];
    }

    if (currentUser.role === 'COMMUNITY_COORDINATOR') {
      return pastorals.filter((pastoral) => pastoral.communityId === actorScopeCommunityId);
    }

    const selectedCommunityId = formData.communityId || actorScopeCommunityId;
    if (!selectedCommunityId) {
      return [];
    }

    return pastorals.filter((pastoral) => pastoral.communityId === selectedCommunityId);
  }, [currentUser, actorScopeCommunityId, formData.role, formData.communityId, pastorals]);

  const filteredAvailablePastorals = useMemo(() => {
    const term = pastoralSearch.trim().toLowerCase();
    if (!term) return availablePastorals;
    return availablePastorals.filter((pastoral) => pastoral.name.toLowerCase().includes(term));
  }, [availablePastorals, pastoralSearch]);

  const filteredAvailableCommunities = useMemo(() => {
    const term = communitySearch.trim().toLowerCase();
    if (!term) return availableCommunities;
    return availableCommunities.filter((community) => community.name.toLowerCase().includes(term));
  }, [availableCommunities, communitySearch]);

  // Verificar se deve mostrar campo Diocese
  const shouldShowDioceseField = useMemo(() => {
    if (!currentUser) return false;
    
    // Só mostra para SYSTEM_ADMIN e DIOCESAN_ADMIN
    if (!['SYSTEM_ADMIN', 'DIOCESAN_ADMIN'].includes(currentUser.role)) {
      return false;
    }
    
    // E só quando o role selecionado precisa de diocese
    return ['DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR', 'PASTORAL_COORDINATOR'].includes(formData.role);
  }, [currentUser, formData.role]);

  // Verificar se deve mostrar campo Paróquia
  const shouldShowParishField = useMemo(() => {
    if (!currentUser) return false;
    
    // Só mostra para SYSTEM_ADMIN e DIOCESAN_ADMIN
    if (!['SYSTEM_ADMIN', 'DIOCESAN_ADMIN'].includes(currentUser.role)) {
      return false;
    }
    
    // E só quando o role selecionado precisa de paróquia
    return ['PARISH_ADMIN', 'COMMUNITY_COORDINATOR', 'PASTORAL_COORDINATOR'].includes(formData.role);
  }, [currentUser, formData.role]);

  // Verificar se deve mostrar campo Comunidade (seletor unico)
  // Só se aplica a PASTORAL_COORDINATOR: serve apenas para filtrar quais pastorais
  // aparecem na lista abaixo. Para COMMUNITY_COORDINATOR o campo correto e o
  // multi-select "Comunidade(s) Vinculada(s)" - o backend ignora communityId
  // single para esse role (deriva sempre de communityIds[0]).
  const shouldShowCommunityField = useMemo(() => {
    if (!currentUser) return false;

    // Só mostra para SYSTEM_ADMIN, DIOCESAN_ADMIN e PARISH_ADMIN
    if (!['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN'].includes(currentUser.role)) {
      return false;
    }

    return formData.role === 'PASTORAL_COORDINATOR';
  }, [currentUser, formData.role]);


  const shouldShowPastoralField = useMemo(
    () => formData.role === 'PASTORAL_COORDINATOR',
    [formData.role],
  );

  // Consentimento LGPD só se aplica a roles que ganham um Member (perfil de fiel/voluntario)
  const shouldShowConsentField = useMemo(
    () => ['COMMUNITY_COORDINATOR', 'PASTORAL_COORDINATOR'].includes(formData.role),
    [formData.role],
  );
  useEffect(() => {
    // Sem permissão (ex.: URL aberta direto): não chama a API — a tela mostra
    // só "Acesso Negado", sem aviso de erro de carga junto
    if (!canManageUsers) {
      setLoading(false);
      return;
    }
    void loadAuxiliary();
    // loadAuxiliary só lê o escopo de quem está logado
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManageUsers]);

  // Paginado no servidor: cada página, busca, filtro ou ordem é uma consulta;
  // na API antiga a lista inteira vem uma vez só
  const usersQueryKey = serverPaged
    ? JSON.stringify([currentPage, itemsPerPage, debouncedSearch, filterRole, filterStatus, filterCommunityId, sortField, sortDirection])
    : 'all';
  useEffect(() => {
    if (!canManageUsers) return;
    void fetchData();
    // A chave resume os parâmetros da consulta
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManageUsers, usersQueryKey]);

  // Reset página quando filtros mudam
  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch, filterRole, filterStatus, filterCommunityId, sortField, sortDirection]);

  // Seleção em lote vale só para a página que está na tela: trocar de página,
  // busca, filtro, ordem ou visão desmarca tudo
  useEffect(() => {
    setSelectedUsers([]);
  }, [currentPage, itemsPerPage, searchTerm, filterRole, filterStatus, filterCommunityId, sortField, sortDirection, viewMode]);

  // Cascata do escopo amplo: paróquias da diocese escolhida (lista leve)
  useEffect(() => {
    if (!wideScope || !showModal || !formData.dioceseId) return;
    let cancelled = false;
    api
      .get('/parishes', { params: { dioceseId: formData.dioceseId } })
      .then((res) => {
        if (!cancelled) setParishes(Array.isArray(res.data) ? res.data : []);
      })
      .catch((error) => {
        if (!cancelled) notify.error(getErrorMessage(error, 'Não foi possível carregar as paróquias da diocese'));
      });
    return () => {
      cancelled = true;
    };
  }, [wideScope, showModal, formData.dioceseId]);

  // ... comunidades da paróquia escolhida
  useEffect(() => {
    if (!wideScope || !showModal || !formData.parishId) return;
    let cancelled = false;
    api
      .get('/communities', { params: { parishId: formData.parishId } })
      .then((res) => {
        if (!cancelled) setCommunities(Array.isArray(res.data) ? res.data : []);
      })
      .catch((error) => {
        if (!cancelled) notify.error(getErrorMessage(error, 'Não foi possível carregar as comunidades da paróquia'));
      });
    return () => {
      cancelled = true;
    };
  }, [wideScope, showModal, formData.parishId]);

  // ... e pastorais da comunidade escolhida (Coordenador de Pastoral)
  useEffect(() => {
    if (!wideScope || !showModal || formData.role !== 'PASTORAL_COORDINATOR' || !formData.communityId) return;
    let cancelled = false;
    api
      .get('/pastorals/community', { params: { communityId: formData.communityId } })
      .then((res) => {
        if (!cancelled) setPastorals(mapPastorals(res.data));
      })
      .catch((error) => {
        if (!cancelled) notify.error(getErrorMessage(error, 'Não foi possível carregar as pastorais da comunidade'));
      });
    return () => {
      cancelled = true;
    };
    // mapPastorals é pura (não depende de estado)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wideScope, showModal, formData.role, formData.communityId]);

  const mapPastorals = (rows: any[]): Pastoral[] =>
    (rows ?? []).map((pastoral: any) => ({
      id: pastoral.id,
      name: pastoral.globalPastoral?.name || pastoral.name,
      communityId: pastoral.communityId,
      communityName: pastoral.community?.name,
    }));

  /** Filtros, busca e ordem da tela, no formato do GET /users */
  const userQueryParams = () => ({
    q: debouncedSearch || undefined,
    role: filterRole || undefined,
    isActive: filterStatus ? String(filterStatus === 'active') : undefined,
    communityId: filterCommunityId === 'NO_COMMUNITY' ? 'none' : filterCommunityId || undefined,
    sort: sortField,
    dir: sortDirection,
  });

  // As listas dos seletores do formulário correm à parte: se falharem, a lista
  // de usuários continua aparecendo (escopo amplo: só dioceses; o resto vem
  // sob demanda pelos efeitos acima)
  const loadAuxiliary = async () => {
    const results = await Promise.allSettled(
      wideScope
        ? [api.get('/dioceses').then(({ data }) => setDioceses(Array.isArray(data) ? data : []))]
        : [
            api.get('/parishes').then(({ data }) => setParishes(Array.isArray(data) ? data : [])),
            api.get('/communities').then(({ data }) => setCommunities(Array.isArray(data) ? data : [])),
            api.get('/pastorals/community').then(({ data }) => setPastorals(mapPastorals(data))),
          ],
    );
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) {
      notify.error(getErrorMessage(failure.reason, 'Não foi possível carregar as comunidades e pastorais do formulário'));
    }
  };

  const fetchData = async () => {
    const isLatest = latestUsers();
    try {
      const { data } = await api.get<User[] | PagedResponse<User>>('/users', {
        params: { page: currentPage, pageSize: itemsPerPage, ...userQueryParams() },
      });
      if (!isLatest()) return;
      if (isPagedResponse<User>(data)) {
        setServerPaged(true);
        setUsers(data.items);
        setTotalUsers(data.total);
        // A página aberta deixou de existir (ex.: excluiu o último da página)
        const lastPage = Math.max(1, Math.ceil(data.total / itemsPerPage));
        if (currentPage > lastPage) setCurrentPage(lastPage);
      } else {
        setServerPaged(false);
        setUsers(Array.isArray(data) ? data : []);
      }
      setLoadError(null);
    } catch (error) {
      if (!isLatest()) return;
      const message = getErrorMessage(error, 'Não foi possível carregar os usuários');
      setLoadError(message);
      notify.error(message);
    } finally {
      if (isLatest()) setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (formData.role === 'COMMUNITY_COORDINATOR' && formData.communityIds.length === 0) {
      notify.warning('Selecione pelo menos uma comunidade para o Coordenador de Comunidade');
      // Além do aviso, o foco vai para a lista que falta marcar
      document.querySelector<HTMLInputElement>('#usuario-comunidades input')?.focus();
      return;
    }

    if (formData.role === 'PASTORAL_COORDINATOR' && formData.pastoralIds.length === 0) {
      notify.warning('Selecione pelo menos uma pastoral para o Coordenador de Pastoral');
      document.querySelector<HTMLInputElement>('#usuario-pastorais input')?.focus();
      return;
    }

    // Trava de envio: clique duplo (ou Enter + clique) não cria a conta duas vezes
    await salvarUsuario.run(async () => {
      try {
        const token = localStorage.getItem('token');
        
        // Preparar dados para envio
        const dataToSend: any = {
          name: formData.name,
          // +55DDNÚMERO: o login pelo celular procura o número nesse formato. Na
          // edição, campo intocado não é enviado (telefone gravado fica intacto).
          phone: editingUser
            ? phoneForApiOnEdit(formData.phone, editingUser.phone)
            : phoneForApi(formData.phone),
          role: formData.role,
          // Cargo eclesiástico: valor selecionado ou null para limpar
          clergyTitle: formData.clergyTitle || null,
        };

        // Conta que entra pelo celular abre a edição com o e-mail vazio: sem e-mail
        // digitado, o campo não vai (a API mantém o e-mail técnico que exige)
        if (!editingUser || formData.email.trim()) {
          dataToSend.email = formData.email.trim();
        }

        // Adicionar senha apenas se for criação
        if (!editingUser) {
          dataToSend.password = formData.password;
        }

        // Adicionar dioceseId, parishId, communityId baseado no role
        if (['DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR', 'PASTORAL_COORDINATOR'].includes(formData.role)) {
          dataToSend.dioceseId = formData.dioceseId || currentUser?.dioceseId || null;
        }
        
        if (['PARISH_ADMIN', 'COMMUNITY_COORDINATOR', 'PASTORAL_COORDINATOR'].includes(formData.role)) {
          dataToSend.parishId = formData.parishId || currentUser?.parishId || null;
        }
        
        if (formData.role === 'COMMUNITY_COORDINATOR') {
          dataToSend.communityId = formData.communityId || actorScopeCommunityId || null;
          dataToSend.communityIds = formData.communityIds;
        }

        if (formData.role === 'PASTORAL_COORDINATOR') {
          dataToSend.communityId = formData.communityId || actorScopeCommunityId || null;
          dataToSend.pastoralIds = formData.pastoralIds;
        }

        if (shouldShowConsentField) {
          dataToSend.consentGiven = formData.consentGiven;
        }

        if (editingUser) {
          await axios.patch(`${API_URL}/users/${editingUser.id}`, dataToSend, {
            headers: { Authorization: `Bearer ${token}` },
          });
          notify.success('Usuário atualizado com sucesso!');
        } else {
          await axios.post(`${API_URL}/users`, dataToSend, {
            headers: { Authorization: `Bearer ${token}` },
          });
          notify.success('Usuário criado com sucesso!');
        }

        setShowModal(false);
        resetForm();
        fetchData();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar o usuário'));
      }
    });
  };

  const handleEdit = (user: User) => {
    setEditingUser(user);
    setFormData({
      name: user.name,
      email: displayEmail(user.email),
      phone: phoneInputValue(user.phone),
      password: '',
      role: user.role,
      clergyTitle: user.clergyTitle || '',
      dioceseId: user.dioceseId || user.diocese?.id || '',
      parishId: user.parishId || '',
      communityId: user.communityId || user.communities?.[0]?.community.id || '',
      communityIds: user.communities?.map((community) => community.community.id) || [],
      pastoralIds: coordinatedPastoralIdsOf(user),
      // Não sabemos o consentimento atual por aqui (não é exposto pela API de usuários).
      // Fica desmarcado por padrão; marcar concede consentimento, deixar desmarcado nunca o revoga.
      consentGiven: false,
    });
    setShowModal(true);
  };

  const handleDelete = async (user: User) => {
    // A conta é desativada e anonimizada (não some do histórico); o cadastro
    // de membro continua na tela de Membros
    const confirmed = await confirmAction({
      title: `Excluir a conta de ${user.name}?`,
      text:
        'A conta será desativada e os dados de acesso (nome, e-mail, telefone) apagados. ' +
        'O cadastro de membro, se houver, continua em Membros. Não há como desfazer.',
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;

    try {
      await api.delete(`/users/${user.id}`);
      notify.success(`Conta de ${user.name} excluída.`);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir o usuário'));
    }
  };

  const handleToggleActive = async (user: User) => {
    const deactivating = user.isActive;
    const confirmed = await confirmAction(
      deactivating
        ? {
            title: `Desativar ${user.name}?`,
            text: 'A pessoa deixa de conseguir entrar no painel e no app. Os dados ficam guardados e a conta pode ser ativada de novo.',
            confirmLabel: 'Desativar',
            danger: true,
          }
        : {
            title: `Ativar ${user.name}?`,
            text: 'A pessoa volta a conseguir entrar com a senha que já tinha.',
            confirmLabel: 'Ativar',
          },
    );
    if (!confirmed) return;

    try {
      // O backend não tem /activate|/deactivate: o status vai no PATCH /users/:id
      await api.patch(`/users/${user.id}`, { isActive: !user.isActive });
      notify.success(deactivating ? `${user.name} foi desativado(a).` : `${user.name} foi ativado(a).`);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, deactivating ? 'Não foi possível desativar o usuário' : 'Não foi possível ativar o usuário'));
    }
  };

  // Governança de acesso (D4.7): PARISH_ADMIN+ pode redefinir a verificação em duas etapas de quem perdeu o autenticador
  const canResetTwoFactor = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN'].includes(currentUser?.role ?? '');

  const handleResetTwoFactor = async (user: User) => {
    const confirmed = await confirm.action(
      'Redefinir verificação em duas etapas',
      `Remover a verificação em duas etapas de ${user.name}? A pessoa volta a entrar só com a senha e pode ativar a verificação de novo depois.`,
      'Redefinir',
    );
    if (!confirmed) return;

    try {
      const { data } = await api.post<{ reset: boolean; wasEnabled: boolean }>(`/auth/2fa/reset/${user.id}`);
      notify.success(
        data.wasEnabled
          ? `Verificação em duas etapas de ${user.name} redefinida. Avise a pessoa para ativar de novo.`
          : `${user.name} não tinha a verificação em duas etapas ativa — nada a redefinir.`,
      );
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível redefinir a verificação em duas etapas'));
    }
  };

  const resetForm = () => {
    setEditingUser(null);
    setFormData({
      name: '',
      email: '',
      phone: '',
      password: '',
      role: 'FAITHFUL',
      clergyTitle: '',
      dioceseId: '',
      parishId: '',
      communityId: '',
      communityIds: [],
      pastoralIds: [],
      consentGiven: false,
    });
    setPastoralSearch('');
    setCommunitySearch('');
    setShowPassword(false);
  };

  const getRoleLabel = (role: string) => {
    return allRoles.find(r => r.value === role)?.label || role;
  };

  const getRoleShortLabel = (role: string) => ROLE_SHORT_LABELS[role] ?? role;

  // Ordenação
  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  // Seleção múltipla
  const handleSelectAll = () => {
    setSelectedUsers(allOnPageSelected ? [] : paginatedUsers.map((user) => user.id));
  };

  const handleSelectUser = (userId: string) => {
    if (selectedUsers.includes(userId)) {
      setSelectedUsers(selectedUsers.filter(id => id !== userId));
    } else {
      setSelectedUsers([...selectedUsers, userId]);
    }
  };

  // Ações em lote
  const handleBulkDeactivate = async () => {
    if (selectedOnPage.length === 0) return;
    // Só quem o logado pode gerenciar (o backend recusaria os demais com 403);
    // a própria conta nunca entra
    const targets = selectedOnPage.filter((user) => user.isActive && canManageTarget(user));
    if (targets.length === 0) {
      notify.warning('Nenhum dos usuários selecionados pode ser desativado por você.');
      return;
    }
    const skipped = selectedOnPage.length - targets.length;
    const confirmed = await confirmAction({
      title: targets.length === 1 ? `Desativar ${targets[0].name}?` : `Desativar ${targets.length} usuários?`,
      text:
        `${targets.length === 1 ? '' : `Serão desativados: ${namesPreview(targets.map((user) => user.name))}. `}` +
        'Quem for desativado deixa de conseguir entrar; os dados ficam guardados.' +
        (skipped > 0 ? ` ${skipped} selecionado(s) ficam de fora (já inativos ou fora da sua permissão).` : ''),
      confirmLabel: 'Desativar',
      danger: true,
    });
    if (!confirmed) return;

    // Mesma rota real do Ativar/Desativar individual (PATCH /users/:id), um por vez
    const { done, failed } = await runEach(targets, (user) => api.patch(`/users/${user.id}`, { isActive: false }));
    if (done.length > 0) notify.success(`${done.length} usuário(s) desativado(s).`);
    if (failed.length > 0) {
      notify.error(
        `${failed.length} não puderam ser desativados (${namesPreview(failed.map(({ item }) => item.name), 3)}): ` +
          getErrorMessage(failed[0].error, 'tente de novo'),
      );
    }
    // Continuam marcados só os que falharam (para tentar de novo)
    setSelectedUsers(failed.map(({ item }) => item.id));
    fetchData();
  };

  // Exportar CSV
  const handleExportCSV = async () => {
    let rows = filteredAndSortedUsers;
    if (serverPaged) {
      // Todas as contas da busca e dos filtros, não só a página aberta (a API limita a 2.000)
      try {
        const { data } = await api.get<User[]>('/users', { params: userQueryParams(), timeout: 120_000 });
        rows = Array.isArray(data) ? data : [];
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível exportar'));
        return;
      }
      if (rows.length >= 2000) {
        notify.warning('A planilha saiu com o limite de 2.000 contas. Use os filtros para exportar o restante.');
      }
    }
    // Excel pt-BR: ';', BOM UTF-8, datas dd/mm/aaaa e rótulos em português
    downloadCsv(
      'usuarios',
      ['Nome', 'Email', 'Telefone', 'Papel', 'Status', 'Diocese', 'Comunidades', 'Pastorais', 'Criado em'],
      rows.map((user) => [
        user.name,
        displayEmail(user.email),
        formatPhoneDisplay(user.phone),
        getRoleLabel(user.role),
        user.isActive ? 'Ativo' : 'Inativo',
        user.diocese?.name || '',
        user.communities?.map((uc) => uc.community.name).join(', ') || '',
        user.pastorals?.map((pastoral) => pastoral.name).join(', ') || '',
        csvInstantDate(user.createdAt),
      ]),
    );
  };

  // Filtrar e ordenar usuários
  const filteredAndSortedUsers = useMemo(() => {
    // Paginado no servidor: a busca, os filtros e a ordem já vieram aplicados
    if (serverPaged) return users;
    const term = searchTerm.toLowerCase();
    let result = users.filter((user) => {
      // O papel casa pelo nome em português (o que aparece no cartão) e pelo completo do filtro
      const matchesSearch =
        user.name.toLowerCase().includes(term) ||
        displayEmail(user.email).toLowerCase().includes(term) ||
        getRoleShortLabel(user.role).toLowerCase().includes(term) ||
        getRoleLabel(user.role).toLowerCase().includes(term);
      
      const matchesRole = filterRole ? user.role === filterRole : true;
      const matchesStatus = filterStatus 
        ? (filterStatus === 'active' ? user.isActive : !user.isActive)
        : true;
      
      // Filtro por comunidade - verifica se o usuário pertence à comunidade
      let matchesCommunity = true;
      if (filterCommunityId === 'NO_COMMUNITY') {
        // Filtrar usuários sem comunidade
        matchesCommunity = !user.communities || user.communities.length === 0;
      } else if (filterCommunityId) {
        // Filtrar por comunidade específica
        matchesCommunity = user.communities?.some(uc => uc.community.id === filterCommunityId) || false;
      }

      return matchesSearch && matchesRole && matchesStatus && matchesCommunity;
    });

    // Ordenar
    result.sort((a, b) => {
      let comparison = 0;
      switch (sortField) {
        case 'name':
          comparison = a.name.localeCompare(b.name);
          break;
        case 'email':
          comparison = displayEmail(a.email).localeCompare(displayEmail(b.email));
          break;
        case 'role':
          comparison = a.role.localeCompare(b.role);
          break;
        case 'createdAt':
          comparison = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
          break;
      }
      return sortDirection === 'asc' ? comparison : -comparison;
    });

    return result;
  }, [serverPaged, users, searchTerm, filterRole, filterStatus, filterCommunityId, sortField, sortDirection]);

  // Funções auxiliares para filtros ativos
  const hasActiveFilters = searchTerm || filterRole || filterStatus || filterCommunityId;
  
  const clearAllFilters = () => {
    setSearchTerm('');
    setFilterRole('');
    setFilterStatus('');
    setFilterCommunityId('');
    setFilterCommunityName('');
  };

  /**
   * Opções do filtro "comunidade". No escopo amplo, só as comunidades que
   * aparecem nos vínculos dos usuários listados (a lista completa seria o país).
   */
  const filterCommunities = useMemo<Community[]>(() => {
    if (!wideScope) return communities;
    const byId = new Map<string, Community>();
    users.forEach((user) =>
      user.communities?.forEach((link) => {
        if (link.community?.id && !byId.has(link.community.id)) byId.set(link.community.id, link.community);
      }),
    );
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [wideScope, communities, users]);

  const getSelectedCommunityName = () => {
    if (filterCommunityId === 'NO_COMMUNITY') {
      return 'Sem comunidade';
    }
    const community = filterCommunities.find(c => c.id === filterCommunityId);
    if (community) {
      const parish = community.parish ?? parishes.find(p => p.id === community.parishId);
      return parish ? `${parish.name} - ${community.name}` : community.name;
    }
    return filterCommunityName;
  };

  const getSelectedRoleName = () => {
    const role = allRoles.find(r => r.value === filterRole);
    return role ? role.label : '';
  };

  // Paginação
  const totalCount = serverPaged ? totalUsers : filteredAndSortedUsers.length;
  const totalPages = Math.ceil(totalCount / itemsPerPage);
  const paginatedUsers = useMemo(() => {
    if (serverPaged) return users;
    const start = (currentPage - 1) * itemsPerPage;
    return filteredAndSortedUsers.slice(start, start + itemsPerPage);
  }, [serverPaged, users, filteredAndSortedUsers, currentPage, itemsPerPage]);

  // Seleção em lote: só conta quem está na página aberta
  const selectedOnPage = paginatedUsers.filter((user) => selectedUsers.includes(user.id));
  const allOnPageSelected = paginatedUsers.length > 0 && selectedOnPage.length === paginatedUsers.length;
  const showLoadError = !!loadError && users.length === 0;

  const canInvite = invitableRoles(currentUser as any).length > 0;
  const communityNameById = Object.fromEntries(communities.map((community) => [community.id, community.name]));

  // Formulário "Criar com senha"/"Editar": alterações não salvas (o fundo não fecha; Esc pergunta)
  const [formBaseline, setFormBaseline] = useState<string | null>(null);
  useEffect(() => {
    setFormBaseline(showModal ? JSON.stringify(formData) : null);
    // Só o retrato do formulário no momento em que o modal abre
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showModal]);
  const formDirty = formBaseline !== null && JSON.stringify(formData) !== formBaseline;
  const closeUserModal = () => {
    setShowModal(false);
    resetForm();
  };
  const userDialog = useDialog({ open: showModal, onClose: closeUserModal, isDirty: formDirty });
  const salvarUsuario = useSubmitLock();
  // Conta que entra só pelo celular (e-mail técnico): o e-mail fica opcional na edição
  const editingPhoneOnly = !!editingUser && !displayEmail(editingUser.email);

  if (loading) return <div className="loading">Carregando...</div>;

  if (!canManageUsers) {
    return (
      <div className="access-denied">
        <h2>Acesso negado</h2>
        <p>Você não tem permissão para acessar esta página.</p>
      </div>
    );
  }

  return (
    <div className="users-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="usuarios" /> Usuários</h1>
        <div className="header-actions">
          {/* Ação principal primeiro: no celular ela ocupa a primeira linha inteira */}
          {canInvite && (
            <button className="btn-primary" onClick={() => setShowInvite(true)}>
              + Convidar
            </button>
          )}
          <button className="btn-export" onClick={() => void handleExportCSV()} title="Exportar CSV">
            Exportar
          </button>
          <button
            className="btn-export"
            onClick={() => setShowModal(true)}
            title="Opção avançada: você define a senha e a repassa à pessoa"
          >
            Criar com senha
          </button>
        </div>
      </div>

      {/* Usuários | Convites (C2) */}
      <div className="module-tabs" role="tablist" aria-label="Usuários e convites">
        <button
          type="button"
          role="tab"
          id="users-tab-users"
          aria-selected={activeTab === 'users'}
          aria-controls="users-panel-users"
          className={`tab-btn${activeTab === 'users' ? ' active' : ''}`}
          onClick={() => setActiveTab('users')}
        >
          Usuários
        </button>
        <button
          type="button"
          role="tab"
          id="users-tab-invites"
          aria-selected={activeTab === 'invites'}
          aria-controls="users-panel-invites"
          className={`tab-btn${activeTab === 'invites' ? ' active' : ''}`}
          onClick={() => setActiveTab('invites')}
        >
          Convites
        </button>
      </div>

      {activeTab === 'invites' && (
        <div role="tabpanel" id="users-panel-invites" aria-labelledby="users-tab-invites">
          <InvitesPanel
            parishId={wideScope ? undefined : currentUser?.parishId}
            communityId={currentUser?.role === 'COMMUNITY_COORDINATOR' ? actorScopeCommunityId : undefined}
            refreshKey={inviteRefresh}
            communityNames={communityNameById}
          />
        </div>
      )}

      {showInvite && (
        <InviteModal
          onClose={() => setShowInvite(false)}
          onCreated={() => setInviteRefresh((value) => value + 1)}
        />
      )}

      {activeTab === 'users' && (
      <div role="tabpanel" id="users-panel-users" aria-labelledby="users-tab-users">

      {/* Filtros e Controles */}
      <div className="filters-section">
        <div className="filters-row">
          <input
            type="text"
            placeholder={serverPaged ? 'Buscar por nome, e-mail ou celular...' : 'Buscar por nome, e-mail ou papel...'}
            aria-label={serverPaged ? 'Buscar por nome, e-mail ou celular' : 'Buscar por nome, e-mail ou papel'}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="search-input"
          />
          {wideScope && serverPaged ? (
            // Escopo amplo: a página aberta não tem todas as comunidades — busca no servidor
            <>
              <CommunitySearchSelect
                value={filterCommunityId === 'NO_COMMUNITY' ? '' : filterCommunityId}
                onChange={(id, community) => {
                  setFilterCommunityId(id);
                  setFilterCommunityName(community?.name ?? '');
                }}
                placeholder="Todas as comunidades"
                allOption
                searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                ariaLabel="Filtrar por comunidade"
                selectedLabel={filterCommunityName || undefined}
              />
              <label className="users-no-community">
                <input
                  type="checkbox"
                  checked={filterCommunityId === 'NO_COMMUNITY'}
                  onChange={(e) => {
                    setFilterCommunityId(e.target.checked ? 'NO_COMMUNITY' : '');
                    setFilterCommunityName('');
                  }}
                />
                Sem comunidade
              </label>
            </>
          ) : (
            <select
              value={filterCommunityId}
              onChange={(e) => setFilterCommunityId(e.target.value)}
              className="filter-select"
              aria-label="Filtrar por comunidade"
            >
              <option value="">Todas as comunidades</option>
              <option value="NO_COMMUNITY">Sem comunidade</option>
              {filterCommunities.map((community) => {
                const parish = community.parish ?? parishes.find(p => p.id === community.parishId);
                return (
                  <option key={community.id} value={community.id}>
                    {parish ? `${parish.name} - ${community.name}` : community.name}
                  </option>
                );
              })}
            </select>
          )}
          <select
            value={filterRole}
            onChange={(e) => setFilterRole(e.target.value)}
            className="filter-select"
            aria-label="Filtrar por papel"
          >
            <option value="">Todos os papéis</option>
            {allRoles.map((role) => (
              <option key={role.value} value={role.value}>
                {role.label}
              </option>
            ))}
          </select>
          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="filter-select"
            aria-label="Filtrar por situação"
          >
            <option value="">Todas as situações</option>
            <option value="active">Ativos</option>
            <option value="inactive">Inativos</option>
          </select>
        </div>

        <div className="view-controls">
          <div className="view-toggle">
            <button
              className={`toggle-btn ${viewMode === 'cards' ? 'active' : ''}`}
              aria-pressed={viewMode === 'cards'}
              onClick={() => setViewMode('cards')}
              title="Ver em cartões"
            >
              Cartões
            </button>
            <button
              className={`toggle-btn ${viewMode === 'table' ? 'active' : ''}`}
              aria-pressed={viewMode === 'table'}
              onClick={() => setViewMode('table')}
              title="Ver em tabela"
            >
              Tabela
            </button>
          </div>
          
          {viewMode === 'table' && (
            <div className="items-per-page">
              <label htmlFor="usuarios-por-pagina">Itens por página:</label>
              <select
                id="usuarios-por-pagina"
                value={itemsPerPage}
                onChange={(e) => {
                  setItemsPerPage(Number(e.target.value));
                  setCurrentPage(1);
                }}
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Banner de Filtros Ativos */}
      {hasActiveFilters && (
        <div className="active-filters-banner">
          <div className="active-filters-info">
            <span className="filter-count">
              {totalCount} usuário{totalCount !== 1 ? 's' : ''} encontrado{totalCount !== 1 ? 's' : ''}
            </span>
            <div className="active-filter-tags">
              {filterCommunityId && (
                <span className="filter-tag">
                  Comunidade: {getSelectedCommunityName()}
                  <button
                    aria-label="Remover filtro de comunidade"
                    onClick={() => {
                      setFilterCommunityId('');
                      setFilterCommunityName('');
                    }}
                    className="remove-filter"
                  >
                    x
                  </button>
                </span>
              )}
              {filterRole && (
                <span className="filter-tag">
                  Papel: {getSelectedRoleName()}
                  <button aria-label="Remover filtro de papel" onClick={() => setFilterRole('')} className="remove-filter">x</button>
                </span>
              )}
              {filterStatus && (
                <span className="filter-tag">
                  Situação: {filterStatus === 'active' ? 'Ativos' : 'Inativos'}
                  <button aria-label="Remover filtro de situação" onClick={() => setFilterStatus('')} className="remove-filter">x</button>
                </span>
              )}
              {searchTerm && (
                <span className="filter-tag">
                  Busca: "{searchTerm}"
                  <button aria-label="Limpar busca" onClick={() => setSearchTerm('')} className="remove-filter">x</button>
                </span>
              )}
            </div>
          </div>
          <button onClick={clearAllFilters} className="btn-clear-filters">
            Limpar todos
          </button>
        </div>
      )}

      {/* Ações em lote: só na tabela (a única visão com caixas de seleção) */}
      {viewMode === 'table' && selectedOnPage.length > 0 && (
        <div className="bulk-actions">
          <span>{selectedOnPage.length} usuário(s) selecionado(s)</span>
          <button className="btn-bulk-deactivate" onClick={handleBulkDeactivate}>
            Desativar selecionados
          </button>
          <button className="btn-bulk-clear" onClick={() => setSelectedUsers([])}>
            Limpar seleção
          </button>
        </div>
      )}

      {showLoadError && <ErrorState message={loadError ?? undefined} onRetry={() => void fetchData()} />}

      {/* Contagem de resultados */}
      {!showLoadError && (
        <div className="results-info">
          Mostrando {paginatedUsers.length} de {totalCount} usuário(s)
        </div>
      )}

      {/* Visualização em Cards */}
      {viewMode === 'cards' && !showLoadError && (
        <div className="users-grid">
          {paginatedUsers.length === 0 ? (
            <p className="no-results">Nenhum usuário encontrado.</p>
          ) : (
            paginatedUsers.map((user) => (
              <div key={user.id} className="entity-card">
                <div className="entity-card-header">
                  <div className="entity-monogram" style={{ background: avatarColor(user.name) }}>
                    {initials(user.name)}
                  </div>
                  <div className="entity-heading">
                    <h3 className="entity-title">{user.name}</h3>
                    <div className="entity-chips">
                      <span className="entity-chip soft-blue">{getRoleShortLabel(user.role)}</span>
                      <span className={`status-badge ${user.isActive ? 'green' : 'gray'}`}>
                        {user.isActive ? 'Ativo' : 'Inativo'}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="entity-card-body">
                  <div className="entity-field">
                    <span className="entity-field-label">E-mail</span>
                    <span className="entity-field-value">{displayEmail(user.email) || NO_EMAIL_LABEL}</span>
                  </div>
                  {user.phone && (
                    <div className="entity-field">
                      <span className="entity-field-label">Telefone</span>
                      <span className="entity-field-value">{formatPhoneDisplay(user.phone)}</span>
                    </div>
                  )}
                  {user.diocese && (
                    <div className="entity-field">
                      <span className="entity-field-label">Diocese</span>
                      <span className="entity-field-value">{user.diocese.name}</span>
                    </div>
                  )}
                  {user.communities && user.communities.length > 0 && (
                    <div className="entity-field">
                      <span className="entity-field-label">Comunidades</span>
                      <span className="entity-field-value">{user.communities.map(uc => uc.community.name).join(', ')}</span>
                    </div>
                  )}
                  {user.pastorals && user.pastorals.length > 0 && (
                    <div className="entity-field">
                      <span className="entity-field-label">Pastorais</span>
                      <span className="entity-field-value">{user.pastorals.map((pastoral) => pastoral.name).join(', ')}</span>
                    </div>
                  )}
                </div>
                {/* Ações só para quem o logado pode gerenciar (papel abaixo e no escopo) */}
                {canManageTarget(user) && (
                  <div className="entity-card-footer">
                    <button className="entity-btn primary" onClick={() => handleEdit(user)}>
                      Editar
                    </button>
                    <button className="entity-btn accent" onClick={() => handleToggleActive(user)}>
                      {user.isActive ? 'Desativar' : 'Ativar'}
                    </button>
                    {/* Nunca na própria linha (o reset derruba a sessão aberta) */}
                    {canIssueTempPassword(currentUser, user) && (
                      <button
                        className="entity-btn"
                        onClick={() => setTempPasswordTarget(user)}
                        title="Gerar uma senha provisória (a pessoa troca no primeiro acesso)"
                      >
                        Gerar senha provisória
                      </button>
                    )}
                    {canResetTwoFactor && !isHolderPeerTarget(currentUser, user) && (
                      <button
                        className="entity-btn"
                        onClick={() => handleResetTwoFactor(user)}
                        title="Remover a verificação em duas etapas deste usuário"
                      >
                        Redefinir verificação em duas etapas
                      </button>
                    )}
                    <button className="entity-btn danger" onClick={() => handleDelete(user)}>
                      Excluir
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Visualização em Tabela */}
      {viewMode === 'table' && !showLoadError && (
        <div className="table-container entity-table">
          <table className="data-table">
            <thead>
              <tr>
                <th className="checkbox-col">
                  <input
                    type="checkbox"
                    aria-label="Selecionar todos os usuários da página"
                    checked={allOnPageSelected}
                    onChange={handleSelectAll}
                  />
                </th>
                <th className="sortable" onClick={() => handleSort('name')}>
                  Nome {sortField === 'name' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th className="sortable" onClick={() => handleSort('email')}>
                  E-mail {sortField === 'email' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th>Telefone</th>
                <th className="sortable" onClick={() => handleSort('role')}>
                  Papel {sortField === 'role' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th>Situação</th>
                <th>Pastorais</th>
                <th>Diocese</th>
                <th className="sortable" onClick={() => handleSort('createdAt')}>
                  Criado em {sortField === 'createdAt' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {paginatedUsers.length === 0 ? (
                <tr>
                  <td colSpan={10} className="no-results-cell">Nenhum usuário encontrado.</td>
                </tr>
              ) : (
                paginatedUsers.map((user) => (
                  <tr key={user.id} className={selectedUsers.includes(user.id) ? 'selected' : ''}>
                    <td className="checkbox-col">
                      <input
                        type="checkbox"
                        aria-label={`Selecionar ${user.name}`}
                        checked={selectedUsers.includes(user.id)}
                        onChange={() => handleSelectUser(user.id)}
                      />
                    </td>
                    <td className="name-cell">
                      <strong>{user.name}</strong>
                    </td>
                    <td>{displayEmail(user.email) || NO_EMAIL_LABEL}</td>
                    <td>{formatPhoneDisplay(user.phone) || '-'}</td>
                    <td>
                      <span className="entity-chip soft-blue">{getRoleShortLabel(user.role)}</span>
                    </td>
                    <td>
                      <span className={`status-badge ${user.isActive ? 'green' : 'gray'}`}>
                        {user.isActive ? 'Ativo' : 'Inativo'}
                      </span>
                    </td>
                    <td>{user.pastorals?.map((pastoral) => pastoral.name).join(', ') || '-'}</td>
                    <td>{user.diocese?.name || '-'}</td>
                    <td>{new Date(user.createdAt).toLocaleDateString('pt-BR')}</td>
                    <td className="actions-cell">
                      {canManageTarget(user) ? (
                        <>
                          <button
                            className="entity-icon-btn"
                            onClick={() => handleEdit(user)}
                            title="Editar"
                            aria-label={`Editar ${user.name}`}
                          >
                            ✏️
                          </button>
                          <button
                            className="entity-icon-btn"
                            onClick={() => handleToggleActive(user)}
                            title={user.isActive ? 'Desativar' : 'Ativar'}
                            aria-label={`${user.isActive ? 'Desativar' : 'Ativar'} ${user.name}`}
                          >
                            {user.isActive ? '🚫' : '✅'}
                          </button>
                          {canIssueTempPassword(currentUser, user) && (
                            <button
                              className="entity-icon-btn"
                              onClick={() => setTempPasswordTarget(user)}
                              title="Gerar senha provisória"
                              aria-label={`Gerar senha provisória para ${user.name}`}
                            >
                              🔑
                            </button>
                          )}
                          {canResetTwoFactor && !isHolderPeerTarget(currentUser, user) && (
                            <button
                              className="entity-icon-btn"
                              onClick={() => handleResetTwoFactor(user)}
                              title="Redefinir verificação em duas etapas"
                              aria-label={`Redefinir a verificação em duas etapas de ${user.name}`}
                            >
                              🔐
                            </button>
                          )}
                          <button
                            className="entity-icon-btn danger"
                            onClick={() => handleDelete(user)}
                            title="Excluir"
                            aria-label={`Excluir ${user.name}`}
                          >
                            🗑️
                          </button>
                        </>
                      ) : (
                        <span title="Papel igual ou acima do seu, ou fora das comunidades que você administra">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Paginação */}
      {totalPages > 1 && !showLoadError && (
        <div className="pagination">
          <button aria-label="Primeira página"
            className="pagination-btn"
            disabled={currentPage === 1}
            onClick={() => setCurrentPage(1)}
          >
            «
          </button>
          <button aria-label="Página anterior"
            className="pagination-btn"
            disabled={currentPage === 1}
            onClick={() => setCurrentPage(currentPage - 1)}
          >
            ‹
          </button>
          
          <span className="pagination-info">
            Página {currentPage} de {totalPages}
          </span>
          
          <button aria-label="Próxima página"
            className="pagination-btn"
            disabled={currentPage >= totalPages}
            onClick={() => setCurrentPage(currentPage + 1)}
          >
            ›
          </button>
          <button aria-label="Última página"
            className="pagination-btn"
            disabled={currentPage >= totalPages}
            onClick={() => setCurrentPage(totalPages)}
          >
            »
          </button>
        </div>
      )}

      </div>
      )}

      {tempPasswordTarget && (
        <TempPasswordModal
          userId={tempPasswordTarget.id}
          userName={tempPasswordTarget.name}
          phone={tempPasswordTarget.phone}
          onClose={() => setTempPasswordTarget(null)}
        />
      )}

      {showModal && (
        <div className="modal-overlay" {...userDialog.overlayProps}>
          <div className="modal-content" {...userDialog.dialogProps}>
            <ModalCloseButton onClick={closeUserModal} />
            <h2 {...userDialog.titleProps}>{editingUser ? 'Editar usuário' : 'Criar usuário com senha'}</h2>
            {!editingUser && canInvite && (
              <p style={{ margin: '0 0 1rem', fontSize: '0.88rem', color: '#52606d', lineHeight: 1.45 }}>
                Opção avançada: você define a senha e a repassa à pessoa.{' '}
                <button
                  type="button"
                  className="btn-link"
                  style={{ background: 'none', border: 'none', color: '#075aa9', padding: 0, cursor: 'pointer', textDecoration: 'underline', font: 'inherit' }}
                  onClick={() => {
                    setShowModal(false);
                    resetForm();
                    setShowInvite(true);
                  }}
                >
                  Prefira convidar por link
                </button>{' '}
                — a pessoa cria a própria senha.
              </p>
            )}
            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label htmlFor="usuario-nome">Nome *</label>
                <input
                  id="usuario-nome"
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="usuario-email">{editingPhoneOnly ? 'E-mail' : 'E-mail *'}</label>
                <input
                  id="usuario-email"
                  type="email"
                  required={!editingPhoneOnly}
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  aria-describedby={editingPhoneOnly ? 'usuario-email-dica' : undefined}
                />
                {editingPhoneOnly && (
                  <small id="usuario-email-dica" style={{ color: 'var(--parish-text-muted)', fontSize: '0.8rem' }}>
                    Esta conta entra pelo celular. Preencha só se a pessoa quiser entrar também pelo e-mail.
                  </small>
                )}
              </div>

              {!editingUser && (
                <div className="form-group">
                  <label htmlFor="usuario-senha">Senha *</label>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      id="usuario-senha"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      aria-describedby="usuario-senha-dica"
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                      style={{ flex: 1 }}
                    />
                    <button
                      type="button"
                      className="btn-cancel"
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((value) => !value)}
                    >
                      {showPassword ? 'Ocultar' : 'Mostrar'}
                    </button>
                  </div>
                  <small id="usuario-senha-dica" style={{ color: 'var(--parish-text-muted)', fontSize: '0.8rem' }}>
                    Mínimo de 8 caracteres.
                  </small>
                </div>
              )}

              <div className="form-group">
                <label htmlFor="usuario-celular">Celular</label>
                <input
                  id="usuario-celular"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="(00) 90000-0000"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: maskBrPhone(e.target.value) })}
                />
                <small style={{ color: 'var(--parish-text-muted)', fontSize: '0.8rem' }}>
                  Com DDD. A pessoa também pode entrar no app digitando este celular.
                </small>
              </div>

              <div className="form-group">
                <label htmlFor="usuario-funcao">Papel *</label>
                <select
                  id="usuario-funcao"
                  required
                  value={formData.role}
                  onChange={(e) => {
                    setFormData({
                      ...formData,
                      role: e.target.value,
                      dioceseId: '',
                      parishId: '',
                      communityId: '',
                      communityIds: [],
                      pastoralIds: [],
                    });
                    setPastoralSearch('');
                    setCommunitySearch('');
                  }}
                >
                  <option value="">Selecione um papel</option>
                  {availableRoles.map((role) => (
                    <option key={role.value} value={role.value}>
                      {role.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="usuario-cargo">Cargo eclesiástico</label>
                <select
                  id="usuario-cargo"
                  value={formData.clergyTitle}
                  onChange={(e) => setFormData({ ...formData, clergyTitle: e.target.value as typeof formData.clergyTitle })}
                >
                  <option value="">Nenhum (leigo / não ordenado)</option>
                  <option value="BISHOP">Bispo</option>
                  <option value="PRIEST">Padre (pároco ou vigário)</option>
                  <option value="DEACON">Diácono</option>
                </select>
                <small style={{ color: 'var(--parish-text-muted)', fontSize: '0.8rem' }}>
                  Define o título das mensagens do clero (ex.: "Palavra do Bispo").
                </small>
              </div>

              {shouldShowDioceseField && (
                <div className="form-group">
                  <label htmlFor="usuario-diocese">Diocese *</label>
                  <select
                    id="usuario-diocese"
                    required
                    value={formData.dioceseId}
                    onChange={(e) => {
                      setFormData({
                        ...formData,
                        dioceseId: e.target.value,
                        parishId: '',
                        communityId: '',
                        communityIds: [],
                        pastoralIds: [],
                      });
                    }}
                  >
                    <option value="">Selecione uma diocese</option>
                    {availableDioceses.map((diocese) => (
                      <option key={diocese.id} value={diocese.id}>
                        {diocese.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {shouldShowParishField && formData.dioceseId && (
                <div className="form-group">
                  <label htmlFor="usuario-paroquia">Paróquia *</label>
                  <select
                    id="usuario-paroquia"
                    required
                    value={formData.parishId}
                    onChange={(e) => {
                      setFormData({
                        ...formData,
                        parishId: e.target.value,
                        communityId: '',
                        communityIds: [],
                        pastoralIds: [],
                      });
                    }}
                  >
                    <option value="">Selecione uma paróquia</option>
                    {availableParishes.map((parish) => (
                      <option key={parish.id} value={parish.id}>
                        {parish.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {shouldShowCommunityField && (formData.parishId || currentUser?.parishId) && (
                <div className="form-group">
                  <label htmlFor="usuario-comunidade">Comunidade *</label>
                  <select
                    id="usuario-comunidade"
                    required
                    value={formData.communityId}
                    onChange={(e) =>
                      setFormData({ ...formData, communityId: e.target.value, pastoralIds: [] })
                    }
                  >
                    <option value="">Selecione uma comunidade</option>
                    {availableCommunities.map((community) => (
                      <option key={community.id} value={community.id}>
                        {community.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {shouldShowPastoralField && (availablePastorals.length > 0 || actorScopeCommunityId) && (
                <div className="form-group">
                  <label id="usuario-pastorais-rotulo">Pastoral(is) Vinculada(s) *</label>
                  {availablePastorals.length === 0 ? (
                    <p className="checklist-empty">Selecione a comunidade para listar as pastorais</p>
                  ) : (
                    <>
                      {availablePastorals.length > 6 && (
                        <input
                          type="text"
                          className="checklist-search"
                          placeholder={`Buscar entre ${availablePastorals.length} pastorais...`}
                          aria-label="Buscar pastoral"
                          value={pastoralSearch}
                          onChange={(e) => setPastoralSearch(e.target.value)}
                        />
                      )}
                      <div
                        id="usuario-pastorais"
                        className="checklist-box"
                        role="group"
                        aria-labelledby="usuario-pastorais-rotulo"
                        aria-describedby={formData.pastoralIds.length === 0 ? 'usuario-pastorais-erro' : undefined}
                      >
                        {filteredAvailablePastorals.length === 0 ? (
                          <p className="checklist-empty">Nenhuma pastoral encontrada para "{pastoralSearch}"</p>
                        ) : (
                          filteredAvailablePastorals.map((pastoral) => (
                            <label key={pastoral.id} className="checklist-item">
                              <input
                                type="checkbox"
                                checked={formData.pastoralIds.includes(pastoral.id)}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setFormData({
                                      ...formData,
                                      pastoralIds: [...formData.pastoralIds, pastoral.id],
                                      communityId: formData.communityId || pastoral.communityId,
                                    });
                                  } else {
                                    setFormData({
                                      ...formData,
                                      pastoralIds: formData.pastoralIds.filter((id) => id !== pastoral.id),
                                    });
                                  }
                                }}
                              />
                              <span>{pastoral.name}</span>
                            </label>
                          ))
                        )}
                      </div>
                    </>
                  )}
                  {formData.pastoralIds.length === 0 ? (
                    <small id="usuario-pastorais-erro" className="ui-field-error">Selecione pelo menos uma pastoral</small>
                  ) : (
                    <small className="checklist-count">{formData.pastoralIds.length} pastoral(is) selecionada(s)</small>
                  )}
                </div>
              )}

              {formData.role === 'COMMUNITY_COORDINATOR' && (formData.parishId || currentUser?.parishId) && (
                <div className="form-group">
                  <label id="usuario-comunidades-rotulo">Comunidade(s) Vinculada(s) *</label>
                  {availableCommunities.length === 0 ? (
                    <p className="checklist-empty">Nenhuma comunidade disponível</p>
                  ) : (
                    <>
                      {availableCommunities.length > 6 && (
                        <input
                          type="text"
                          className="checklist-search"
                          placeholder={`Buscar entre ${availableCommunities.length} comunidades...`}
                          aria-label="Buscar comunidade"
                          value={communitySearch}
                          onChange={(e) => setCommunitySearch(e.target.value)}
                        />
                      )}
                      <div
                        id="usuario-comunidades"
                        className="checklist-box"
                        role="group"
                        aria-labelledby="usuario-comunidades-rotulo"
                        aria-describedby={formData.communityIds.length === 0 ? 'usuario-comunidades-erro' : undefined}
                      >
                        {filteredAvailableCommunities.length === 0 ? (
                          <p className="checklist-empty">Nenhuma comunidade encontrada para "{communitySearch}"</p>
                        ) : (
                          filteredAvailableCommunities.map((community) => (
                            <label key={community.id} className="checklist-item">
                              <input
                                type="checkbox"
                                checked={formData.communityIds.includes(community.id)}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setFormData({ ...formData, communityIds: [...formData.communityIds, community.id] });
                                  } else {
                                    setFormData({ ...formData, communityIds: formData.communityIds.filter(id => id !== community.id) });
                                  }
                                }}
                              />
                              <span>{community.name}</span>
                            </label>
                          ))
                        )}
                      </div>
                    </>
                  )}
                  {formData.communityIds.length === 0 ? (
                    <small id="usuario-comunidades-erro" className="ui-field-error">Selecione pelo menos uma comunidade</small>
                  ) : (
                    <small className="checklist-count">{formData.communityIds.length} comunidade(s) selecionada(s)</small>
                  )}
                </div>
              )}

              {shouldShowConsentField && (
                <div className="form-group">
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '10px',
                      cursor: 'pointer',
                      fontWeight: 'normal',
                      marginBottom: 0,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={formData.consentGiven}
                      onChange={(e) => setFormData({ ...formData, consentGiven: e.target.checked })}
                      style={{ marginTop: '2px', width: '16px', height: '16px', flexShrink: 0 }}
                    />
                    <span style={{ fontSize: '0.85rem', color: '#666', lineHeight: 1.4 }}>
                      Confirmo que este usuário consentiu com o tratamento de dados pessoais (LGPD).
                      {editingUser && ' Deixar desmarcado não revoga um consentimento já concedido.'}
                    </span>
                  </label>
                </div>
              )}

              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeUserModal}>
                  Cancelar
                </button>
                <SubmitButton className="btn-submit" busy={salvarUsuario.busy}>
                  {editingUser ? 'Salvar' : 'Cadastrar'}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default UsersPage;
