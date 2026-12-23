import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import api from '../../services/api';
import type { DemoPrefill } from './DemoRequestForm';

/**
 * "Encontre sua paróquia" no site: não há busca de paróquia por nome na API
 * pública, então a busca reaproveita o mapa público — cidade/bairro pelo
 * geocodificador (GET /public/map/geocode) e as igrejas em volta
 * (GET /public/map/nearby), agrupadas por paróquia. "Esta paróquia é minha"
 * leva à reivindicação (/reivindicar/:parishId, sempre aprovada pela equipe
 * do Parish); "Quero uma demonstração" abre o pedido de demonstração já com a
 * paróquia (o Lead leva o parishId).
 */

interface GeoHit {
  latitude: number;
  longitude: number;
  label: string;
  /** place_rank do geocodificador: maior = lugar mais específico (cidade > centro do município). */
  rank?: number | null;
}

interface NearbyCommunity {
  id: string;
  name: string;
  city: string;
  state: string;
  distanceKm: number | null;
  /** Pino no centro da cidade/povoado: a distância não diz onde a igreja fica. */
  approximate?: boolean;
  parish: { id: string; name: string } | null;
}

interface ParishGroup {
  id: string;
  name: string;
  city: string;
  state: string;
  distanceKm: number | null;
  /** Todas as igrejas da paróquia têm pino aproximado. */
  approximate: boolean;
  communities: string[];
}

const RAIO_KM = 12;
/** Teto do servidor para o mapa público: com os pinos aproximados, cidade grande passa de 150 igrejas. */
const LIMITE_IGREJAS = 500;
/** A partir de quantas paróquias aparece o filtro pelo nome. */
const FILTRO_A_PARTIR_DE = 8;

const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Junta as igrejas por paróquia, da mais perto à mais longe. */
function agrupar(rows: NearbyCommunity[]): ParishGroup[] {
  const map = new Map<string, ParishGroup>();
  for (const c of rows) {
    if (!c?.parish?.id) continue;
    const g = map.get(c.parish.id);
    if (g) {
      g.communities.push(c.name);
      if (!c.approximate) g.approximate = false;
      if (c.distanceKm !== null && (g.distanceKm === null || c.distanceKm < g.distanceKm)) g.distanceKm = c.distanceKm;
    } else {
      map.set(c.parish.id, {
        id: c.parish.id,
        name: c.parish.name,
        city: c.city,
        state: c.state,
        distanceKm: c.distanceKm,
        approximate: c.approximate === true,
        communities: [c.name],
      });
    }
  }
  return [...map.values()].sort((a, b) => (a.distanceKm ?? 999) - (b.distanceKm ?? 999));
}

/** Lugares com o mesmo rótulo (ex.: município e cidade): fica o mais específico (maior rank). */
function juntarLugaresIguais(hits: GeoHit[]): GeoHit[] {
  const porRotulo = new Map<string, GeoHit>();
  for (const h of hits) {
    const chave = semAcento(h.label.trim());
    const atual = porRotulo.get(chave);
    if (!atual || (h.rank ?? -1) > (atual.rank ?? -1)) porRotulo.set(chave, h);
  }
  return hits.filter((h) => porRotulo.get(semAcento(h.label.trim())) === h);
}

/** Última busca desta aba: quem vai para /reivindicar e volta pelo navegador reencontra a lista. */
const CHAVE_BUSCA = 'parish:landing-busca';

interface BuscaSalva {
  q: string;
  lugar: GeoHit;
  paroquias: ParishGroup[];
  truncado: boolean;
}

function lerBuscaSalva(): BuscaSalva | null {
  try {
    const raw = sessionStorage.getItem(CHAVE_BUSCA);
    const b: unknown = raw ? JSON.parse(raw) : null;
    if (!b || typeof b !== 'object') return null;
    const s = b as Partial<BuscaSalva>;
    if (typeof s.q !== 'string' || !s.lugar || typeof s.lugar.label !== 'string' || !Array.isArray(s.paroquias)) return null;
    return { q: s.q, lugar: s.lugar, paroquias: s.paroquias, truncado: s.truncado === true };
  } catch {
    return null;
  }
}

function salvarBusca(busca: BuscaSalva) {
  try {
    sessionStorage.setItem(CHAVE_BUSCA, JSON.stringify(busca));
  } catch {
    // Sem sessionStorage (ou cheio): a busca só não volta ao retornar à página
  }
}

const km = (v: number | null) => (v === null ? '' : v < 1 ? 'menos de 1 km' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km`);

interface Props {
  onPick: (prefill: DemoPrefill) => void;
  appLinks?: { iosUrl?: string | null; androidUrl?: string | null } | null;
}

const LandingFindParish: React.FC<Props> = ({ onPick, appLinks }) => {
  const [salva] = useState(lerBuscaSalva);
  const [q, setQ] = useState(salva?.q ?? '');
  const [lugares, setLugares] = useState<GeoHit[] | null>(null);
  const [lugar, setLugar] = useState<GeoHit | null>(salva?.lugar ?? null);
  const [paroquias, setParoquias] = useState<ParishGroup[] | null>(salva?.paroquias ?? null);
  const [truncado, setTruncado] = useState(salva?.truncado ?? false);
  const [filtro, setFiltro] = useState('');
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState('');

  const erroDeRede = (e: unknown) =>
    axios.isAxiosError(e) && e.response?.status === 429
      ? 'Muitas buscas seguidas. Espere um minuto e tente de novo.'
      : 'A busca não respondeu agora. Tente de novo em instantes.';

  const buscarIgrejas = async (hit: GeoHit) => {
    setLugar(hit);
    setLugares(null);
    setCarregando(true);
    setErro('');
    setFiltro('');
    try {
      // approx=1: a lista é por paróquia, então igreja com pino no centro da cidade também conta
      const { data } = await api.get('/public/map/nearby', {
        params: { lat: hit.latitude, lng: hit.longitude, radiusKm: RAIO_KM, days: 1, limit: LIMITE_IGREJAS, approx: 1 },
        timeout: 15_000,
      });
      const rows: NearbyCommunity[] = Array.isArray(data?.communities) ? data.communities : [];
      const grupos = agrupar(rows);
      setParoquias(grupos);
      setTruncado(data?.truncated === true);
      salvarBusca({ q: q.trim() || hit.label, lugar: hit, paroquias: grupos, truncado: data?.truncated === true });
    } catch (e) {
      setParoquias(null);
      setTruncado(false);
      setErro(erroDeRede(e));
    } finally {
      setCarregando(false);
    }
  };

  const buscar = async (e: React.FormEvent) => {
    e.preventDefault();
    const texto = q.trim();
    if (texto.length < 3) {
      setErro('Digite ao menos 3 letras da cidade ou do bairro.');
      return;
    }
    setErro('');
    setCarregando(true);
    setParoquias(null);
    setTruncado(false);
    setLugar(null);
    try {
      const { data } = await api.get('/public/map/geocode', { params: { q: texto }, timeout: 15_000 });
      const hits: GeoHit[] = juntarLugaresIguais(
        (Array.isArray(data) ? data : []).filter(
          (h: any) => h && Number.isFinite(h.latitude) && Number.isFinite(h.longitude) && typeof h.label === 'string',
        ),
      ).slice(0, 5);
      if (hits.length === 0) {
        setLugares([]);
        setCarregando(false);
        return;
      }
      if (hits.length === 1) {
        await buscarIgrejas(hits[0]);
        return;
      }
      setLugares(hits);
      setCarregando(false);
    } catch (err) {
      setLugares(null);
      setErro(erroDeRede(err));
      setCarregando(false);
    }
  };

  /** Lugar sem igreja cadastrada (ou não encontrado): leva ao pedido de demonstração já com a cidade */
  const pedirInclusao = (onde: string) =>
    onPick({
      city: onde.split(',')[0].trim() || undefined,
      message: `Não achei a minha paróquia na busca por "${onde}". Quero incluí-la no Parish.`,
    });

  const termo = semAcento(filtro.trim());
  const paroquiasVisiveis = paroquias
    ? termo
      ? paroquias.filter((p) => semAcento(p.name).includes(termo))
      : paroquias
    : [];

  return (
    <div className="lp-find">
      <form className="lp-find-form" onSubmit={buscar} role="search">
        <label htmlFor="lp-find-q" className="lp-sr">
          Cidade ou bairro
        </label>
        <input
          id="lp-find-q"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Digite a cidade ou o bairro (ex.: Ponta Grossa, PR)"
          maxLength={120}
          autoComplete="address-level2"
        />
        <button type="submit" className="lp-btn lp-btn-primary" disabled={carregando}>
          {carregando ? 'Buscando…' : 'Buscar'}
        </button>
      </form>

      {erro && (
        <p className="lp-form-erro" role="alert">
          {erro}
        </p>
      )}

      <div aria-live="polite">
        {lugares && lugares.length === 0 && (
          <>
            <p className="lp-muted">Não achamos esse lugar. Tente só o nome da cidade e a UF.</p>
            <button type="button" className="lp-btn lp-btn-outline lp-btn-mini" onClick={() => pedirInclusao(q.trim())}>
              Pedir para incluir minha paróquia
            </button>
          </>
        )}
        {lugares && lugares.length > 1 && (
          <div className="lp-find-lugares">
            <p className="lp-muted">Qual destes lugares?</p>
            <ul>
              {lugares.map((h, i) => (
                <li key={`${h.latitude},${h.longitude},${i}`}>
                  <button type="button" className="lp-find-lugar" onClick={() => void buscarIgrejas(h)}>
                    {h.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {paroquias && lugar && (
          <>
            <p className="lp-muted">
              {paroquias.length
                ? `${paroquias.length} ${paroquias.length === 1 ? 'paróquia' : 'paróquias'} com igrejas a até ${RAIO_KM} km de ${lugar.label.split(',')[0]}:`
                : `Nenhuma igreja cadastrada a até ${RAIO_KM} km deste ponto. Peça e nós incluímos a sua paróquia.`}
            </p>
            {paroquias.length === 0 && (
              <button type="button" className="lp-btn lp-btn-primary lp-btn-mini" onClick={() => pedirInclusao(lugar.label)}>
                Pedir para incluir minha paróquia
              </button>
            )}
            {truncado && (
              <p className="lp-muted">Há mais igrejas nesta região. Se não achar a sua paróquia, busque pelo bairro.</p>
            )}
            {paroquias.length > FILTRO_A_PARTIR_DE && (
              <div className="lp-find-filtro">
                <label htmlFor="lp-find-filtro">Filtrar pelo nome da paróquia</label>
                <input
                  id="lp-find-filtro"
                  type="search"
                  value={filtro}
                  onChange={(e) => setFiltro(e.target.value)}
                  placeholder="Ex.: Santa Rita"
                  maxLength={80}
                  autoComplete="off"
                />
              </div>
            )}
            {paroquiasVisiveis.length === 0 && paroquias.length > 0 && (
              <p className="lp-muted">
                Nenhuma paróquia com esse nome nesta região.{' '}
                <button type="button" className="lp-find-limpar" onClick={() => setFiltro('')}>
                  Limpar o filtro
                </button>
              </p>
            )}
            {paroquiasVisiveis.length > 0 && (
              <ul className={`lp-find-lista${paroquiasVisiveis.length > FILTRO_A_PARTIR_DE ? ' lp-find-lista--longa' : ''}`}>
                {paroquiasVisiveis.map((p) => (
                  <li key={p.id} className="lp-find-item">
                    <div>
                      <strong>{p.name}</strong>
                      <span className="lp-find-sub">
                        {p.city}/{p.state}
                        {p.approximate ? ' · localização aproximada' : p.distanceKm !== null ? ` · ${km(p.distanceKm)}` : ''} ·{' '}
                        {p.communities.length} {p.communities.length === 1 ? 'igreja' : 'igrejas'}
                      </span>
                    </div>
                    <div className="lp-find-acoes">
                      <Link to={`/reivindicar/${encodeURIComponent(p.id)}`} className="lp-btn lp-btn-primary lp-btn-mini">
                        Esta paróquia é minha
                      </Link>
                      <button
                        type="button"
                        className="lp-btn lp-btn-outline lp-btn-mini"
                        onClick={() =>
                          onPick({
                            parishId: p.id,
                            parishName: p.name,
                            city: p.city,
                            state: p.state,
                            message: 'Quero conhecer o Parish para esta paróquia.',
                          })
                        }
                      >
                        Quero uma demonstração
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      <p className="lp-muted lp-find-rodape">
        {appLinks?.iosUrl || appLinks?.androidUrl
          ? 'É fiel e quer ver os horários de missa? Eles estão no app Parish: '
          : 'É fiel? O app Parish com os horários de missa está chegando às lojas.'}
        {appLinks?.iosUrl && (
          <a href={appLinks.iosUrl} target="_blank" rel="noopener noreferrer">
            iPhone
          </a>
        )}
        {appLinks?.iosUrl && appLinks?.androidUrl && ' · '}
        {appLinks?.androidUrl && (
          <a href={appLinks.androidUrl} target="_blank" rel="noopener noreferrer">
            Android
          </a>
        )}
      </p>
    </div>
  );
};

export default LandingFindParish;
