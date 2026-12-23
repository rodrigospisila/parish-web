import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import TitleIcon from '../components/TitleIcon';
import axios from 'axios';
import { notify, confirm } from '../services/notification.service';
import SacramentsModal from '../components/SacramentsModal';
import SaintAvatar, { avatarColor, initials } from '../components/SaintAvatar';
import SearchSelect from '../components/SearchSelect';
import { DateInput } from '../components/DateInput';
import { usePatronSaints } from '../components/PatronSaintsManager';
import { useAuth } from '../contexts/AuthContext';
import TempPasswordModal from '../components/TempPasswordModal';
import api, { getErrorMessage } from '../services/api';
import { civilDateInputValue, civilDateParts, civilDateToIso, formatBirthDate, isYearlessBirthDate } from '../utils/dateFormat';
import { formatCpf, isValidCpf } from '../components/import/importSchema';
import { formatPhoneDisplay, maskBrPhone, phoneForApi, phoneForApiOnEdit, phoneInputValue } from '../utils/phone';
import { canIssueTempPassword, USER_MANAGER_ROLES } from '../utils/userManagement';
import {
  csvInstantDate,
  downloadCsv,
  enumLabel,
  GENDER_CSV,
  MARITAL_STATUS_CSV,
  MEMBER_STATUS_CSV,
  MEMBER_TYPE_CSV,
} from '../utils/csvExport';
import { isPagedResponse, useDebouncedValue } from '../utils/useDebouncedValue';
import InviteModal, { type InvitePreset } from '../components/team/InviteModal';
import QuickMemberModal from '../components/team/QuickMemberModal';
import DeletedMembersPanel from '../components/team/DeletedMembersPanel';
import MemberPickerSelect from '../components/team/MemberPickerSelect';
import { dayMonth, invitableRoles } from '../components/team/teamApi';
import '../components/team/team.css';
import './MembersPage.css';
import { usePlanEntitlements } from '../hooks/usePlanEntitlements';
import { planFeaturePath } from '../services/planErrors';
import {
  CommunitySearchSelect,
  confirmAction,
  EmptyState,
  ErrorState,
  runEach,
  saveBlob,
  SubmitButton,
  useDialog,
  useSubmitLock,
} from '../components/ui';

const API_URL = import.meta.env.VITE_API_URL;

interface Community {
  id: string;
  name: string;
  city?: string;
  state?: string;
  parish?: { id: string; name: string };
  /** Coordenador leigo pode registrar sacramentos (GET /communities devolve o campo) */
  laySacramentRecords?: boolean;
}

interface Member {
  id: string;
  fullName: string;
  cpf?: string;
  rg?: string;
  gender?: 'MALE' | 'FEMALE' | 'OTHER';
  birthDate?: string;
  maritalStatus?: 'SINGLE' | 'MARRIED' | 'DIVORCED' | 'WIDOWED' | 'COMMON_LAW_MARRIAGE';
  occupation?: string;
  notes?: string;
  email?: string;
  phone?: string;
  zipCode?: string;
  street?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  fatherName?: string;
  motherName?: string;
  spouseId?: string;
  spouse?: { id: string; fullName: string };
  responsibleId?: string;
  responsible?: { id: string; fullName: string };
  photoUrl?: string;
  /** Conta de acesso ligada ao cadastro (null quando não há conta ou foi anonimizado) */
  userId?: string | null;
  /** Situação de acesso ao app (lista paginada do servidor novo — Onda 1, C5) */
  access?: { state: 'NONE' | 'INVITED' | 'ACTIVE'; invitedAt?: string | null } | null;
  memberType?: MemberType;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  emergencyContactRelation?: string;
  status: MemberStatus;
  community: Community;
  communityLinks?: {
    id: string;
    communityId: string;
    isPrimary: boolean;
    community: { id: string; name: string };
  }[];
  /** A pessoa revogou o consentimento de tratamento do cadastro (LGPD) — quando a API informa */
  consentRevoked?: boolean;
  /** Sem autorização de uso de imagem — quando a API informa */
  imageUseDenied?: boolean;
  createdAt: string;
}

/** Linha do GET /members/export (CSV): só as colunas da planilha */
type MemberExportRow = Pick<
  Member,
  'id' | 'fullName' | 'cpf' | 'birthDate' | 'gender' | 'maritalStatus' | 'email' | 'phone' | 'status' | 'memberType' | 'city' | 'state' | 'createdAt'
> & { community?: { id: string; name: string } | null };

const DELETE_MEMBER_TEXT =
  'O cadastro sai das listas, mas os dados pessoais continuam guardados e ele pode ser restaurado em Membros › Excluídos. ' +
  'A pessoa também deixa as pastorais, as comunidades secundárias e as escalas futuras (a restauração não as devolve). ' +
  'Se ela pediu para apagar os dados (LGPD), use "Anonimizar" na ficha do membro.';

/** Nomes para a confirmação em lote: os primeiros e "e mais N" */
const namesPreview = (names: string[], max = 5): string =>
  names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} e mais ${names.length - max}`;

/** Palavra que libera o botão de anonimizar (confirmação forte: não tem volta) */
const ANONYMIZE_WORD = 'ANONIMIZAR';

type MemberStatus =
  | 'ACTIVE'
  | 'INACTIVE'
  | 'DECEASED'
  | 'ANONYMIZED'
  | 'AWAY'
  | 'IN_FORMATION'
  | 'TRANSFERRED'
  | 'DISENGAGED';

type MemberType =
  | 'MEMBER'
  | 'AGENT'
  | 'COORDINATOR'
  | 'CATECHIST'
  | 'MINISTER'
  | 'VOLUNTEER'
  | 'FAMILY_RESPONSIBLE'
  | 'CANDIDATE';

const MEMBER_STATUS_LABELS: Record<MemberStatus, string> = {
  ACTIVE: 'Ativo',
  INACTIVE: 'Inativo',
  DECEASED: 'Falecido',
  ANONYMIZED: 'Anonimizado',
  AWAY: 'Afastado',
  IN_FORMATION: 'Em formação',
  TRANSFERRED: 'Transferido',
  DISENGAGED: 'Desligado',
};

const STATUS_CHIP_COLORS: Record<MemberStatus, string> = {
  ACTIVE: 'green',
  INACTIVE: 'gray',
  DECEASED: 'gray',
  ANONYMIZED: 'gray',
  AWAY: 'yellow',
  IN_FORMATION: 'blue',
  TRANSFERRED: 'blue',
  DISENGAGED: 'red',
};

const statusChip = (status: MemberStatus) => (
  <span className={`status-badge ${STATUS_CHIP_COLORS[status] ?? 'gray'}`}>
    {MEMBER_STATUS_LABELS[status] ?? status}
  </span>
);

/** Chip dos vínculos secundários: "+1 comunidade", "+2 comunidades" */
const secondaryLinksLabel = (count: number) => `+${count} ${count === 1 ? 'comunidade' : 'comunidades'}`;

type AccessState = 'NONE' | 'INVITED' | 'ACTIVE';

/** Acesso ao app: o do servidor novo ou, sem ele, deduzido da conta ligada (userId). */
const accessOf = (member: Member): { state: AccessState; invitedAt?: string | null } | null => {
  if (member.access?.state) return member.access;
  if (member.userId) return { state: 'ACTIVE' };
  if (member.userId === null) return { state: 'NONE' };
  return null;
};

const accessChip = (member: Member) => {
  const access = accessOf(member);
  if (!access) return <span className="team-pill tone-none">—</span>;
  if (access.state === 'ACTIVE') return <span className="team-pill tone-ok">Ativo no app</span>;
  if (access.state === 'INVITED') {
    return (
      <span className="team-pill tone-pending">
        Convidado{access.invitedAt ? ` em ${dayMonth(access.invitedAt)}` : ''}
      </span>
    );
  }
  return <span className="team-pill tone-none">Sem conta</span>;
};

/** Menor de 18 com ano de nascimento conhecido (ano 1900 = só dia/mês: idade desconhecida) */
const isKnownMinor = (birthDate?: string): boolean => {
  const birth = civilDateParts(birthDate);
  if (!birth || birth.year <= 1900) return false;
  const today = new Date();
  const adultAt = (birth.year + 18) * 10000 + birth.month * 100 + birth.day;
  return adultAt > today.getFullYear() * 10000 + (today.getMonth() + 1) * 100 + today.getDate();
};

/**
 * Por que o cadastro não recebe convite de acesso (a API recusa os mesmos casos):
 * dependente/menor entra pelo responsável; falecido e anonimizado, nunca.
 */
const inviteBlock = (member: Member): 'dependent' | 'closed' | null => {
  if (member.status === 'DECEASED' || member.status === 'ANONYMIZED') return 'closed';
  if (member.responsibleId || member.responsible?.id || isKnownMinor(member.birthDate)) return 'dependent';
  return null;
};

const MEMBER_TYPE_LABELS: Record<MemberType, string> = {
  MEMBER: 'Membro',
  AGENT: 'Agente de pastoral',
  COORDINATOR: 'Coordenador',
  CATECHIST: 'Catequista',
  MINISTER: 'Ministro',
  VOLUNTEER: 'Voluntário',
  FAMILY_RESPONSIBLE: 'Responsável familiar',
  CANDIDATE: 'Candidato/formando',
};

type ViewMode = 'cards' | 'table';
type SortField = 'fullName' | 'email' | 'community' | 'status' | 'createdAt';
type SortDirection = 'asc' | 'desc';

const MembersPage: React.FC = () => {
  const { user: authUser } = useAuth();
  // Mesma matriz do backend (members.controller): criar/editar a partir do
  // coordenador de pastoral; excluir (individual e em lote) só da coordenação
  // de comunidade para cima — fora disso o botão terminaria em 403
  const canManageMembers = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR', 'PASTORAL_COORDINATOR'].includes(
    String(authUser?.role ?? ''),
  );
  const canDeleteMembers = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN', 'COMMUNITY_COORDINATOR'].includes(
    String(authUser?.role ?? ''),
  );
  // Vínculos de comunidade (adicionar, remover, tornar principal) e as ações
  // LGPD da ficha têm o mesmo piso da exclusão na API (coordenação de comunidade)
  const canManageLinks = canDeleteMembers;
  // Plataforma e diocese alcançam milhares de comunidades: nada de baixar a
  // lista inteira — os seletores buscam no servidor (30 por vez)
  const wideScope = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN'].includes(String(authUser?.role ?? ''));
  const [members, setMembers] = useState<Member[]>([]);
  const [communities, setCommunities] = useState<Community[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [sacramentsFor, setSacramentsFor] = useState<Member | null>(null);
  // Registro de sacramentos é do plano completo: com o recurso bloqueado, o
  // botão leva à vitrine em vez de abrir o modal (que só mostraria erro)
  const navigate = useNavigate();
  const { isLocked } = usePlanEntitlements();
  const sacramentsLocked = isLocked('sacraments');
  const openSacraments = (member: Member) => {
    if (sacramentsLocked) navigate(planFeaturePath('sacraments'));
    else setSacramentsFor(member);
  };
  const sacramentsTitle = sacramentsLocked ? 'Sacramentos — recurso do plano completo (ver o que faz)' : 'Sacramentos';
  // Senha provisória da conta ligada ao membro (ux-acesso-04)
  const canResetAccounts = USER_MANAGER_ROLES.includes(String(authUser?.role ?? ''));
  const [tempPasswordTarget, setTempPasswordTarget] = useState<{ id: string; name: string; phone?: string | null } | null>(null);
  const [checkingAccount, setCheckingAccount] = useState(false);
  // Vínculos multi-comunidade do membro em edição
  const [memberLinks, setMemberLinks] = useState<Member['communityLinks']>([]);
  const [linkCommunityToAdd, setLinkCommunityToAdd] = useState('');
  const [linkConsent, setLinkConsent] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  // Ficha completa sendo buscada (a lista não traz CPF, RG, endereço e observações)
  const [openingMemberId, setOpeningMemberId] = useState<string | null>(null);
  // Ações LGPD da ficha
  const [lgpdBusy, setLgpdBusy] = useState(false);
  const [anonymizeWord, setAnonymizeWord] = useState('');
  // Membros › Excluídos (restaurar ou anonimizar)
  const [showDeleted, setShowDeleted] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  // Estados para visualização híbrida (preferência persistida por página)
  const [viewMode, setViewModeState] = useState<ViewMode>(
    () => (localStorage.getItem('parish:viewMode:members') === 'table' ? 'table' : 'cards'),
  );
  const setViewMode = (mode: ViewMode) => {
    setViewModeState(mode);
    localStorage.setItem('parish:viewMode:members', mode);
  };
  const [sortField, setSortField] = useState<SortField>('fullName');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [filterCommunity, setFilterCommunity] = useState('');
  // Nome da comunidade do filtro (busca no servidor): o cadastro rápido abre nela
  const [filterCommunityName, setFilterCommunityName] = useState('');
  const [filterStatus, setFilterStatus] = useState('');

  /**
   * Lista paginada no servidor (Onda 1 — C5): GET /members?page&pageSize&search
   * (sem acento; nome, telefone por dígitos, CPF) + communityId/status. O
   * servidor antigo ignora `page` e devolve a lista inteira — a tela segue no
   * modo local de sempre.
   */
  const [serverPaged, setServerPaged] = useState(false);
  const serverPagedRef = useRef(false);
  const [serverTotal, setServerTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  // Falha ao carregar a lista: aparece como erro, nunca como "nenhum membro"
  const [membersLoadError, setMembersLoadError] = useState<string | null>(null);
  // Ficha enviada sem comunidade: erro escrito no próprio campo
  const [communityMissing, setCommunityMissing] = useState(false);
  // CPF com dígito verificador errado: erro escrito no próprio campo
  const [cpfInvalid, setCpfInvalid] = useState(false);
  const communityFieldRef = useRef<HTMLDivElement>(null);
  const debouncedSearch = useDebouncedValue(searchTerm.trim(), 350);
  const requestSeq = useRef(0);

  // Convite para o app e cadastro rápido (Onda 1)
  const canInvite = invitableRoles(authUser as { role?: string; parishHolder?: boolean } | null).length > 0;
  const [invitePreset, setInvitePreset] = useState<InvitePreset | null>(null);
  const [showQuick, setShowQuick] = useState(false);

  // Padroeiros das comunidades — avatar nas opções do seletor de comunidade. Só
  // pede os vínculos das comunidades da lista (uma consulta de até 200); acima
  // disso (plataforma) fica sem o avatar em vez de baixar o país inteiro
  const patronCommunityIds = useMemo(
    () => (communities.length <= 200 ? communities.map((community) => community.id) : []),
    [communities],
  );
  const { patronsByEntity: communityPatrons } = usePatronSaints('community', patronCommunityIds);
  const communityOptions = communities.map((community) => {
    const patron = communityPatrons[community.id]?.[0];
    return {
      value: community.id,
      label: community.name,
      sublabel: [community.parish?.name, community.city ? `${community.city}${community.state ? ` - ${community.state}` : ''}` : null]
        .filter(Boolean)
        .join(' · ') || undefined,
      icon: patron ? <SaintAvatar saint={patron.saint} small /> : undefined,
    };
  });

  const statusOptions = (Object.keys(MEMBER_STATUS_LABELS) as MemberStatus[]).map((status) => ({
    value: status,
    label: MEMBER_STATUS_LABELS[status],
  }));

  const [formData, setFormData] = useState({
    fullName: '',
    cpf: '',
    rg: '',
    gender: '',
    birthDate: '',
    maritalStatus: '',
    occupation: '',
    notes: '',
    email: '',
    phone: '',
    zipCode: '',
    street: '',
    number: '',
    complement: '',
    neighborhood: '',
    city: '',
    state: '',
    fatherName: '',
    motherName: '',
    spouseId: '',
    responsibleId: '',
    communityId: '',
    status: 'ACTIVE' as MemberStatus,
    memberType: '' as '' | MemberType,
    emergencyContactName: '',
    emergencyContactPhone: '',
    emergencyContactRelation: '',
  });

  useEffect(() => {
    fetchData();
  }, []);

  // Comunidades: uma vez por montagem (não a cada gravação) e só no escopo da
  // paróquia para baixo; no escopo amplo os seletores buscam no servidor
  useEffect(() => {
    if (wideScope) return;
    let active = true;
    api
      .get<Community[]>('/communities')
      .then(({ data }) => {
        if (active) setCommunities(Array.isArray(data) ? data : []);
      })
      .catch((error) => {
        if (active) notify.error(getErrorMessage(error, 'Não foi possível carregar as comunidades'));
      });
    return () => {
      active = false;
    };
  }, [wideScope]);

  // Reset página quando filtros mudam
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, filterCommunity, filterStatus, sortField, sortDirection]);

  // Seleção em lote vale só para a página que está na tela: trocar de página,
  // busca, filtro, ordem ou visão desmarca tudo (nada fora da vista é excluído)
  useEffect(() => {
    setSelectedMembers([]);
  }, [currentPage, itemsPerPage, searchTerm, filterCommunity, filterStatus, sortField, sortDirection, viewMode]);

  const fetchMembers = useCallback(async () => {
    const seq = ++requestSeq.current;
    setListLoading(true);
    try {
      // Filtros só vão ao servidor no modo paginado (no antigo o filtro é local)
      const { data } = await api.get('/members', {
        params: {
          page: currentPage,
          pageSize: itemsPerPage,
          search: debouncedSearch || undefined,
          ...(serverPagedRef.current
            ? { communityId: filterCommunity || undefined, status: filterStatus || undefined }
            : {}),
        },
      });
      if (seq !== requestSeq.current) return;
      setMembersLoadError(null);
      if (isPagedResponse<Member>(data)) {
        serverPagedRef.current = true;
        setMembers(data.items);
        setServerTotal(data.total);
        setServerPaged(true);
        // A página aberta deixou de existir (ex.: excluiu todos da última página)
        const lastPage = Math.max(1, Math.ceil(data.total / itemsPerPage));
        if (currentPage > lastPage) setCurrentPage(lastPage);
      } else {
        serverPagedRef.current = false;
        setMembers(Array.isArray(data) ? data : []);
        setServerPaged(false);
      }
    } catch (error) {
      if (seq === requestSeq.current) {
        const message = getErrorMessage(error, 'Não foi possível carregar os membros');
        setMembersLoadError(message);
        notify.error(message);
      }
    } finally {
      if (seq === requestSeq.current) setListLoading(false);
    }
  }, [currentPage, itemsPerPage, debouncedSearch, filterCommunity, filterStatus]);

  // Modo paginado: página, busca e filtros vão ao servidor
  useEffect(() => {
    if (serverPagedRef.current) void fetchMembers();
  }, [fetchMembers]);

  const fetchData = async () => {
    await fetchMembers();
    setLoading(false);
  };

  /**
   * Abre a ficha para edição SEMPRE a partir de GET /members/:id: a lista não
   * traz (ou deixará de trazer) CPF, RG, endereço, filiação e observações, e
   * salvar o formulário montado com a linha da lista apagaria esses campos.
   * A linha da lista completa o que a ficha não traz (responsável, acesso ao app).
   */
  const openEdit = async (member: Member) => {
    if (openingMemberId) return;
    setOpeningMemberId(member.id);
    try {
      const { data } = await api.get<Member>(`/members/${member.id}`);
      handleEdit({ ...member, ...data, community: { ...member.community, ...data.community } });
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível abrir a ficha'));
    } finally {
      setOpeningMemberId(null);
    }
  };

  /** Abre a ficha de um membro (mesmo fora da página atual da lista). */
  const openMemberById = async (memberId: string) => {
    setShowQuick(false);
    const local = members.find((member) => member.id === memberId);
    if (local) {
      await openEdit(local);
      return;
    }
    try {
      const { data } = await api.get<Member>(`/members/${memberId}`);
      handleEdit(data);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível abrir a ficha'));
    }
  };

  /** "Convidar para o app" a partir do cadastro (papel Fiel por padrão). */
  const openInvite = (
    member: Pick<Member, 'id' | 'fullName' | 'phone' | 'email'> & { community?: Community | null },
  ) => {
    setInvitePreset({
      memberId: member.id,
      name: member.fullName,
      phone: member.phone,
      email: member.email,
      role: 'FAITHFUL',
      communityId: member.community?.id,
      communityName: member.community?.name,
      parishId: member.community?.parish?.id,
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.communityId) {
      // Além do aviso, o erro fica escrito no campo e o foco vai para ele
      setCommunityMissing(true);
      notify.warning('Selecione a comunidade do membro.');
      communityFieldRef.current?.scrollIntoView({ block: 'center' });
      document.getElementById('membro-comunidade')?.focus();
      return;
    }
    // Mesma conferência do servidor: só o CPF novo (o gravado fora do padrão
    // não impede salvar o resto da ficha)
    const cpfDigits = formData.cpf.replace(/\D/g, '');
    if (cpfDigits && cpfDigits !== (editingMember?.cpf ?? '').replace(/\D/g, '') && !isValidCpf(cpfDigits)) {
      setCpfInvalid(true);
      notify.warning('CPF inválido — confira os 11 dígitos.');
      document.getElementById('membro-cpf')?.focus();
      return;
    }

    // Trava de envio: clique duplo (ou Enter + clique) não grava duas vezes
    await salvarMembro.run(async () => {
      try {
        const token = localStorage.getItem('token');
        // Na edição, campo esvaziado vai como null (apaga o valor gravado); omitido,
        // o servidor manteria o antigo e a tela diria "atualizado" sem mudar nada
        const cleared = editingMember ? null : undefined;
        const payload = {
          ...formData,
          gender: formData.gender || cleared,
          maritalStatus: formData.maritalStatus || cleared,
          memberType: formData.memberType || cleared,
          // Data civil: meia-noite UTC do dia digitado (exibida sempre pela parte AAAA-MM-DD)
          birthDate: formData.birthDate.trim() ? civilDateToIso(formData.birthDate) : cleared,
          // +55DDNÚMERO (o backend normaliza de novo). Na edição, campo intocado não
          // é enviado: telefone gravado fora do padrão não pode ser reescrito.
          phone: editingMember
            ? phoneForApiOnEdit(formData.phone, editingMember.phone)
            : phoneForApi(formData.phone),
          emergencyContactPhone: editingMember
            ? phoneForApiOnEdit(formData.emergencyContactPhone, editingMember.emergencyContactPhone)
            : phoneForApi(formData.emergencyContactPhone),
          // Cônjuge: null remove o vínculo (o backend sincroniza os dois lados)
          spouseId: formData.spouseId || null,
          // Responsável (pai/mãe): obrigatório p/ menores na catequese
          responsibleId: formData.responsibleId || null,
        };

        if (editingMember) {
          await axios.patch(
            `${API_URL}/members/${editingMember.id}`,
            payload,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          notify.success('Membro atualizado com sucesso!');
        } else {
          await axios.post(`${API_URL}/members`, payload, {
            headers: { Authorization: `Bearer ${token}` },
          });
          notify.success('Membro criado com sucesso!');
        }

        setShowModal(false);
        resetForm();
        fetchData();
      } catch (error) {
        // Mensagem da API em português (ex.: trava de troca de comunidade); o
        // formulário continua aberto com o que foi digitado
        notify.error(getErrorMessage(error, 'Não foi possível salvar o membro'));
      }
    });
  };

  const handleEdit = (member: Member) => {
    setEditingMember(member);
    setFormData({
      fullName: member.fullName,
      cpf: formatCpf(member.cpf || ''),
      rg: member.rg || '',
      gender: member.gender || '',
      birthDate: civilDateInputValue(member.birthDate),
      maritalStatus: member.maritalStatus || '',
      occupation: member.occupation || '',
      notes: member.notes || '',
      email: member.email || '',
      phone: phoneInputValue(member.phone),
      zipCode: member.zipCode || '',
      street: member.street || '',
      number: member.number || '',
      complement: member.complement || '',
      neighborhood: member.neighborhood || '',
      city: member.city || '',
      state: member.state || '',
      fatherName: member.fatherName || '',
      motherName: member.motherName || '',
      spouseId: member.spouseId || member.spouse?.id || '',
      responsibleId: member.responsibleId || member.responsible?.id || '',
      communityId: member.community.id,
      status: member.status,
      memberType: member.memberType || '',
      emergencyContactName: member.emergencyContactName || '',
      emergencyContactPhone: phoneInputValue(member.emergencyContactPhone),
      emergencyContactRelation: member.emergencyContactRelation || '',
    });
    setShowModal(true);
    setLinkCommunityToAdd('');
    setLinkConsent(false);
    setAnonymizeWord('');
    void loadMemberLinks(member.id);
  };

  // ===== Vínculos multi-comunidade (Fase 2) =====
  const authHeaders = () => ({
    headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
  });

  const loadMemberLinks = async (memberId: string) => {
    try {
      const response = await axios.get(`${API_URL}/members/${memberId}/communities`, authHeaders());
      setMemberLinks((response.data || []).filter((link: any) => link.isActive !== false));
    } catch {
      setMemberLinks([]);
    }
  };

  const handleAddLink = async () => {
    if (!editingMember || !linkCommunityToAdd) {
      notify.warning('Selecione a comunidade para vincular');
      return;
    }
    if ((memberLinks ?? []).some((link) => link.communityId === linkCommunityToAdd)) {
      notify.warning('O membro já está ligado a esta comunidade.');
      return;
    }
    if (!linkConsent) {
      notify.warning('Confirme o consentimento do membro (LGPD) para criar o vínculo');
      return;
    }
    setLinkBusy(true);
    try {
      await axios.post(
        `${API_URL}/members/${editingMember.id}/communities`,
        { communityId: linkCommunityToAdd, consentGiven: true },
        authHeaders(),
      );
      notify.success('Vínculo criado — o membro agora é visível para os coordenadores dessa comunidade.');
      setLinkCommunityToAdd('');
      setLinkConsent(false);
      await loadMemberLinks(editingMember.id);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível criar o vínculo'));
    } finally {
      setLinkBusy(false);
    }
  };

  const handleRemoveLink = async (communityId: string, communityName: string) => {
    if (!editingMember) return;
    const ok = await confirm.action(
      'Remover vínculo',
      `Remover o vínculo de ${editingMember.fullName} com ${communityName}? O membro deixa de ser visível/escalável nessa comunidade.`,
      'Remover vínculo',
    );
    if (!ok) return;
    setLinkBusy(true);
    try {
      await axios.delete(
        `${API_URL}/members/${editingMember.id}/communities/${communityId}`,
        authHeaders(),
      );
      notify.success('Vínculo removido.');
      await loadMemberLinks(editingMember.id);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível remover o vínculo'));
    } finally {
      setLinkBusy(false);
    }
  };

  const handleMakePrimary = async (communityId: string, communityName: string) => {
    if (!editingMember) return;
    const ok = await confirm.action(
      'Trocar comunidade principal',
      `Tornar ${communityName} a comunidade PRINCIPAL de ${editingMember.fullName}? A comunidade atual (${editingMember.community.name}) vira vínculo secundário.`,
      'Tornar principal',
    );
    if (!ok) return;
    setLinkBusy(true);
    try {
      await axios.patch(
        `${API_URL}/members/${editingMember.id}/communities/${communityId}/primary`,
        {},
        authHeaders(),
      );
      notify.success(`${communityName} agora é a comunidade principal.`);
      // A ficha aberta passa a ter a nova principal: o "Atualizar" depois não
      // pode mandar a antiga (o servidor entenderia como troca de volta)
      setEditingMember((current) =>
        current
          ? { ...current, community: communities.find((c) => c.id === communityId) ?? { id: communityId, name: communityName } }
          : current,
      );
      setFormData((current) => ({ ...current, communityId }));
      setFormBaseline((baseline) => (baseline ? JSON.stringify({ ...JSON.parse(baseline), communityId }) : baseline));
      await loadMemberLinks(editingMember.id);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível trocar a comunidade principal'));
    } finally {
      setLinkBusy(false);
    }
  };

  /**
   * Senha provisória da conta do membro: confere a conta (GET /users/:id já
   * aplica o escopo) e a mesma regra da tela de Usuários — papel abaixo do seu
   * e no seu escopo — antes de abrir o modal com a confirmação.
   */
  const openTempPassword = async (member: Member) => {
    if (!member.userId) return;
    setCheckingAccount(true);
    try {
      const { data: account } = await api.get(`/users/${member.userId}`);
      if (account.id === authUser?.id) {
        notify.warning('Esta é a sua própria conta. Para trocar a sua senha, use Segurança, no menu da sua conta.');
        return;
      }
      if (!canIssueTempPassword(authUser, account)) {
        notify.warning(
          'Esta conta tem papel igual ou acima do seu, ou está fora das comunidades que você administra. Peça a quem administra a paróquia.',
        );
        return;
      }
      setTempPasswordTarget({ id: account.id, name: account.name || member.fullName, phone: account.phone ?? member.phone });
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível abrir a conta deste membro'));
    } finally {
      setCheckingAccount(false);
    }
  };

  /** LGPD: cópia dos dados do cadastro (pedido do titular ou do responsável) */
  const handleExportMemberData = async () => {
    if (!editingMember || lgpdBusy) return;
    setLgpdBusy(true);
    try {
      const { data } = await api.get(`/members/${editingMember.id}/export`);
      const slug = editingMember.fullName
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      saveBlob(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
        `dados-${slug || 'membro'}-${new Date().toISOString().slice(0, 10)}.json`,
      );
      notify.success('Arquivo com os dados baixado. Entregue à pessoa por um canal seguro.');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível baixar os dados'));
    } finally {
      setLgpdBusy(false);
    }
  };

  /** LGPD: eliminação dos dados pessoais (irreversível) */
  const handleAnonymize = async () => {
    if (!editingMember || lgpdBusy || anonymizeWord.trim().toUpperCase() !== ANONYMIZE_WORD) return;
    const ok = await confirmAction({
      title: `Anonimizar ${editingMember.fullName}?`,
      text:
        'Nome, CPF, RG, endereço, contatos e observações deste cadastro serão apagados de vez. ' +
        'Os assentos de sacramento e os lançamentos financeiros continuam guardados. Não há como desfazer.',
      confirmLabel: 'Anonimizar',
      danger: true,
    });
    if (!ok) return;
    setLgpdBusy(true);
    try {
      await api.post(`/members/${editingMember.id}/anonymize`);
      notify.success('Cadastro anonimizado: os dados pessoais foram apagados.');
      setShowModal(false);
      resetForm();
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível anonimizar o cadastro'));
    } finally {
      setLgpdBusy(false);
    }
  };

  const handleDelete = async (member: Member) => {
    const confirmed = await confirmAction({
      title: `Excluir ${member.fullName}?`,
      text: DELETE_MEMBER_TEXT,
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;

    try {
      await api.delete(`/members/${member.id}`);
      notify.success(`${member.fullName} foi excluído(a) da lista de membros.`);
      fetchData();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir o membro'));
    }
  };

  const resetForm = () => {
    setFormData({
      fullName: '',
      cpf: '',
      rg: '',
      gender: '',
      birthDate: '',
      maritalStatus: '',
      occupation: '',
      notes: '',
      email: '',
      phone: '',
      zipCode: '',
      street: '',
      number: '',
      complement: '',
      neighborhood: '',
      city: '',
      state: '',
      fatherName: '',
      motherName: '',
      spouseId: '',
      responsibleId: '',
      communityId: '',
      status: 'ACTIVE',
      memberType: '',
      emergencyContactName: '',
      emergencyContactPhone: '',
      emergencyContactRelation: '',
    });
    setEditingMember(null);
    setCommunityMissing(false);
    setCpfInvalid(false);
  };

  const getMaritalStatusLabel = (status?: string) => {
    const labels = {
      SINGLE: 'Solteiro(a)',
      MARRIED: 'Casado(a)',
      DIVORCED: 'Divorciado(a)',
      WIDOWED: 'Viúvo(a)',
      COMMON_LAW_MARRIAGE: 'União estável',
    };
    return status ? labels[status as keyof typeof labels] : '-';
  };

  // Ordenação
  const handleSort = (field: SortField) => {
    // Paginado no servidor: o GET /members só ordena por nome (findPage) —
    // ordenar aqui reordenaria só a página aberta
    if (serverPaged) return;
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  // Seleção múltipla
  const handleSelectAll = () => {
    setSelectedMembers(allOnPageSelected ? [] : paginatedMembers.map((member) => member.id));
  };

  const handleSelectMember = (memberId: string) => {
    if (selectedMembers.includes(memberId)) {
      setSelectedMembers(selectedMembers.filter(id => id !== memberId));
    } else {
      setSelectedMembers([...selectedMembers, memberId]);
    }
  };

  // Ações em lote
  const handleBulkDelete = async () => {
    const targets = selectedOnPage;
    if (targets.length === 0) return;
    const confirmed = await confirmAction({
      title: targets.length === 1 ? `Excluir ${targets[0].fullName}?` : `Excluir ${targets.length} membros?`,
      text: `${targets.length === 1 ? '' : `Serão excluídos: ${namesPreview(targets.map((member) => member.fullName))}. `}${DELETE_MEMBER_TEXT}`,
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;

    // Um por vez, sem parar no primeiro erro: quem não pôde ser excluído
    // aparece com o motivo (ex.: dízimo automático ativo)
    const { done, failed } = await runEach(targets, (member) => api.delete(`/members/${member.id}`));
    if (done.length > 0) notify.success(`${done.length} membro(s) excluído(s).`);
    if (failed.length > 0) {
      notify.error(
        `${failed.length} não puderam ser excluídos (${namesPreview(failed.map(({ item }) => item.fullName), 3)}): ` +
          getErrorMessage(failed[0].error, 'tente de novo'),
      );
    }
    // Continuam marcados só os que falharam (para tentar de novo)
    setSelectedMembers(failed.map(({ item }) => item.id));
    fetchData();
  };

  // Exportar CSV
  const handleExportCSV = async () => {
    // Exportação própria do servidor (registrada na auditoria, só as colunas da
    // planilha), com a mesma busca e os mesmos filtros da tela
    let rows: MemberExportRow[];
    try {
      const { data } = await api.get<MemberExportRow[]>('/members/export', {
        params: {
          search: debouncedSearch || undefined,
          communityId: filterCommunity || undefined,
          status: filterStatus || undefined,
        },
        timeout: 120_000,
      });
      rows = Array.isArray(data) ? data : [];
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível exportar'));
      return;
    }
    // Excel pt-BR: ';', BOM UTF-8, datas dd/mm/aaaa e rótulos em português
    downloadCsv(
      'membros',
      [
        'Nome',
        'CPF',
        'Nascimento',
        'Sexo',
        'Estado civil',
        'Email',
        'Telefone',
        'Comunidade',
        'Status',
        'Tipo de agente',
        'Cidade',
        'Estado',
        'Cadastrado em',
      ],
      rows.map((member) => [
        member.fullName,
        member.cpf ? formatCpf(member.cpf) : '',
        formatBirthDate(member.birthDate, { fallback: '' }),
        enumLabel(GENDER_CSV, member.gender),
        enumLabel(MARITAL_STATUS_CSV, member.maritalStatus),
        member.email || '',
        formatPhoneDisplay(member.phone),
        member.community?.name || '',
        enumLabel(MEMBER_STATUS_CSV, member.status),
        enumLabel(MEMBER_TYPE_CSV, member.memberType),
        member.city || '',
        member.state || '',
        csvInstantDate(member.createdAt),
      ]),
    );
  };

  /** Filtros do modo local (servidor antigo). */
  const applyLocalFilters = (list: Member[]) =>
    list.filter((member) => {
      const matchesSearch =
        member.fullName.toLowerCase().includes(searchTerm.toLowerCase()) ||
        member.email?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        member.community.name.toLowerCase().includes(searchTerm.toLowerCase());

      const matchesCommunity = filterCommunity ? member.community.id === filterCommunity : true;
      const matchesStatus = filterStatus ? member.status === filterStatus : true;

      return matchesSearch && matchesCommunity && matchesStatus;
    });

  // Filtrar e ordenar membros (paginado no servidor: a busca/filtros já vieram aplicados)
  const filteredAndSortedMembers = useMemo(() => {
    let result = serverPaged ? [...members] : applyLocalFilters(members);

    // Paginado no servidor: mantém a ordem do servidor (nome A→Z); ordenar só a
    // página aberta mostraria uma ordem falsa
    if (serverPaged) return result;

    // Ordenar
    result.sort((a, b) => {
      let comparison = 0;
      switch (sortField) {
        case 'fullName':
          comparison = a.fullName.localeCompare(b.fullName);
          break;
        case 'email':
          comparison = (a.email || '').localeCompare(b.email || '');
          break;
        case 'community':
          comparison = a.community.name.localeCompare(b.community.name);
          break;
        case 'status':
          comparison = a.status.localeCompare(b.status);
          break;
        case 'createdAt':
          comparison = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
          break;
      }
      return sortDirection === 'asc' ? comparison : -comparison;
    });

    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [members, serverPaged, searchTerm, filterCommunity, filterStatus, sortField, sortDirection]);

  const hasMemberFilters = Boolean(searchTerm.trim() || filterCommunity || filterStatus);
  const clearMemberFilters = () => {
    setSearchTerm('');
    setFilterCommunity('');
    setFilterStatus('');
  };

  // Paginação (no modo do servidor a lista já é a página pedida)
  const totalCount = serverPaged ? serverTotal : filteredAndSortedMembers.length;
  const totalPages = Math.ceil(totalCount / itemsPerPage);
  const paginatedMembers = useMemo(() => {
    if (serverPaged) return filteredAndSortedMembers;
    const start = (currentPage - 1) * itemsPerPage;
    return filteredAndSortedMembers.slice(start, start + itemsPerPage);
  }, [filteredAndSortedMembers, currentPage, itemsPerPage, serverPaged]);

  // Modo local: a página aberta deixou de existir (ex.: excluiu o último da
  // última página); no modo do servidor o fetchMembers já corrige
  useEffect(() => {
    if (!serverPaged && totalPages > 0 && currentPage > totalPages) setCurrentPage(totalPages);
  }, [serverPaged, totalPages, currentPage]);

  // Seleção em lote: só conta quem está na página aberta (a seleção é zerada
  // ao trocar de página, busca, filtro ou visão)
  const selectedOnPage = paginatedMembers.filter((member) => selectedMembers.includes(member.id));
  const allOnPageSelected = paginatedMembers.length > 0 && selectedOnPage.length === paginatedMembers.length;

  // Ficha do membro: alterações não salvas (o fundo não fecha; Esc pergunta)
  const [formBaseline, setFormBaseline] = useState<string | null>(null);
  useEffect(() => {
    setFormBaseline(showModal ? JSON.stringify(formData) : null);
    // Só o retrato do formulário no momento em que o modal abre
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showModal]);
  const formDirty = formBaseline !== null && JSON.stringify(formData) !== formBaseline;
  const closeMemberModal = () => {
    setShowModal(false);
    resetForm();
  };
  const memberDialog = useDialog({ open: showModal, onClose: closeMemberModal, isDirty: formDirty });
  const salvarMembro = useSubmitLock();
  const anonymizedRecord = editingMember?.status === 'ANONYMIZED';

  if (loading) return <div className="loading">Carregando...</div>;

  return (
    <div className="members-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="membros" /> Membros</h1>
        <div className="header-actions">
          {/* Ação principal primeiro: no celular ela ocupa a primeira linha inteira */}
          {canManageMembers && (
            <button className="btn-primary" onClick={() => setShowModal(true)}>
              + Novo membro
            </button>
          )}
          {/* Mesmo piso de GET /members/export (coordenador de pastoral) */}
          {canManageMembers && (
            <button className="btn-export" onClick={() => void handleExportCSV()} title="Exportar CSV">
              Exportar
            </button>
          )}
          {canDeleteMembers && (
            <Link to="/admin/importar" className="btn-export">
              Importar planilha
            </Link>
          )}
          {canManageMembers && (
            <button className="btn-export" onClick={() => setShowQuick(true)} title="Nome, celular e comunidade">
              Cadastro rápido
            </button>
          )}
          {canDeleteMembers && (
            <button className="btn-export" onClick={() => setShowDeleted(true)} title="Restaurar ou anonimizar cadastros excluídos">
              Excluídos
            </button>
          )}
        </div>
      </div>

      {/* Filtros e Controles */}
      <div className="filters-section">
        <div className="filters-row">
          <input
            type="text"
            placeholder={serverPaged ? 'Buscar por nome, telefone ou CPF...' : 'Buscar por nome, e-mail ou comunidade...'}
            aria-label="Buscar membros"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="search-input"
          />
          {wideScope ? (
            <CommunitySearchSelect
              value={filterCommunity}
              onChange={(id, community) => {
                setFilterCommunity(id);
                setFilterCommunityName(community?.name ?? '');
              }}
              placeholder="Todas as comunidades"
              allOption
              searchPlaceholder="Buscar comunidade pelo nome ou cidade"
              ariaLabel="Filtrar por comunidade"
            />
          ) : (
            <SearchSelect
              options={communityOptions}
              value={filterCommunity}
              onChange={setFilterCommunity}
              placeholder="Todas as comunidades"
              allOption
              searchPlaceholder="Buscar comunidade ou paróquia..."
              ariaLabel="Filtrar por comunidade"
            />
          )}
          <SearchSelect
            options={statusOptions}
            value={filterStatus}
            onChange={setFilterStatus}
            placeholder="Todas as situações"
            allOption
            searchPlaceholder="Buscar situação..."
            ariaLabel="Filtrar por situação"
          />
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
              <label htmlFor="membros-por-pagina">Itens por página:</label>
              <select
                id="membros-por-pagina"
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

      {/* Ações em lote */}
      {/* Só na tabela (a única visão com caixas de seleção) */}
      {canDeleteMembers && viewMode === 'table' && selectedOnPage.length > 0 && (
        <div className="bulk-actions">
          <span>{selectedOnPage.length} membro(s) selecionado(s)</span>
          <button className="btn-bulk-delete" onClick={handleBulkDelete}>
            Excluir selecionados
          </button>
          <button className="btn-bulk-clear" onClick={() => setSelectedMembers([])}>
            Limpar seleção
          </button>
        </div>
      )}

      {/* Contagem de resultados */}
      <div className="results-info" aria-live="polite">
        {listLoading ? 'Atualizando… ' : ''}Mostrando {paginatedMembers.length} de {totalCount} membro(s)
        {serverPaged ? ' · ordenado por nome' : ''}
      </div>

      {/* Lista vazia: erro ao carregar, nenhum cadastro ainda ou busca sem resultado */}
      {paginatedMembers.length === 0 && (
        <div className="members-empty">
          {membersLoadError ? (
            <ErrorState message={membersLoadError} onRetry={() => void fetchMembers()} />
          ) : totalCount === 0 && !hasMemberFilters ? (
            <EmptyState
              title="Nenhum membro cadastrado ainda"
              description={
                canManageMembers
                  ? 'Cadastre o primeiro ou traga a lista que a paróquia já tem.'
                  : 'Quando a coordenação cadastrar os membros, eles aparecem aqui.'
              }
            >
              {canManageMembers && (
                <div className="ui-state__actions">
                  <button type="button" className="ui-btn ui-btn--primary" onClick={() => setShowModal(true)}>
                    + Novo membro
                  </button>
                  {canDeleteMembers && (
                    <Link to="/admin/importar" className="ui-btn ui-btn--outline">
                      Importar planilha
                    </Link>
                  )}
                </div>
              )}
            </EmptyState>
          ) : (
            <EmptyState
              title="Nenhum membro encontrado para essa busca"
              description="Confira o que foi digitado ou procure sem os filtros."
              action={hasMemberFilters ? { label: 'Limpar busca e filtros', onClick: clearMemberFilters } : undefined}
            />
          )}
        </div>
      )}

      {/* Visualização em Cards */}
      {viewMode === 'cards' && paginatedMembers.length > 0 && (
        <div className="members-grid">
          {paginatedMembers.map((member) => (
              <div key={member.id} className="entity-card">
                <div className="entity-card-header">
                  <div className="entity-monogram" style={{ background: avatarColor(member.fullName) }}>
                    {initials(member.fullName)}
                  </div>
                  <div className="entity-heading">
                    <h3 className="entity-title">{member.fullName}</h3>
                    <div className="entity-chips">
                      <span className="entity-chip soft-blue">{member.community.name}</span>
                      {statusChip(member.status)}
                      {accessOf(member) && accessChip(member)}
                      {(member.communityLinks?.filter((link) => !link.isPrimary).length ?? 0) > 0 && (
                        <span
                          className="entity-chip"
                          style={{ background: '#eef4fb', color: '#075aa9' }}
                          title={`Vínculos secundários: ${member.communityLinks
                            ?.filter((link) => !link.isPrimary)
                            .map((link) => link.community.name)
                            .join(', ')}`}
                        >
                          {secondaryLinksLabel(member.communityLinks?.filter((link) => !link.isPrimary).length ?? 0)}
                        </span>
                      )}
                      {authUser?.communityId && member.community.id !== authUser.communityId && (
                        <span
                          className="entity-chip"
                          style={{ background: '#fdf3e3', color: '#a96a0d' }}
                          title={`Comunidade principal: ${member.community.name} — aparece aqui por vínculo secundário`}
                        >
                          Vínculo secundário
                        </span>
                      )}
                      {member.consentRevoked && (
                        <span className="ui-badge ui-badge--error">Revogou o consentimento (LGPD)</span>
                      )}
                      {member.imageUseDenied && (
                        <span className="ui-badge ui-badge--warning">Não autoriza uso de imagem</span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="entity-card-body">
                  {member.birthDate && (
                    <div className="entity-field">
                      <span className="entity-field-label">Nascimento</span>
                      <span className="entity-field-value">
                        {/* Data civil (sem fuso); ano 1900 = só dia/mês conhecidos (planilha sem ano) */}
                        {formatBirthDate(member.birthDate, { withNote: true })}
                      </span>
                    </div>
                  )}
                  {member.maritalStatus && (
                    <div className="entity-field">
                      <span className="entity-field-label">Estado civil</span>
                      <span className="entity-field-value">{getMaritalStatusLabel(member.maritalStatus)}</span>
                    </div>
                  )}
                  {member.occupation && (
                    <div className="entity-field">
                      <span className="entity-field-label">Profissão</span>
                      <span className="entity-field-value">{member.occupation}</span>
                    </div>
                  )}
                  {member.notes && (
                    <div className="entity-field">
                      <span className="entity-field-label">Observações</span>
                      <span className="entity-field-value" title={member.notes}>
                        {member.notes.length > 60 ? `${member.notes.slice(0, 60)}…` : member.notes}
                      </span>
                    </div>
                  )}
                  {member.email && (
                    <div className="entity-field">
                      <span className="entity-field-label">E-mail</span>
                      <span className="entity-field-value">{member.email}</span>
                    </div>
                  )}
                  {member.phone && (
                    <div className="entity-field">
                      <span className="entity-field-label">Telefone</span>
                      <span className="entity-field-value">{formatPhoneDisplay(member.phone)}</span>
                    </div>
                  )}
                  {member.city && (
                    <div className="entity-field">
                      <span className="entity-field-label">Cidade</span>
                      <span className="entity-field-value">{member.city} - {member.state}</span>
                    </div>
                  )}
                </div>
                <div className="entity-card-footer">
                  {canManageMembers && (
                    <button
                      className="entity-btn primary"
                      onClick={() => void openEdit(member)}
                      disabled={openingMemberId === member.id}
                    >
                      {openingMemberId === member.id ? 'Abrindo…' : 'Editar'}
                    </button>
                  )}
                  <button className="entity-btn accent" onClick={() => openSacraments(member)} title={sacramentsLocked ? sacramentsTitle : undefined}>
                    Sacramentos{sacramentsLocked ? ' · plano completo' : ''}
                  </button>
                  {canInvite && accessOf(member) && accessOf(member)!.state !== 'ACTIVE' && !inviteBlock(member) && (
                    <button className="entity-btn" onClick={() => openInvite(member)}>
                      {accessOf(member)!.state === 'INVITED' ? 'Novo convite' : 'Convidar para o app'}
                    </button>
                  )}
                  {canInvite && accessOf(member) && accessOf(member)!.state !== 'ACTIVE' && inviteBlock(member) === 'dependent' && (
                    <span className="members-invite-note">Acesso pelo responsável</span>
                  )}
                  {canDeleteMembers && (
                    <button className="entity-btn danger" onClick={() => handleDelete(member)}>
                      Excluir
                    </button>
                  )}
                </div>
              </div>
          ))}
        </div>
      )}

      {/* Visualização em Tabela */}
      {viewMode === 'table' && paginatedMembers.length > 0 && (
        <div className="table-container entity-table">
          <table className="data-table">
            <thead>
              <tr>
                {canDeleteMembers && (
                  <th className="checkbox-col">
                    <input
                      type="checkbox"
                      aria-label="Selecionar todos os membros da página"
                      checked={allOnPageSelected}
                      onChange={handleSelectAll}
                    />
                  </th>
                )}
                <th className={serverPaged ? undefined : 'sortable'} onClick={() => handleSort('fullName')}>
                  Nome {!serverPaged && sortField === 'fullName' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th className={serverPaged ? undefined : 'sortable'} onClick={() => handleSort('email')}>
                  E-mail {!serverPaged && sortField === 'email' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th>Telefone</th>
                <th className={serverPaged ? undefined : 'sortable'} onClick={() => handleSort('community')}>
                  Comunidade {!serverPaged && sortField === 'community' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th className={serverPaged ? undefined : 'sortable'} onClick={() => handleSort('status')}>
                  Situação {!serverPaged && sortField === 'status' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th>Acesso</th>
                <th>Cidade</th>
                <th className={serverPaged ? undefined : 'sortable'} onClick={() => handleSort('createdAt')}>
                  Criado em {!serverPaged && sortField === 'createdAt' && (sortDirection === 'asc' ? '↑' : '↓')}
                </th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {paginatedMembers.map((member) => (
                  <tr key={member.id} className={selectedMembers.includes(member.id) ? 'selected' : ''}>
                    {canDeleteMembers && (
                      <td className="checkbox-col">
                        <input
                          type="checkbox"
                          aria-label={`Selecionar ${member.fullName}`}
                          checked={selectedMembers.includes(member.id)}
                          onChange={() => handleSelectMember(member.id)}
                        />
                      </td>
                    )}
                    <td className="name-cell">
                      <strong>{member.fullName}</strong>
                    </td>
                    <td>{member.email || '-'}</td>
                    <td>{formatPhoneDisplay(member.phone) || '-'}</td>
                    <td>
                      <span className="entity-chip soft-blue">{member.community.name}</span>
                    </td>
                    <td>
                      <div className="entity-chips">
                        {statusChip(member.status)}
                        {member.consentRevoked && (
                          <span className="ui-badge ui-badge--error">Revogou o consentimento (LGPD)</span>
                        )}
                        {member.imageUseDenied && (
                          <span className="ui-badge ui-badge--warning">Não autoriza uso de imagem</span>
                        )}
                      </div>
                    </td>
                    <td>{accessChip(member)}</td>
                    <td>{member.city ? `${member.city}/${member.state}` : '-'}</td>
                    <td>{new Date(member.createdAt).toLocaleDateString('pt-BR')}</td>
                    <td className="actions-cell">
                      {canManageMembers && (
                        <button
                          className="entity-icon-btn"
                          onClick={() => void openEdit(member)}
                          disabled={openingMemberId === member.id}
                          title="Editar"
                          aria-label={`Editar ${member.fullName}`}
                        >
                          ✏️
                        </button>
                      )}
                      <button className="entity-icon-btn" onClick={() => openSacraments(member)} title={sacramentsTitle} aria-label={sacramentsLocked ? 'Sacramentos: recurso do plano completo' : `Sacramentos de ${member.fullName}`}>
                        ✝️
                      </button>
                      {canInvite && accessOf(member) && accessOf(member)!.state !== 'ACTIVE' && !inviteBlock(member) && (
                        <button
                          className="entity-icon-btn"
                          onClick={() => openInvite(member)}
                          title="Convidar para o app"
                          aria-label={`Convidar ${member.fullName} para o app`}
                        >
                          ✉️
                        </button>
                      )}
                      {canDeleteMembers && (
                        <button className="entity-icon-btn danger" onClick={() => handleDelete(member)} title="Excluir" aria-label={`Excluir ${member.fullName}`}>
                          🗑️
                        </button>
                      )}
                    </td>
                  </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Paginação */}
      {totalPages > 1 && (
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

      {showModal && (
        <div className="modal-overlay" {...memberDialog.overlayProps}>
          <div className="modal-content modal-large member-modal" {...memberDialog.dialogProps}>
            <div className="member-modal-header">
              <div className="member-modal-heading">
                <span className="member-modal-kicker">{editingMember ? 'Editar membro' : 'Cadastro'}</span>
                <h2 {...memberDialog.titleProps}>{editingMember ? editingMember.fullName : 'Novo membro'}</h2>
              </div>
              <button type="button" className="member-modal-close" aria-label="Fechar" onClick={closeMemberModal}>
                ×
              </button>
            </div>
            <form onSubmit={handleSubmit} className="member-modal-form">
              <div className="member-modal-body">
                {editingMember && (editingMember.consentRevoked || editingMember.imageUseDenied) && (
                  <div className="member-consent-alerts" role="note">
                    {editingMember.consentRevoked && (
                      <span className="ui-badge ui-badge--error">Revogou o consentimento (LGPD)</span>
                    )}
                    {editingMember.imageUseDenied && (
                      <span className="ui-badge ui-badge--warning">Não autoriza uso de imagem</span>
                    )}
                  </div>
                )}
                <div className="member-form-grid">
              {/* Dados pessoais */}
              <fieldset>
                <legend>Dados pessoais</legend>
                
                <div className="form-group">
                  <label htmlFor="membro-nome">Nome completo *</label>
                  <input
                    id="membro-nome"
                    type="text"
                    required
                    value={formData.fullName}
                    onChange={(e) => setFormData({ ...formData, fullName: e.target.value })}
                  />
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="membro-cpf">CPF</label>
                    <input
                      id="membro-cpf"
                      type="text"
                      inputMode="numeric"
                      maxLength={14}
                      value={formData.cpf}
                      onChange={(e) => {
                        setFormData({ ...formData, cpf: formatCpf(e.target.value) });
                        setCpfInvalid(false);
                      }}
                      placeholder="000.000.000-00"
                      aria-invalid={cpfInvalid || undefined}
                      aria-describedby={cpfInvalid ? 'membro-cpf-erro' : undefined}
                    />
                    {cpfInvalid && (
                      <span id="membro-cpf-erro" className="ui-field-error" role="alert">
                        CPF inválido — confira os 11 dígitos
                      </span>
                    )}
                  </div>

                  <div className="form-group">
                    <label htmlFor="membro-rg">RG</label>
                    <input
                      id="membro-rg"
                      type="text"
                      value={formData.rg}
                      onChange={(e) => setFormData({ ...formData, rg: e.target.value })}
                    />
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="membro-sexo">Sexo</label>
                    <select
                      id="membro-sexo"
                      value={formData.gender}
                      onChange={(e) => setFormData({ ...formData, gender: e.target.value })}
                    >
                      <option value="">Selecione</option>
                      <option value="MALE">Masculino</option>
                      <option value="FEMALE">Feminino</option>
                      <option value="OTHER">Outro</option>
                    </select>
                  </div>

                  <div className="form-group">
                    <label htmlFor="membro-nascimento">Data de nascimento</label>
                    <DateInput
                      id="membro-nascimento"
                      value={formData.birthDate}
                      onChange={(value) => setFormData({ ...formData, birthDate: value })}
                    />
                    {/* Convenção do cadastro: ano 1900 = só dia e mês conhecidos */}
                    <small style={{ color: 'var(--parish-text-muted)' }}>
                      {isYearlessBirthDate(formData.birthDate)
                        ? 'Ano não informado: mostramos só o dia e o mês.'
                        : 'Não sabe o ano? Use 1900 — mostramos só o dia e o mês.'}
                    </small>
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="membro-estado-civil">Estado civil</label>
                    <select
                      id="membro-estado-civil"
                      value={formData.maritalStatus}
                      onChange={(e) => setFormData({ ...formData, maritalStatus: e.target.value })}
                    >
                      <option value="">Selecione</option>
                      <option value="SINGLE">Solteiro(a)</option>
                      <option value="MARRIED">Casado(a)</option>
                      <option value="DIVORCED">Divorciado(a)</option>
                      <option value="WIDOWED">Viúvo(a)</option>
                      <option value="COMMON_LAW_MARRIAGE">União estável</option>
                    </select>
                  </div>

                  <div className="form-group">
                    <label htmlFor="membro-profissao">Profissão</label>
                    <input
                      id="membro-profissao"
                      type="text"
                      value={formData.occupation}
                      onChange={(e) => setFormData({ ...formData, occupation: e.target.value })}
                    />
                  </div>
                </div>
              </fieldset>

              {/* Filiação */}
              <fieldset>
                <legend>Filiação</legend>
                
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="membro-pai">Nome do pai</label>
                    <input
                      id="membro-pai"
                      type="text"
                      value={formData.fatherName}
                      onChange={(e) => setFormData({ ...formData, fatherName: e.target.value })}
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="membro-mae">Nome da mãe</label>
                    <input
                      id="membro-mae"
                      type="text"
                      value={formData.motherName}
                      onChange={(e) => setFormData({ ...formData, motherName: e.target.value })}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="membro-conjuge">Cônjuge (membro cadastrado)</label>
                  <MemberPickerSelect
                    id="membro-conjuge"
                    serverSearch={serverPaged}
                    localOptions={members
                      .filter((m) => m.id !== editingMember?.id)
                      .filter((m) => !formData.communityId || m.community?.id === formData.communityId)
                      .map((m) => ({ value: m.id, label: m.fullName, sublabel: m.community?.name }))}
                    value={formData.spouseId}
                    onChange={(spouseId) => setFormData({ ...formData, spouseId })}
                    selectedLabel={editingMember?.spouse?.id === formData.spouseId ? editingMember?.spouse?.fullName : undefined}
                    excludeId={editingMember?.id}
                    communityId={formData.communityId || undefined}
                    placeholder="Sem cônjuge vinculado"
                  />
                  <small style={{ color: 'var(--parish-text-muted)' }}>
                    O vínculo vale nos dois sentidos e é usado pela regra “casais servem juntos” das escalas.
                  </small>
                </div>

                <div className="form-group">
                  <label htmlFor="membro-responsavel">Responsável — pai/mãe (membro cadastrado)</label>
                  <MemberPickerSelect
                    id="membro-responsavel"
                    serverSearch={serverPaged}
                    localOptions={members
                      .filter((m) => m.id !== editingMember?.id)
                      .map((m) => ({ value: m.id, label: m.fullName, sublabel: m.community?.name }))}
                    value={formData.responsibleId}
                    onChange={(responsibleId) => setFormData({ ...formData, responsibleId })}
                    selectedLabel={
                      editingMember?.responsible?.id === formData.responsibleId ? editingMember?.responsible?.fullName : undefined
                    }
                    excludeId={editingMember?.id}
                    placeholder="Sem responsável vinculado"
                  />
                  <small style={{ color: 'var(--parish-text-muted)' }}>
                    Obrigatório para menores na catequese — é por este vínculo que a família acompanha,
                    autoriza (LGPD) e recebe os avisos no app.
                  </small>
                </div>
              </fieldset>

              {/* Contato */}
              <fieldset>
                <legend>Contato</legend>
                
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="membro-email">E-mail</label>
                    <input
                      id="membro-email"
                      type="email"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="membro-celular">Celular</label>
                    <input
                      id="membro-celular"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: maskBrPhone(e.target.value) })}
                      placeholder="(00) 90000-0000"
                    />
                  </div>
                </div>

                {editingMember && !editingMember.userId && canInvite && accessOf(editingMember)?.state !== 'ACTIVE' && inviteBlock(editingMember) !== 'closed' && (
                  <div className="form-group" style={{ marginTop: '0.5rem' }}>
                    <label id="membro-acesso-rotulo">Acesso ao app</label>
                    <div
                      role="group"
                      aria-labelledby="membro-acesso-rotulo"
                      style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}
                    >
                      {accessChip(editingMember)}
                      {inviteBlock(editingMember) === 'dependent' ? (
                        <small style={{ color: '#66788c' }}>
                          Acesso pelo responsável: dependente ou menor de idade não recebe convite próprio. A família
                          acompanha pelo app do responsável.
                        </small>
                      ) : (
                        <>
                          <button type="button" className="btn-small btn-surface" onClick={() => openInvite(editingMember)}>
                            {accessOf(editingMember)?.state === 'INVITED' ? 'Enviar novo convite' : 'Convidar para o app'}
                          </button>
                          <small style={{ color: '#66788c' }}>
                            A pessoa recebe um link, cria a própria senha e entra já ligada a este cadastro.
                          </small>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {editingMember?.userId && editingMember.userId !== authUser?.id && canResetAccounts && (
                  <div className="form-group" style={{ marginTop: '0.5rem' }}>
                    <label id="membro-senha-rotulo">Acesso ao app</label>
                    <div
                      role="group"
                      aria-labelledby="membro-senha-rotulo"
                      style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}
                    >
                      <button
                        type="button"
                        className="btn-small btn-surface"
                        disabled={checkingAccount}
                        onClick={() => openTempPassword(editingMember)}
                      >
                        {checkingAccount ? 'Conferindo…' : 'Gerar senha provisória'}
                      </button>
                      <small style={{ color: '#66788c' }}>
                        Esqueceu a senha? Gere uma provisória — a pessoa cria uma nova no primeiro acesso.
                      </small>
                    </div>
                  </div>
                )}
              </fieldset>

              {/* Endereço */}
              <fieldset>
                <legend>Endereço</legend>
                
                <div className="form-row">
                  <div className="form-group" style={{flex: '0 0 200px'}}>
                    <label htmlFor="membro-cep">CEP</label>
                    <input
                      id="membro-cep"
                      type="text"
                      maxLength={9}
                      value={formData.zipCode}
                      onChange={(e) => setFormData({ ...formData, zipCode: e.target.value })}
                      placeholder="00000-000"
                    />
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group" style={{flex: '3'}}>
                    <label htmlFor="membro-rua">Rua</label>
                    <input
                      id="membro-rua"
                      type="text"
                      value={formData.street}
                      onChange={(e) => setFormData({ ...formData, street: e.target.value })}
                    />
                  </div>

                  <div className="form-group" style={{flex: '1'}}>
                    <label htmlFor="membro-numero">Número</label>
                    <input
                      id="membro-numero"
                      type="text"
                      value={formData.number}
                      onChange={(e) => setFormData({ ...formData, number: e.target.value })}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="membro-complemento">Complemento</label>
                  <input
                    id="membro-complemento"
                    type="text"
                    value={formData.complement}
                    onChange={(e) => setFormData({ ...formData, complement: e.target.value })}
                    placeholder="Apto, Bloco, etc."
                  />
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="membro-bairro">Bairro</label>
                    <input
                      id="membro-bairro"
                      type="text"
                      value={formData.neighborhood}
                      onChange={(e) => setFormData({ ...formData, neighborhood: e.target.value })}
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="membro-cidade">Cidade</label>
                    <input
                      id="membro-cidade"
                      type="text"
                      value={formData.city}
                      onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                    />
                  </div>

                  <div className="form-group" style={{flex: '0 0 100px'}}>
                    <label htmlFor="membro-estado">Estado</label>
                    <input
                      id="membro-estado"
                      type="text"
                      maxLength={2}
                      value={formData.state}
                      onChange={(e) => setFormData({ ...formData, state: e.target.value.toUpperCase() })}
                      placeholder="PR"
                    />
                  </div>
                </div>
              </fieldset>

              {/* Comunidade e situação */}
              <fieldset>
                <legend>Comunidade e situação</legend>
                
                <div className="form-row">
                  <div className="form-group" ref={communityFieldRef}>
                    <label htmlFor="membro-comunidade">Comunidade *</label>
                    {wideScope ? (
                      <CommunitySearchSelect
                        id="membro-comunidade"
                        value={formData.communityId}
                        onChange={(communityId) => setFormData({ ...formData, communityId })}
                        placeholder="Selecione uma comunidade"
                        searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                        selectedLabel={
                          editingMember?.community?.id === formData.communityId ? editingMember?.community?.name : undefined
                        }
                      />
                    ) : (
                      <SearchSelect
                        id="membro-comunidade"
                        options={communityOptions}
                        value={formData.communityId}
                        onChange={(communityId) => setFormData({ ...formData, communityId })}
                        placeholder="Selecione uma comunidade"
                        searchPlaceholder="Buscar comunidade..."
                      />
                    )}
                    {communityMissing && !formData.communityId && (
                      <span className="ui-field-error" role="alert">
                        Escolha a comunidade do membro.
                      </span>
                    )}
                  </div>

                  <div className="form-group">
                    <label htmlFor="member-status">Situação</label>
                    {/* Anonimizado só entra pela ação própria (LGPD) e não sai mais: a API recusa a troca */}
                    <select
                      id="member-status"
                      value={formData.status}
                      disabled={anonymizedRecord}
                      aria-describedby={anonymizedRecord ? 'member-status-nota' : undefined}
                      onChange={(e) => setFormData({ ...formData, status: e.target.value as MemberStatus })}
                    >
                      {(Object.keys(MEMBER_STATUS_LABELS) as MemberStatus[])
                        .filter((s) => s !== 'ANONYMIZED' || anonymizedRecord)
                        .map((s) => (
                          <option key={s} value={s}>
                            {MEMBER_STATUS_LABELS[s]}
                          </option>
                        ))}
                    </select>
                    {anonymizedRecord && (
                      <small id="member-status-nota" style={{ color: 'var(--parish-text-muted)' }}>
                        Os dados pessoais deste cadastro foram apagados (LGPD). A situação não muda mais.
                      </small>
                    )}
                  </div>

                  <div className="form-group">
                    <label htmlFor="member-type">Tipo de agente</label>
                    <select
                      id="member-type"
                      value={formData.memberType}
                      onChange={(e) =>
                        setFormData({ ...formData, memberType: e.target.value as '' | MemberType })
                      }
                    >
                      <option value="">Não classificado</option>
                      {(Object.keys(MEMBER_TYPE_LABELS) as MemberType[]).map((t) => (
                        <option key={t} value={t}>
                          {MEMBER_TYPE_LABELS[t]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <legend style={{ marginTop: '1rem', fontWeight: 600 }}>Contato de emergência</legend>
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="emg-name">Nome</label>
                    <input
                      id="emg-name"
                      type="text"
                      value={formData.emergencyContactName}
                      onChange={(e) =>
                        setFormData({ ...formData, emergencyContactName: e.target.value })
                      }
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="emg-phone">Telefone</label>
                    <input
                      id="emg-phone"
                      type="tel"
                      inputMode="tel"
                      placeholder="(00) 90000-0000"
                      value={formData.emergencyContactPhone}
                      onChange={(e) =>
                        setFormData({ ...formData, emergencyContactPhone: maskBrPhone(e.target.value) })
                      }
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="emg-relation">Parentesco/relação</label>
                    <input
                      id="emg-relation"
                      type="text"
                      value={formData.emergencyContactRelation}
                      onChange={(e) =>
                        setFormData({ ...formData, emergencyContactRelation: e.target.value })
                      }
                    />
                  </div>
                </div>
              </fieldset>

              <fieldset>
                <legend>Observações</legend>
                <div className="form-group">
                  <label htmlFor="member-notes">Anotações internas da coordenação</label>
                  <textarea
                    id="member-notes"
                    rows={3}
                    maxLength={2000}
                    placeholder="Ex.: tamanho de camiseta, restrições, informações úteis para a equipe"
                    value={formData.notes}
                    onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  />
                </div>
              </fieldset>

              {editingMember && (
                <fieldset>
                  <legend>Comunidades do membro</legend>
                  <p style={{ color: '#66788c', fontSize: '0.85rem', margin: '0 0 0.8rem' }}>
                    A <strong>principal</strong> é a comunidade de referência do cadastro. Vínculos
                    secundários tornam o membro visível e escalável para os coordenadores daquela
                    comunidade (com consentimento LGPD).
                  </p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: '0.9rem' }}>
                    {(memberLinks ?? []).map((link) => (
                      <div
                        key={link.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          border: '1px solid #e2e8f0',
                          borderRadius: 10,
                          padding: '8px 12px',
                        }}
                      >
                        <span style={{ flex: 1, fontWeight: 600 }}>
                          {link.community.name}
                          {link.isPrimary && (
                            <small style={{ color: '#66788c', fontWeight: 500 }}> · principal</small>
                          )}
                        </span>
                        {!link.isPrimary && canManageLinks && (
                          <>
                            <button
                              type="button"
                              className="btn-small btn-surface"
                              disabled={linkBusy}
                              onClick={() => handleMakePrimary(link.communityId, link.community.name)}
                            >
                              Tornar principal
                            </button>
                            <button
                              type="button"
                              className="remove-button"
                              style={{ padding: '6px 12px' }}
                              disabled={linkBusy}
                              onClick={() => handleRemoveLink(link.communityId, link.community.name)}
                            >
                              Remover
                            </button>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                  {!canManageLinks && (
                    <p style={{ color: '#66788c', fontSize: '0.85rem', margin: 0 }}>
                      Para mudar as comunidades deste membro, fale com a coordenação da comunidade ou a secretaria.
                    </p>
                  )}
                  {canManageLinks && (
                    <div className="form-group">
                      <label htmlFor="membro-vinculo-secundario">Adicionar vínculo secundário</label>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        {wideScope ? (
                          <div style={{ flex: 1, minWidth: 220 }}>
                            <CommunitySearchSelect
                              id="membro-vinculo-secundario"
                              value={linkCommunityToAdd}
                              onChange={(communityId) => setLinkCommunityToAdd(communityId)}
                              placeholder="Selecione a comunidade"
                              searchPlaceholder="Buscar comunidade pelo nome ou cidade"
                            />
                          </div>
                        ) : (
                          <select
                            id="membro-vinculo-secundario"
                            value={linkCommunityToAdd}
                            onChange={(e) => setLinkCommunityToAdd(e.target.value)}
                            style={{ flex: 1, minWidth: 220 }}
                          >
                            <option value="">Selecione a comunidade</option>
                            {communities
                              .filter(
                                (community) =>
                                  !(memberLinks ?? []).some((link) => link.communityId === community.id),
                              )
                              .map((community) => (
                                <option key={community.id} value={community.id}>
                                  {community.name}
                                </option>
                              ))}
                          </select>
                        )}
                        <button
                          type="button"
                          className="btn-small btn-submit"
                          disabled={linkBusy || !linkCommunityToAdd || !linkConsent}
                          onClick={handleAddLink}
                        >
                          {linkBusy ? 'Salvando...' : 'Adicionar'}
                        </button>
                      </div>
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          marginTop: 8,
                          fontSize: '0.85rem',
                          color: '#48607a',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={linkConsent}
                          onChange={(e) => setLinkConsent(e.target.checked)}
                        />
                        O membro consentiu (LGPD) em ficar visível para os coordenadores desta
                        comunidade
                      </label>
                    </div>
                  )}
                </fieldset>
              )}

              {editingMember && canManageLinks && (
                <fieldset>
                  <legend>Dados pessoais (LGPD)</legend>
                  <p style={{ color: '#66788c', fontSize: '0.85rem', margin: '0 0 0.8rem' }}>
                    Use quando a pessoa (ou o responsável por ela) pedir uma cópia dos dados ou a eliminação deles.
                  </p>
                  <div className="form-group">
                    <button
                      type="button"
                      className="btn-small btn-surface"
                      disabled={lgpdBusy}
                      onClick={() => void handleExportMemberData()}
                    >
                      Baixar dados (LGPD)
                    </button>
                  </div>
                  <div className="form-group">
                    <label htmlFor="member-anonymize-word">Anonimizar o cadastro</label>
                    <small id="member-anonymize-hint" style={{ display: 'block', color: '#66788c', marginBottom: 6 }}>
                      Apaga de vez nome, CPF, RG, endereço, contatos e observações. Os assentos de sacramento e os
                      lançamentos financeiros continuam guardados. Não há como desfazer. Para liberar o botão, digite{' '}
                      <strong>{ANONYMIZE_WORD}</strong>.
                    </small>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        id="member-anonymize-word"
                        type="text"
                        autoComplete="off"
                        aria-describedby="member-anonymize-hint"
                        value={anonymizeWord}
                        onChange={(e) => setAnonymizeWord(e.target.value)}
                        onKeyDown={(e) => {
                          // Enter aqui não pode salvar a ficha
                          if (e.key === 'Enter') e.preventDefault();
                        }}
                        style={{ flex: 1, minWidth: 180 }}
                      />
                      <button
                        type="button"
                        className="remove-button"
                        style={{ padding: '6px 12px' }}
                        disabled={lgpdBusy || anonymizeWord.trim().toUpperCase() !== ANONYMIZE_WORD}
                        onClick={() => void handleAnonymize()}
                      >
                        Anonimizar (LGPD)
                      </button>
                    </div>
                  </div>
                </fieldset>
              )}

                </div>
              </div>

              <div className="modal-actions member-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeMemberModal}>
                  Cancelar
                </button>
                <SubmitButton className="btn-submit" busy={salvarMembro.busy}>
                  {editingMember ? 'Salvar' : 'Cadastrar'}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {sacramentsFor && (
        <SacramentsModal
          memberId={sacramentsFor.id}
          memberName={sacramentsFor.fullName}
          communityAllowsLayRecords={
            communities.find((community) => community.id === sacramentsFor.community?.id)?.laySacramentRecords
          }
          onClose={() => setSacramentsFor(null)}
        />
      )}

      {tempPasswordTarget && (
        <TempPasswordModal
          userId={tempPasswordTarget.id}
          userName={tempPasswordTarget.name}
          phone={tempPasswordTarget.phone}
          onClose={() => setTempPasswordTarget(null)}
        />
      )}

      {showDeleted && (
        <DeletedMembersPanel onClose={() => setShowDeleted(false)} onRestored={() => void fetchMembers()} />
      )}

      {showQuick && (
        <QuickMemberModal
          communityOptions={communityOptions}
          serverCommunitySearch={wideScope}
          defaultCommunityId={filterCommunity || undefined}
          defaultCommunityName={filterCommunityName || undefined}
          canInvite={canInvite}
          onClose={() => setShowQuick(false)}
          onCreated={() => void fetchMembers()}
          onOpenMember={(memberId) => void openMemberById(memberId)}
          onInvite={(created) => {
            setShowQuick(false);
            const community = communities.find((c) => c.id === created.communityId);
            openInvite({
              id: created.id,
              fullName: created.fullName,
              phone: created.phone ?? undefined,
              email: undefined,
              community: community ?? {
                id: created.communityId,
                name: created.communityName ?? '',
                parish: created.parish ?? undefined,
              },
            });
          }}
        />
      )}

      {invitePreset && (
        <InviteModal
          preset={invitePreset}
          title="Convidar para o app"
          onClose={() => setInvitePreset(null)}
          onCreated={() => void fetchMembers()}
        />
      )}
    </div>
  );
};

export default MembersPage;
