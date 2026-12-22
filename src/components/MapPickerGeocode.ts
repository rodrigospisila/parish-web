import api from '../services/api';

/**
 * Endereço → pino (GET /geocoding/search, Nominatim via backend), usado pelos
 * formulários que põem a igreja no mapa (Comunidades e Minha localização).
 *
 * O resultado é sempre uma ESTIMATIVA: pode cair no centro da cidade ou no meio
 * da rua. Quem chama não deve tratá-lo como pino conferido sem a pessoa tocar ou
 * arrastar o pino (ou confirmar que ele está em cima da igreja).
 */

export interface AddressParts {
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
}

export interface GeocodeHit {
  latitude: number;
  longitude: number;
  /** place_rank do Nominatim: 26–27 = rua, 28+ = número/edifício, abaixo = bairro/cidade */
  rank: number | null;
}

/** Endereço curto demais para buscar (menos de 3 letras no total). */
export const isAddressTooShort = (parts: AddressParts) =>
  [parts.address, parts.city, parts.state, parts.zipCode]
    .map((part) => (part ?? '').trim())
    .filter(Boolean)
    .join(', ').length < 3;

const firstHit = (data: unknown): GeocodeHit | null => {
  const best = Array.isArray(data) ? data[0] : null;
  if (!best) return null;
  const latitude = Number(best.latitude);
  const longitude = Number(best.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const rank = Number(best.rank);
  return { latitude, longitude, rank: best.rank != null && Number.isFinite(rank) ? rank : null };
};

/**
 * Busca estruturada (rua + cidade + UF) quando há rua e cidade — o CEP e o resto
 * do texto costumam derrubar a busca livre. Sem resultado, tenta a busca livre
 * com o endereço inteiro. Erros (ex.: 503 do provedor) sobem para quem chamou.
 */
export async function geocodeAddress(parts: AddressParts): Promise<GeocodeHit | null> {
  const street = (parts.address ?? '').trim();
  const city = (parts.city ?? '').trim();
  const state = (parts.state ?? '').trim();
  if (street.length >= 3 && city.length >= 2) {
    const { data } = await api.get('/geocoding/search', { params: { street, city, state: state || undefined } });
    const hit = firstHit(data);
    if (hit) return hit;
  }
  const q = [street, city, state, (parts.zipCode ?? '').trim()].filter(Boolean).join(', ');
  const { data } = await api.get('/geocoding/search', { params: { q } });
  return firstHit(data);
}

/** O quanto o resultado chegou perto da igreja, em português simples. */
export function geocodePrecision(rank: number | null): { exact: boolean; message: string } {
  if (rank != null && rank >= 28) {
    return {
      exact: true,
      message: 'Endereço encontrado. Confira se o pino está em cima da igreja e arraste-o se precisar.',
    };
  }
  if (rank != null && rank >= 26) {
    return { exact: false, message: 'Achamos só a rua. Arraste o pino até a porta da igreja.' };
  }
  return { exact: false, message: 'Só achamos a cidade ou o bairro. Arraste o pino até a igreja.' };
}
