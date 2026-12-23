import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import TitleIcon from '../components/TitleIcon';
import axios from 'axios';
import api, { getErrorMessage } from '../services/api';
import { notify } from '../services/notification.service';
import { csvInstantDate, downloadCsv } from '../utils/csvExport';
import { isPagedResponse, useDebouncedValue } from '../utils/useDebouncedValue';
import { formatPhoneDisplay, maskBrPhone, phoneInputValue } from '../utils/phone';
import PatronSaintsManager, { usePatronSaints, PatronSaintsBadge } from '../components/PatronSaintsManager';
import SearchSelect from '../components/SearchSelect';
import SaintAvatar, { avatarColor, initials } from '../components/SaintAvatar';
import MapPicker from '../components/MapPicker';
import { geocodeAddress, geocodePrecision, isAddressTooShort } from '../components/MapPickerGeocode';
import type { LatLng } from '../components/MapPicker';
import { UFS } from './platform/platformShared';
import { maskCep } from './MyPlanPage.billing';
import {
  useDialog,
  ModalCloseButton,
  useSubmitLock,
  SubmitButton,
  confirmAction,
  runEach,
  LoadingState,
  EmptyState,
  ErrorState,
} from '../components/ui';
import './CommunitiesPage.css';

const API_URL = import.meta.env.VITE_API_URL;

interface Diocese {
  id: string;
  name: string;
}

interface Parish {
  id: string;
  name: string;
  city?: string;
  state?: string;
  diocese: Diocese;
}

// A lista leve da cascata (`/parishes?dioceseId=`) não traz a diocese
const parishOption = (parish: Parish) => ({
  value: parish.id,
  label: parish.name,
  sublabel:
    [parish.diocese?.name, parish.city ? `${parish.city}${parish.state ? ` - ${parish.state}` : ''}` : null]
      .filter(Boolean)
      .join(' · ') || undefined,
});

interface Community {
  id: string;
  name: string;
  address: string;
  city: string;
  state: string;
  zipCode: string;
  phone?: string;
  email?: string;
  latitude?: number | null;
  longitude?: number | null;
  /** Coordenador leigo pode registrar sacramentos e emitir certidão (padrão: não) */
  laySacramentRecords?: boolean;
  parishId?: string;
  parish: Parish;
  createdAt: string;
}

/** Paróquias por busca no filtro do escopo amplo */
const FILTER_PARISH_PAGE_SIZE = 20;

/** Exportação da diocese: páginas de 100 (máximo da API), com teto de segurança */
const EXPORT_PAGE_SIZE = 100;
const EXPORT_MAX_PAGES = 50;

const EMPTY_FORM = {
  name: '',
  address: '',
  city: '',
  state: '',
  zipCode: '',
  phone: '',
  email: '',
  parishId: '',
  latitude: null as number | null,
  longitude: null as number | null,
  laySacramentRecords: false,
};
type CommunityForm = typeof EMPTY_FORM;

/** O que acontece ao excluir (a API arquiva; não há tela para reativar) */
const DELETE_CONSEQUENCE =
  'Ela sai do mapa, do app e das listas do painel. Os membros e os registros ficam guardados; para reativar, fale com o suporte do Parish.';

/** Nomes para a confirmação em lote: até 5 e "e mais N" */
const namesPreview = (names: string[]) =>
  names.length <= 5 ? names.join(', ') : `${names.slice(0, 5).join(', ')} e mais ${names.length - 5}`;

const CommunitiesPage: React.FC = () => {
  const [communities, setCommunities] = useState<Community[]>([]);
  const [parishes, setParishes] = useState<Parish[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingCommunity, setEditingCommunity] = useState<Community | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  
  // Estados para visualização híbrida (preferência persistida por página)
  const [viewMode, setViewModeState] = useState<'cards' | 'table'>(
    () => (localStorage.getItem('parish:viewMode:communities') === 'table' ? 'table' : 'cards'),
  );
  const setViewMode = (mode: 'cards' | 'table') => {
    setViewModeState(mode);
    localStorage.setItem('parish:viewMode:communities', mode);
  };
  const [sortField, setSortField] = useState<'name' | 'city' | 'parish' | 'createdAt'>('name');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [selectedCommunities, setSelectedCommunities] = useState<string[]>([]);
  // O backend nega criar/editar/excluir abaixo desses papéis — a UI não deve
  // oferecer botões que terminam em 403
  const { user: authUser } = useAuth();
  const isAdminRole = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN', 'PARISH_ADMIN'].includes(authUser?.role ?? '');
  const canEditCommunity = isAdminRole || authUser?.role === 'COMMUNITY_COORDINATOR';
  const [filterParish, setFilterParish] = useState('');

  /**
   * Escopo amplo (plataforma ~53 mil comunidades; diocese, centenas): a lista
   * vem paginada do servidor (`page`, `pageSize`, `search` sem acento por
   * nome/cidade), com busca atrasada (debounce). Servidor antigo que ignora
   * `page` devolve a lista inteira — aí a tela volta ao modo local.
   */
  const serverMode = ['SYSTEM_ADMIN', 'DIOCESAN_ADMIN'].includes(authUser?.role ?? '');
  // Plataforma: paróquias do formulário em cascata pela diocese (12,8 mil no total)
  const platformScope = authUser?.role === 'SYSTEM_ADMIN';
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const debouncedSearch = useDebouncedValue(searchTerm.trim(), 350);
  const serverPaged = serverMode && serverTotal !== null;
  const requestSeq = useRef(0);
  const [dioceses, setDioceses] = useState<Diocese[]>([]);
  const [formDioceseId, setFormDioceseId] = useState('');

  const [patronTarget, setPatronTarget] = useState<Community | null>(null);

  /**
   * Filtro por paróquia no escopo amplo: busca paginada no servidor
   * (`/parishes?page=1&search=`, já limitada ao escopo — diocese do
   * DIOCESAN_ADMIN, país do SYSTEM_ADMIN). Independe da cascata do formulário.
   */
  const [filterParishSearch, setFilterParishSearch] = useState('');
  const debouncedFilterParishSearch = useDebouncedValue(filterParishSearch.trim(), 350);
  const [filterParishHits, setFilterParishHits] = useState<Parish[]>([]);
  const [filterParishTotal, setFilterParishTotal] = useState<number | null>(null);
  const [selectedFilterParish, setSelectedFilterParish] = useState<Parish | null>(null);

  // Padroeiros das paróquias — avatar nas opções dos seletores de paróquia (só as listadas)
  const { patronsByEntity: parishPatrons } = usePatronSaints('parish', [
    ...parishes.map((parish) => parish.id),
    ...filterParishHits.map((parish) => parish.id),
    ...(selectedFilterParish ? [selectedFilterParish.id] : []),
  ]);
  const parishOptions = parishes.map((parish) => {
    const patron = parishPatrons[parish.id]?.[0];
    return {
      ...parishOption(parish),
      icon: patron ? <SaintAvatar saint={patron.saint} small /> : undefined,
    };
  });

  useEffect(() => {
    if (!serverMode) return;
    let alive = true;
    api
      .get('/parishes', {
        params: { page: 1, pageSize: FILTER_PARISH_PAGE_SIZE, search: debouncedFilterParishSearch || undefined },
      })
      .then((res) => {
        if (!alive) return;
        if (isPagedResponse<Parish>(res.data)) {
          setFilterParishHits(res.data.items);
          setFilterParishTotal(res.data.total);
        } else {
          // Servidor antigo (ignora `page`): lista inteira; o SearchSelect filtra
          setFilterParishHits(Array.isArray(res.data) ? res.data : []);
          setFilterParishTotal(null);
        }
      })
      .catch(() => {
        if (alive) setFilterParishHits([]);
      });
    return () => {
      alive = false;
    };
  }, [serverMode, debouncedFilterParishSearch]);
  const pickFilterParish = (id: string) => {
    setSelectedFilterParish(id ? filterParishHits.find((parish) => parish.id === id) ?? null : null);
    setFilterParish(id);
  };
  // A paróquia escolhida continua no seletor mesmo fora do resultado da busca atual
  const filterParishOptions = [
    ...(selectedFilterParish && !filterParishHits.some((parish) => parish.id === selectedFilterParish.id)
      ? [selectedFilterParish]
      : []),
    ...filterParishHits,
  ].map((parish) => {
    const patron = parishPatrons[parish.id]?.[0];
    return { ...parishOption(parish), icon: patron ? <SaintAvatar saint={patron.saint} small /> : undefined };
  });
  const filterParishFooter =
    filterParishTotal !== null && filterParishTotal > filterParishHits.length
      ? `${filterParishHits.length} de ${filterParishTotal.toLocaleString('pt-BR')} — digite para refinar a busca`
      : undefined;

  const [formData, setFormData] = useState<CommunityForm>(EMPTY_FORM);
  // Como o formulário estava ao abrir: diferença = alterações não salvas
  const [formBaseline, setFormBaseline] = useState<CommunityForm>(EMPTY_FORM);
  const [geocoding, setGeocoding] = useState(false);
  const [locInput, setLocInput] = useState('');
  // Pino posto por "Localizar pelo endereço" (estimativa) e ainda não tocado/arrastado:
  // gravar coordenada nova marca o pino como conferido, então a pessoa precisa confirmar
  const [addressPin, setAddressPin] = useState<{ rank: number | null } | null>(null);
  const [addressPinOk, setAddressPinOk] = useState(false);
  const salvar = useSubmitLock();
  // Falha ao carregar a lista: mostra o erro com "Tentar de novo" (nunca "nenhuma comunidade")
  const [loadError, setLoadError] = useState<string | null>(null);

  // Sem pino, o mapa abre na cidade da comunidade (cidade + UF), não no Brasil inteiro
  const [mapFallback, setMapFallback] = useState<LatLng | null>(null);
  const cityForMap = useDebouncedValue(
    showModal && formData.latitude == null ? `${formData.city.trim()}|${formData.state}` : '',
    600,
  );
  useEffect(() => {
    const [city, state] = cityForMap.split('|');
    if (!city || city.length < 2 || !state) return;
    let alive = true;
    geocodeAddress({ city, state })
      .then((hit) => {
        if (alive && hit) setMapFallback({ lat: hit.latitude, lng: hit.longitude });
      })
      // Só um atalho de visualização: sem resposta, o mapa fica no Brasil
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [cityForMap]);

  /** O pino passou a ser escolha da pessoa (toque, arrasto, coordenada colada, limpar) */
  const setPinByHand = (latitude: number | null, longitude: number | null) => {
    setFormData((prev) => ({ ...prev, latitude, longitude }));
    setAddressPin(null);
    setAddressPinOk(false);
  };

  useEffect(() => {
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Uma página da lista (escopo amplo). Resposta fora de ordem é descartada. */
  const fetchPage = useCallback(async () => {
    const seq = ++requestSeq.current;
    setListLoading(true);
    setLoadError(null);
    try {
      const { data } = await api.get('/communities', {
        params: {
          page: currentPage,
          pageSize: itemsPerPage,
          search: debouncedSearch || undefined,
          // Filtro por paróquia dentro do escopo (o servidor aceita junto com `page`)
          parishId: filterParish || undefined,
        },
      });
      if (seq !== requestSeq.current) return;
      if (isPagedResponse<Community>(data)) {
        setCommunities(data.items);
        setServerTotal(data.total);
      } else {
        // Servidor sem paginação: lista inteira, filtrada/paginada aqui
        setCommunities(Array.isArray(data) ? data : []);
        setServerTotal(null);
      }
    } catch (error) {
      if (seq === requestSeq.current) setLoadError(getErrorMessage(error, 'Não foi possível carregar as comunidades.'));
    } finally {
      if (seq === requestSeq.current) {
        setListLoading(false);
        setLoading(false);
      }
    }
  }, [currentPage, itemsPerPage, debouncedSearch, filterParish]);

  useEffect(() => {
    if (serverMode) fetchPage();
  }, [serverMode, fetchPage]);

  // Nova busca/filtro volta para a primeira página
  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearch, filterParish]);

  // Cascata da plataforma: paróquias da diocese escolhida no formulário
  useEffect(() => {
    if (!platformScope || !showModal || !formDioceseId) return;
    let cancelled = false;
    const diocese = dioceses.find((d) => d.id === formDioceseId);
    api
      .get('/parishes', { params: { dioceseId: formDioceseId } })
      .then((res) => {
        if (cancelled) return;
        const rows: Parish[] = (Array.isArray(res.data) ? res.data : []).map((parish: any) => ({
          ...parish,
          diocese: parish.diocese ?? (diocese ? { id: diocese.id, name: diocese.name } : undefined),
        }));
        setParishes(rows);
      })
      .catch((error) => {
        if (!cancelled) notify.error(getErrorMessage(error, 'Não foi possível carregar as paróquias da diocese. Tente de novo.'));
      });
    return () => {
      cancelled = true;
    };
  }, [platformScope, showModal, formDioceseId, dioceses]);

  /** Recarrega a lista depois de criar/editar/excluir */
  const refreshList = () => (serverMode ? fetchPage() : fetchData());

  const fetchData = async () => {
    if (serverMode) {
      // Escopo amplo: a lista vem por página (fetchPage); aqui só a fonte das paróquias
      try {
        if (platformScope) {
          const { data } = await api.get('/dioceses');
          setDioceses(Array.isArray(data) ? data : []);
        } else {
          const { data } = await api.get('/parishes');
          setParishes(Array.isArray(data) ? data : []);
        }
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível carregar as paróquias. Tente de novo.'));
      }
      return;
    }
    // Lista e paróquias em separado: falha no seletor de paróquia não esvazia a lista
    setLoadError(null);
    const [communitiesRes, parishesRes] = await Promise.allSettled([api.get('/communities'), api.get('/parishes')]);
    if (communitiesRes.status === 'fulfilled') {
      setCommunities(Array.isArray(communitiesRes.value.data) ? communitiesRes.value.data : []);
    } else {
      setLoadError(getErrorMessage(communitiesRes.reason, 'Não foi possível carregar as comunidades.'));
    }
    if (parishesRes.status === 'fulfilled') {
      setParishes(Array.isArray(parishesRes.value.data) ? parishesRes.value.data : []);
    } else {
      notify.error(getErrorMessage(parishesRes.reason, 'Não foi possível carregar as paróquias.'));
    }
    setLoading(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await salvar.run(async () => {
      if (!formData.parishId) {
        notify.warning('Selecione a paróquia da comunidade.');
        return;
      }

      const { laySacramentRecords, ...communityData } = formData;
      // O pino só vai no PATCH se foi alterado NESTE formulário (comparado com o
      // que estava quando ele abriu). Senão, um ajuste feito em "Minha
      // localização" com o formulário aberto era desfeito ao salvar outro campo.
      const { latitude, longitude, ...semPino } = communityData;
      const pinoMudou = editingCommunity
        ? (latitude ?? null) !== (editingCommunity.latitude ?? null) ||
          (longitude ?? null) !== (editingCommunity.longitude ?? null)
        : latitude != null && longitude != null;
      // Pino gravado conta como conferido pela pessoa: o estimado pelo endereço precisa de confirmação
      if (pinoMudou && latitude != null && addressPin && !addressPinOk) {
        notify.warning(
          'Confira o pino antes de salvar: ele veio do endereço e pode não estar em cima da igreja. Toque no mapa, arraste o pino ou marque "O pino está no lugar certo". Para salvar sem pino, toque em Limpar.',
        );
        return;
      }

      try {
        const token = localStorage.getItem('token');

        if (editingCommunity) {
          const comPino = pinoMudou ? communityData : semPino;
          // Telefone não mexido fica como está gravado (a máscara da tela não reescreve o cadastro)
          const { phone, ...semTelefone } = comPino;
          const corpo = phone === formBaseline.phone ? semTelefone : comPino;
          await axios.patch(
            `${API_URL}/communities/${editingCommunity.id}`,
            // Interruptor de sacramentos por leigos: só PARISH_ADMIN+ (o coordenador não muda)
            isAdminRole ? { ...corpo, laySacramentRecords } : corpo,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          notify.success('Comunidade salva.');
        } else {
          await axios.post(`${API_URL}/communities`, communityData, {
            headers: { Authorization: `Bearer ${token}` },
          });
          notify.success('Comunidade cadastrada.');
        }

        setShowModal(false);
        resetForm();
        refreshList();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Não foi possível salvar a comunidade. Tente de novo.'));
      }
    });
  };

  const handleEdit = (community: Community) => {
    setEditingCommunity(community);
    const loaded: CommunityForm = {
      name: community.name,
      address: community.address,
      city: community.city,
      state: (community.state ?? '').trim().toUpperCase(),
      zipCode: maskCep(community.zipCode),
      phone: phoneInputValue(community.phone),
      email: community.email || '',
      parishId: community.parish?.id ?? community.parishId ?? '',
      latitude: community.latitude ?? null,
      longitude: community.longitude ?? null,
      laySacramentRecords: community.laySacramentRecords === true,
    };
    setFormData(loaded);
    setFormBaseline(loaded);
    setAddressPin(null);
    setAddressPinOk(false);
    // Plataforma: abre a cascata na diocese da paróquia atual
    if (platformScope) setFormDioceseId(community.parish?.diocese?.id ?? '');
    setShowModal(true);
  };

  // Atalho ?edit=<id> (Sugestões dos fiéis): abre o cadastro direto no formulário.
  // A comunidade pode não estar na lista carregada — nesse caso vem do detalhe.
  const [searchParams, setSearchParams] = useSearchParams();
  const editFromUrl = searchParams.get('edit');
  useEffect(() => {
    if (!editFromUrl || loading || !canEditCommunity) return;
    const open = (community: Community) => {
      handleEdit(community);
      const next = new URLSearchParams(searchParams);
      next.delete('edit');
      setSearchParams(next, { replace: true });
    };
    const found = communities.find((c) => c.id === editFromUrl);
    if (found) {
      open(found);
      return;
    }
    axios
      .get(`${API_URL}/communities/${editFromUrl}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
      })
      .then((res) => open(res.data))
      .catch((error) => notify.error(getErrorMessage(error, 'Não foi possível abrir a comunidade do atalho.')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editFromUrl, loading]);

  const handleDelete = async (community: Community) => {
    const confirmed = await confirmAction({
      title: `Excluir a comunidade "${community.name}"?`,
      text: DELETE_CONSEQUENCE,
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;

    try {
      await api.delete(`/communities/${community.id}`);
      notify.success(`Comunidade "${community.name}" excluída.`);
      setSelectedCommunities((prev) => prev.filter((id) => id !== community.id));
      refreshList();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir a comunidade. Tente de novo.'));
    }
  };

  const resetForm = () => {
    setFormData(EMPTY_FORM);
    setFormBaseline(EMPTY_FORM);
    setLocInput('');
    setAddressPin(null);
    setAddressPinOk(false);
    setEditingCommunity(null);
    setFormDioceseId('');
    setMapFallback(null);
  };

  const closeModal = () => {
    // Enquanto salva, o modal fica aberto (o resultado fecha ou mostra o erro)
    if (salvar.busy) return;
    setShowModal(false);
    resetForm();
  };
  const formDirty = JSON.stringify(formData) !== JSON.stringify(formBaseline) || locInput.trim() !== '';
  const dialog = useDialog({ open: showModal, onClose: closeModal, isDirty: formDirty });

  // Uma paróquia só no escopo (administração paroquial): o cadastro já abre com ela escolhida
  const onlyParish = !platformScope && parishes.length === 1 ? parishes[0] : null;
  const openCreate = () => {
    if (onlyParish) {
      const initial: CommunityForm = { ...EMPTY_FORM, parishId: onlyParish.id };
      setFormData(initial);
      setFormBaseline(initial);
    }
    setShowModal(true);
  };

  // Endereço → coordenadas (Nominatim via backend). Posiciona o pino no mapa como
  // estimativa: a pessoa confere (toca/arrasta ou marca) antes de salvar.
  const geocodeFromAddress = async () => {
    if (isAddressTooShort(formData)) {
      notify.warning('Preencha o endereço (rua, cidade, estado) para localizar no mapa.');
      return;
    }
    setGeocoding(true);
    try {
      const hit = await geocodeAddress(formData);
      if (hit) {
        setFormData((prev) => ({ ...prev, latitude: hit.latitude, longitude: hit.longitude }));
        setAddressPin({ rank: hit.rank });
        setAddressPinOk(false);
        const precision = geocodePrecision(hit.rank);
        if (precision.exact) notify.success(precision.message);
        else notify.warning(precision.message);
      } else {
        notify.warning('Endereço não localizado. Posicione o pino manualmente no mapa.');
      }
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível localizar o endereço.'));
    } finally {
      setGeocoding(false);
    }
  };

  // Extrai lat/long de um texto "lat, long" ou de um link do OpenStreetMap
  // (?mlat=..&mlon=.. ou #map=zoom/lat/lon). Google Maps/Places é proibido
  // como fonte de posição (contrato): link do Google é recusado.
  const parseCoords = (input: string): { lat: number; lng: number } | 'google' | null => {
    const s = (input || '').trim();
    if (!s) return null;
    if (/google\.[a-z.]+\/maps|maps\.google\.|goo\.gl\/maps|maps\.app\.goo\.gl/i.test(s)) return 'google';
    const ok = (lat: number, lng: number) =>
      Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)
        ? { lat, lng }
        : null;
    // 1) Pino do OpenStreetMap: mlat=<lat>&mlon=<lon>
    const mlat = s.match(/[?&]mlat=(-?\d{1,3}(?:\.\d+)?)/);
    const mlon = s.match(/[?&]mlon=(-?\d{1,3}(?:\.\d+)?)/);
    if (mlat && mlon) return ok(parseFloat(mlat[1]), parseFloat(mlon[1]));
    // 2) Centro do mapa do OpenStreetMap: #map=<zoom>/<lat>/<lon>
    let m = s.match(/#map=\d{1,2}\/(-?\d{1,3}\.\d+)\/(-?\d{1,3}\.\d+)/);
    if (m) return ok(parseFloat(m[1]), parseFloat(m[2]));
    // 3) Texto simples "lat, long"
    m = s.match(/^\s*(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/);
    if (m) return ok(parseFloat(m[1]), parseFloat(m[2]));
    return null;
  };

  const applyPastedLocation = () => {
    const coords = parseCoords(locInput);
    if (coords === 'google') {
      notify.warning('Links do Google Maps não podem ser usados. Cole as coordenadas "lat, long" ou um link do OpenStreetMap — ou ajuste o pino no mapa.');
      return;
    }
    if (!coords) {
      notify.warning('Cole coordenadas no formato "-25.108, -50.126" ou um link do OpenStreetMap.');
      return;
    }
    setPinByHand(coords.lat, coords.lng);
    setLocInput('');
    notify.success('Coordenadas aplicadas! Confira o pino no mapa.');
  };

  // Filtros (modo local). Paginado no servidor, a busca já veio aplicada lá
  // (sem acento, por nome/cidade) e a ordem é a do servidor (nome).
  const normalizeText = (text: string | null | undefined) =>
    (text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const term = normalizeText(searchTerm.trim());
  const filteredCommunities = serverPaged
    ? communities
    : communities.filter((community) => {
        const matchesSearch =
          !term ||
          normalizeText(community.name).includes(term) ||
          normalizeText(community.city).includes(term) ||
          normalizeText(community.parish?.name).includes(term);
        const matchesParish = !filterParish || community.parish?.id === filterParish;
        return matchesSearch && matchesParish;
      });

  // Ordenação
  const sortedCommunities = serverPaged
    ? filteredCommunities
    : [...filteredCommunities].sort((a, b) => {
        let comparison = 0;
        switch (sortField) {
          case 'name':
            comparison = a.name.localeCompare(b.name);
            break;
          case 'city':
            comparison = (a.city ?? '').localeCompare(b.city ?? '');
            break;
          case 'parish':
            comparison = (a.parish?.name ?? '').localeCompare(b.parish?.name ?? '');
            break;
          case 'createdAt':
            comparison = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
            break;
        }
        return sortDirection === 'asc' ? comparison : -comparison;
      });

  // Paginação (no servidor, `communities` já é a página atual)
  const totalCount = serverPaged ? serverTotal ?? 0 : sortedCommunities.length;
  const totalPages = Math.ceil(totalCount / itemsPerPage);
  const paginatedCommunities = serverPaged
    ? sortedCommunities
    : sortedCommunities.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  // Excluir o último item da última página: volta para a última página que existe
  // (no modo servidor, a troca de página já busca de novo)
  useEffect(() => {
    if (totalPages > 0 && currentPage > totalPages) setCurrentPage(totalPages);
  }, [totalPages, currentPage]);

  // A seleção vale só para o que está na tela: trocar de página, busca, filtro ou modo limpa
  useEffect(() => {
    setSelectedCommunities([]);
  }, [currentPage, debouncedSearch, filterParish, viewMode, itemsPerPage]);

  // Santos padroeiros (vínculo por comunidade): só os da página exibida
  const { patronsByEntity, refresh: refreshPatrons } = usePatronSaints(
    'community',
    paginatedCommunities.map((community) => community.id),
  );

  const handleSort = (field: typeof sortField) => {
    // Paginado no servidor a ordem é a do servidor (nome)
    if (serverPaged) return;
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  /** Cabeçalho ordenável: botão (teclado e leitor de tela) e aria-sort na célula */
  const sortHeader = (field: typeof sortField, label: string) => {
    // Paginado no servidor a ordem é a do servidor (nome): cabeçalho simples
    if (serverPaged) return <th>{label}</th>;
    const active = sortField === field;
    return (
      <th className="sortable" aria-sort={active ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className="communities-sort-btn" onClick={() => handleSort(field)}>
          {label}
          {active && <span aria-hidden="true"> {sortDirection === 'asc' ? '↑' : '↓'}</span>}
        </button>
      </th>
    );
  };

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedCommunities(paginatedCommunities.map((c) => c.id));
    } else {
      setSelectedCommunities([]);
    }
  };

  const handleSelectCommunity = (id: string, checked: boolean) => {
    if (checked) {
      setSelectedCommunities([...selectedCommunities, id]);
    } else {
      setSelectedCommunities(selectedCommunities.filter((cid) => cid !== id));
    }
  };

  const handleBulkDelete = async () => {
    const targets = paginatedCommunities.filter((c) => selectedCommunities.includes(c.id));
    if (targets.length === 0) return;
    const confirmed = await confirmAction({
      title: targets.length === 1 ? `Excluir a comunidade "${targets[0].name}"?` : `Excluir ${targets.length} comunidades?`,
      text:
        targets.length === 1
          ? DELETE_CONSEQUENCE
          : `${namesPreview(targets.map((c) => c.name))}. Elas saem do mapa, do app e das listas do painel. Os membros e os registros ficam guardados; para reativar, fale com o suporte do Parish.`,
      confirmLabel: 'Excluir',
      danger: true,
    });
    if (!confirmed) return;

    // Uma por vez, até o fim: a falha de uma não esconde as que já foram excluídas
    const { done, failed } = await runEach(targets, (community) => api.delete(`/communities/${community.id}`));
    if (done.length > 0) {
      notify.success(done.length === 1 ? '1 comunidade excluída.' : `${done.length} comunidades excluídas.`);
    }
    if (failed.length > 0) {
      const names = namesPreview(failed.map(({ item }) => item.name));
      const reason = getErrorMessage(failed[0].error, 'tente de novo');
      notify.error(
        failed.length === 1
          ? `Não foi possível excluir "${names}": ${reason}`
          : `${failed.length} comunidades não puderam ser excluídas (${names}): ${reason}`,
      );
    }
    setSelectedCommunities([]);
    refreshList();
  };

  // Diocese (centenas de comunidades): exporta a lista inteira, página por página.
  // Plataforma (país inteiro): só a página exibida, e o botão diz isso.
  const exportar = useSubmitLock();
  const exportAll = serverPaged && authUser?.role === 'DIOCESAN_ADMIN';
  const fetchAllForExport = async () => {
    const rows: Community[] = [];
    for (let page = 1; page <= EXPORT_MAX_PAGES; page++) {
      const { data } = await api.get('/communities', {
        params: {
          page,
          pageSize: EXPORT_PAGE_SIZE,
          search: debouncedSearch || undefined,
          parishId: filterParish || undefined,
        },
      });
      if (!isPagedResponse<Community>(data)) return Array.isArray(data) ? (data as Community[]) : rows;
      rows.push(...data.items);
      if (data.items.length === 0 || rows.length >= data.total) break;
    }
    return rows;
  };

  const exportToCSV = () =>
    exportar.run(async () => {
      let rows = sortedCommunities;
      if (exportAll) {
        try {
          rows = await fetchAllForExport();
        } catch (error) {
          notify.error(getErrorMessage(error, 'Não foi possível exportar as comunidades. Tente de novo.'));
          return;
        }
      }
      // Excel pt-BR: ';', BOM UTF-8, datas dd/mm/aaaa
      downloadCsv(
        'comunidades',
        ['Nome', 'Paróquia', 'Diocese', 'Cidade', 'Estado', 'Endereço', 'CEP', 'Telefone', 'Email', 'Leigos registram sacramentos', 'Criada em'],
        rows.map((community) => [
          community.name,
          community.parish?.name ?? '',
          community.parish?.diocese?.name ?? '',
          community.city,
          community.state,
          community.address,
          community.zipCode,
          community.phone || '',
          community.email || '',
          community.laySacramentRecords === true,
          csvInstantDate(community.createdAt),
        ]),
      );
    });
  const exportLabel = exportAll
    ? `Exportar todas (${totalCount.toLocaleString('pt-BR')})`
    : serverPaged
      ? `Exportar esta página (${sortedCommunities.length})`
      : 'Exportar CSV';

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('pt-BR');
  };

  const hasFilter = Boolean(searchTerm.trim() || filterParish);
  const clearFilters = () => {
    setSearchTerm('');
    pickFilterParish('');
  };
  // Vazio de verdade (resposta certa e sem itens): orienta conforme haja busca/filtro ou não
  const emptyList = hasFilter ? (
    <EmptyState
      title="Nenhuma comunidade para essa busca"
      description="Confira o nome digitado ou limpe a busca e o filtro de paróquia."
      action={{ label: 'Limpar busca e filtro', onClick: clearFilters }}
    />
  ) : (
    <EmptyState
      title="Nenhuma comunidade cadastrada ainda"
      description={
        isAdminRole
          ? 'Comece pela igreja matriz: cadastre a primeira comunidade da paróquia.'
          : 'Quando a paróquia cadastrar as comunidades, elas aparecem aqui.'
      }
      action={isAdminRole ? { label: '+ Nova comunidade', onClick: openCreate } : undefined}
    />
  );

  if (loading) {
    return (
      <div className="communities-page">
        <LoadingState label="Carregando comunidades…" />
      </div>
    );
  }

  return (
    <div className="communities-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}><TitleIcon name="comunidade" /> Comunidades</h1>
        {isAdminRole && (
          <button className="btn-primary" onClick={openCreate}>
            + Nova comunidade
          </button>
        )}
      </div>

      <div className="page-controls">
        <div className="filters">
          <input
            type="text"
            placeholder={serverPaged ? 'Buscar por nome ou cidade...' : 'Buscar por nome, cidade ou paróquia...'}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="search-input"
            aria-label="Buscar comunidades"
          />
          {/* Escopo amplo: paróquias buscadas no servidor; filtro enviado como `parishId` */}
          {serverMode ? (
            <SearchSelect
              options={filterParishOptions}
              value={filterParish}
              onChange={pickFilterParish}
              placeholder="Todas as paróquias"
              allOption
              searchPlaceholder="Buscar paróquia ou cidade..."
              onSearchChange={filterParishTotal !== null ? setFilterParishSearch : undefined}
              footer={filterParishFooter}
            />
          ) : parishOptions.length > 1 ? (
            <SearchSelect
              options={parishOptions}
              value={filterParish}
              onChange={setFilterParish}
              placeholder="Todas as paróquias"
              allOption
              searchPlaceholder="Buscar paróquia ou diocese..."
            />
          ) : null}
          {listLoading && <span style={{ alignSelf: 'center', color: 'var(--parish-text-muted)', fontSize: 13 }}>Buscando…</span>}
        </div>

        <div className="view-toggle">
          <button
            className={`view-toggle-btn ${viewMode === 'cards' ? 'active' : ''}`}
            onClick={() => setViewMode('cards')}
          >
            Cartões
          </button>
          <button
            className={`view-toggle-btn ${viewMode === 'table' ? 'active' : ''}`}
            onClick={() => setViewMode('table')}
          >
            Tabela
          </button>
        </div>
      </div>

      {loadError ? (
        <ErrorState message={loadError} onRetry={() => void refreshList()} />
      ) : paginatedCommunities.length === 0 ? (
        listLoading ? <LoadingState compact label="Buscando comunidades…" /> : emptyList
      ) : viewMode === 'cards' ? (
        <div className="communities-grid">
          {paginatedCommunities.map((community) => (
            <div key={community.id} className="entity-card">
              <div className="entity-card-header">
                <div className="entity-monogram" style={{ background: avatarColor(community.name) }}>
                  {initials(community.name)}
                </div>
                <div className="entity-heading">
                  <h3 className="entity-title">{community.name}</h3>
                  <div className="entity-chips">
                    <span className="entity-chip soft-blue">{community.parish?.name}</span>
                    {community.parish?.diocese?.name && (
                      <span className="entity-chip">{community.parish.diocese.name}</span>
                    )}
                    {community.laySacramentRecords && (
                      <span
                        className="entity-chip"
                        title="Coordenador leigo pode registrar sacramentos e emitir certidão"
                      >
                        Leigos registram sacramentos
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="entity-card-body">
                <div className="entity-field">
                  <span className="entity-field-label">Cidade</span>
                  <span className="entity-field-value">{community.city} - {community.state}</span>
                </div>
                <div className="entity-field">
                  <span className="entity-field-label">Endereço</span>
                  <span className="entity-field-value">{community.address}</span>
                </div>
                {community.zipCode && (
                  <div className="entity-field">
                    <span className="entity-field-label">CEP</span>
                    <span className="entity-field-value">{community.zipCode}</span>
                  </div>
                )}
                {community.phone && (
                  <div className="entity-field">
                    <span className="entity-field-label">Telefone</span>
                    <span className="entity-field-value">{formatPhoneDisplay(community.phone)}</span>
                  </div>
                )}
                {community.email && (
                  <div className="entity-field">
                    <span className="entity-field-label">E-mail</span>
                    <span className="entity-field-value">{community.email}</span>
                  </div>
                )}
                <PatronSaintsBadge patrons={patronsByEntity[community.id]} />
              </div>
              <div className="entity-card-footer">
                {canEditCommunity && (
                  <button className="entity-btn primary" onClick={() => handleEdit(community)}>
                    Editar
                  </button>
                )}
                {canEditCommunity && (
                  <button className="entity-btn accent" onClick={() => setPatronTarget(community)}>
                    Padroeiro
                  </button>
                )}
                {isAdminRole && (
                  <button
                    className="entity-btn danger"
                    onClick={() => handleDelete(community)}
                    aria-label={`Excluir ${community.name}`}
                  >
                    Excluir
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="table-container entity-table">
          {/* Ações em lote */}
          <div className="table-actions">
            <div className="bulk-actions" style={selectedCommunities.length === 0 ? { display: 'none' } : undefined}>
              {selectedCommunities.length > 0 && (
                <>
                  <span className="selected-count">
                    {selectedCommunities.length === 1 ? '1 selecionada' : `${selectedCommunities.length} selecionadas`}
                  </span>
                  <button className="btn-bulk-delete" onClick={handleBulkDelete}>
                    Excluir selecionadas
                  </button>
                  <button className="btn-clear-selection" onClick={() => setSelectedCommunities([])}>
                    Limpar seleção
                  </button>
                </>
              )}
            </div>
            <div className="table-controls">
              <button className="btn-export" onClick={() => void exportToCSV()} disabled={exportar.busy}>
                {exportar.busy ? 'Exportando…' : exportLabel}
              </button>
              <select
                value={itemsPerPage}
                onChange={(e) => {
                  setItemsPerPage(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="items-per-page"
                aria-label="Comunidades por página"
              >
                <option value={10}>10 por página</option>
                <option value={25}>25 por página</option>
                <option value={50}>50 por página</option>
                <option value={100}>100 por página</option>
              </select>
            </div>
          </div>

          {/* Tabela */}
          <table className="data-table">
            <thead>
              <tr>
                <th className="checkbox-col">
                  <input
                    type="checkbox"
                    aria-label="Selecionar todas desta página"
                    checked={
                      paginatedCommunities.length > 0 &&
                      paginatedCommunities.every((c) => selectedCommunities.includes(c.id))
                    }
                    onChange={(e) => handleSelectAll(e.target.checked)}
                  />
                </th>
                {sortHeader('name', 'Nome')}
                {sortHeader('parish', 'Paróquia')}
                <th>Diocese</th>
                {sortHeader('city', 'Cidade')}
                <th>Telefone</th>
                <th>E-mail</th>
                <th>Padroeiro</th>
                {sortHeader('createdAt', 'Criada em')}
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {paginatedCommunities.map((community) => (
                <tr key={community.id} className={selectedCommunities.includes(community.id) ? 'selected' : ''}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Selecionar ${community.name}`}
                      checked={selectedCommunities.includes(community.id)}
                      onChange={(e) => handleSelectCommunity(community.id, e.target.checked)}
                    />
                  </td>
                  <td className="name-cell">
                    <strong>{community.name}</strong>
                  </td>
                  <td>
                    <span className="entity-chip soft-blue">{community.parish?.name}</span>
                  </td>
                  <td>{community.parish?.diocese?.name ?? '-'}</td>
                  <td>{community.city} - {community.state}</td>
                  <td>{formatPhoneDisplay(community.phone) || '-'}</td>
                  <td>{community.email || '-'}</td>
                  <td>
                    {patronsByEntity[community.id]?.[0] ? (
                      <span className="patron-cell">
                        <SaintAvatar saint={patronsByEntity[community.id][0].saint} small />
                        {patronsByEntity[community.id][0].saint.name}
                      </span>
                    ) : (
                      '-'
                    )}
                  </td>
                  <td>{formatDate(community.createdAt)}</td>
                  <td className="actions-cell">
                    {canEditCommunity && (
                      <button
                        className="entity-icon-btn"
                        onClick={() => handleEdit(community)}
                        title="Editar"
                        aria-label={`Editar ${community.name}`}
                      >
                        <span aria-hidden="true">✏️</span>
                      </button>
                    )}
                    {canEditCommunity && (
                      <button
                        className="entity-icon-btn"
                        onClick={() => setPatronTarget(community)}
                        title="Padroeiro"
                        aria-label={`Padroeiro de ${community.name}`}
                      >
                        <span aria-hidden="true">🕊️</span>
                      </button>
                    )}
                    {isAdminRole && (
                      <button
                        className="entity-icon-btn danger"
                        onClick={() => handleDelete(community)}
                        title="Excluir"
                        aria-label={`Excluir ${community.name}`}
                      >
                        <span aria-hidden="true">🗑️</span>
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
            onClick={() => setCurrentPage(1)}
            disabled={currentPage === 1}
          >
            «
          </button>
          <button aria-label="Página anterior"
            className="pagination-btn"
            onClick={() => setCurrentPage(currentPage - 1)}
            disabled={currentPage === 1}
          >
            ‹
          </button>
          <span className="pagination-info">
            Página {currentPage} de {totalPages} ({totalCount.toLocaleString('pt-BR')} comunidades)
          </span>
          <button aria-label="Próxima página"
            className="pagination-btn"
            onClick={() => setCurrentPage(currentPage + 1)}
            disabled={currentPage === totalPages}
          >
            ›
          </button>
          <button aria-label="Última página"
            className="pagination-btn"
            onClick={() => setCurrentPage(totalPages)}
            disabled={currentPage === totalPages}
          >
            »
          </button>
        </div>
      )}

      {showModal && (
        <div className="modal-overlay" {...dialog.overlayProps}>
          <div className="modal-content" {...dialog.dialogProps}>
            <ModalCloseButton onClick={closeModal} />
            <h2 {...dialog.titleProps}>{editingCommunity ? 'Editar comunidade' : 'Nova comunidade'}</h2>
            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label htmlFor="comunidade-nome">Nome *</label>
                <input
                  id="comunidade-nome"
                  type="text"
                  required
                  maxLength={200}
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                />
              </div>

              {platformScope && (
                <div className="form-group">
                  <label>Diocese *</label>
                  <SearchSelect
                    options={dioceses.map((diocese) => ({ value: diocese.id, label: diocese.name }))}
                    value={formDioceseId}
                    onChange={(dioceseId) => {
                      setFormDioceseId(dioceseId);
                      setParishes([]);
                      setFormData({ ...formData, parishId: '' });
                    }}
                    placeholder="Selecione a diocese"
                    searchPlaceholder="Buscar diocese..."
                  />
                </div>
              )}

              <div className="form-group">
                <label>Paróquia *</label>
                {onlyParish && formData.parishId === onlyParish.id ? (
                  <p style={{ margin: 0, fontWeight: 600 }}>{onlyParish.name}</p>
                ) : platformScope && !formDioceseId ? (
                  <p style={{ fontSize: 13, color: 'var(--parish-text-muted)', margin: 0 }}>Escolha a diocese para listar as paróquias.</p>
                ) : (
                  <SearchSelect
                    options={parishOptions}
                    value={formData.parishId}
                    onChange={(parishId) => setFormData({ ...formData, parishId })}
                    placeholder="Selecione uma paróquia"
                    searchPlaceholder="Buscar paróquia ou diocese..."
                  />
                )}
              </div>

              <div className="form-group">
                <label htmlFor="comunidade-endereco">Endereço *</label>
                <input
                  id="comunidade-endereco"
                  type="text"
                  required
                  maxLength={300}
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="comunidade-cidade">Cidade *</label>
                  <input
                    id="comunidade-cidade"
                    type="text"
                    required
                    maxLength={120}
                    value={formData.city}
                    onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="comunidade-estado">Estado *</label>
                  <select
                    id="comunidade-estado"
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
                <label htmlFor="comunidade-cep">CEP *</label>
                <input
                  id="comunidade-cep"
                  type="text"
                  inputMode="numeric"
                  autoComplete="postal-code"
                  required
                  pattern="\d{5}-\d{3}"
                  title="Use o formato 00000-000"
                  placeholder="00000-000"
                  value={formData.zipCode}
                  onChange={(e) => setFormData({ ...formData, zipCode: maskCep(e.target.value) })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="comunidade-telefone">Telefone</label>
                <input
                  id="comunidade-telefone"
                  type="tel"
                  inputMode="tel"
                  placeholder="(00) 0000-0000"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: maskBrPhone(e.target.value) })}
                />
              </div>

              <div className="form-group">
                <label htmlFor="comunidade-email">E-mail</label>
                <input
                  id="comunidade-email"
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                />
              </div>

              {/* Registro sacramental por leigos: decisão da paróquia, por comunidade (PARISH_ADMIN+) */}
              {editingCommunity && isAdminRole && (
                <div className="form-group">
                  <label
                    style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', fontWeight: 'normal' }}
                  >
                    <input
                      type="checkbox"
                      checked={formData.laySacramentRecords}
                      onChange={(e) => setFormData({ ...formData, laySacramentRecords: e.target.checked })}
                      style={{ marginTop: 3, width: 16, height: 16, flexShrink: 0 }}
                    />
                    <span>
                      <strong>Coordenador leigo pode registrar sacramentos e emitir certidão</strong>
                      <br />
                      <small style={{ color: 'var(--parish-text-muted)' }}>
                        Desligado (padrão): só a secretaria paroquial e o pároco registram assentos, retificam e
                        emitem certidões desta comunidade. Ligue apenas se o pároco delegou essa tarefa ao
                        coordenador da comunidade.
                      </small>
                    </span>
                  </label>
                </div>
              )}

              <div className="form-group">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <label htmlFor="comunidade-coordenadas" style={{ margin: 0 }}>Localização no mapa</label>
                  <button
                    type="button"
                    className="btn-cancel"
                    style={{ padding: '6px 12px', fontSize: 13 }}
                    onClick={geocodeFromAddress}
                    disabled={geocoding}
                  >
                    {geocoding ? 'Localizando…' : 'Localizar pelo endereço'}
                  </button>
                </div>
                <p style={{ fontSize: 12, color: 'var(--parish-text-muted)', margin: '4px 0 8px' }}>
                  Usado para encontrar as missas mais próximas. Clique no mapa ou arraste o pino para ajustar.
                </p>
                <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <input
                    id="comunidade-coordenadas"
                    type="text"
                    value={locInput}
                    onChange={(e) => setLocInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyPastedLocation(); } }}
                    placeholder='Colar "lat, long" ou link do OpenStreetMap'
                    aria-label="Coordenadas ou link do OpenStreetMap"
                    style={{ flex: 1, minWidth: 220, padding: '8px 10px', fontSize: 13 }}
                  />
                  <button
                    type="button"
                    className="btn-cancel"
                    style={{ padding: '6px 14px', fontSize: 13 }}
                    onClick={applyPastedLocation}
                  >
                    Aplicar
                  </button>
                </div>
                <p style={{ fontSize: 12, color: 'var(--parish-text-muted)', margin: '0 0 8px' }}>
                  Dica: no openstreetmap.org, clique com o botão direito no ponto exato → "Mostrar endereço" e copie as
                  coordenadas, ou cole o link da barra de endereço. Não use posições do Google Maps.
                </p>
                <MapPicker
                  value={
                    formData.latitude != null && formData.longitude != null
                      ? { lat: formData.latitude, lng: formData.longitude }
                      : null
                  }
                  onChange={(lat, lng) => setPinByHand(lat, lng)}
                  fallbackCenter={mapFallback}
                />
                <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, color: 'var(--parish-text-muted)' }}>
                    {formData.latitude != null && formData.longitude != null
                      ? `Lat ${formData.latitude.toFixed(6)}, Long ${formData.longitude.toFixed(6)}`
                      : 'Nenhuma coordenada definida'}
                  </span>
                  {formData.latitude != null && (
                    <button
                      type="button"
                      className="btn-cancel"
                      style={{ padding: '4px 10px', fontSize: 12 }}
                      onClick={() => setPinByHand(null, null)}
                    >
                      Limpar
                    </button>
                  )}
                </div>
                {addressPin && formData.latitude != null && (
                  <div className="communities-pin-check" role="status">
                    <p>
                      ⚠ {geocodePrecision(addressPin.rank).message} O pino veio do endereço: ao salvar, ele passa a
                      valer como localização conferida da igreja.
                    </p>
                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: 0, cursor: 'pointer', fontWeight: 'normal', color: 'inherit' }}>
                      <input
                        type="checkbox"
                        checked={addressPinOk}
                        onChange={(e) => setAddressPinOk(e.target.checked)}
                        style={{ marginTop: 3, width: 16, height: 16, flexShrink: 0 }}
                      />
                      <span>
                        <strong>O pino está no lugar certo</strong> — conferi no mapa e ele está em cima da igreja.
                      </span>
                    </label>
                  </div>
                )}
              </div>

              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={closeModal} disabled={salvar.busy}>
                  Cancelar
                </button>
                <SubmitButton className="btn-submit" busy={salvar.busy}>
                  {editingCommunity ? 'Salvar' : 'Cadastrar'}
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}

      {patronTarget && (
        <PatronSaintsManager
          level="community"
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

export default CommunitiesPage;
