import React, { useEffect } from 'react';
import { MapContainer, Marker, useMapEvents, useMap } from 'react-leaflet';
import BaseMapLayers from './BaseMapLayers';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';

// Corrige os ícones padrão do Leaflet quando empacotado pelo Vite
const DefaultIcon = L.icon({
  iconUrl: markerIcon,
  iconRetinaUrl: markerIcon2x,
  shadowUrl: markerShadow,
  iconSize: [25, 41],
  iconAnchor: [12, 41],
});
L.Marker.prototype.options.icon = DefaultIcon;

export interface LatLng {
  lat: number;
  lng: number;
}

interface MapPickerProps {
  value: LatLng | null;
  onChange: (lat: number, lng: number) => void;
  height?: number;
  /** Sem pino: onde abrir o mapa (cidade da comunidade, igreja vizinha). Sem isso, o Brasil. */
  fallbackCenter?: LatLng | null;
}

// Centro padrão: Brasil (quando ainda não há coordenada nem dica de onde fica)
const DEFAULT_CENTER: LatLng = { lat: -15.78, lng: -47.93 };
const FALLBACK_ZOOM = 13;

const ClickHandler: React.FC<{ onChange: (lat: number, lng: number) => void }> = ({ onChange }) => {
  useMapEvents({
    click(e) {
      onChange(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
};

const Recenter: React.FC<{ value: LatLng | null; fallback: LatLng | null }> = ({ value, fallback }) => {
  const map = useMap();
  useEffect(() => {
    if (value) {
      map.setView([value.lat, value.lng], Math.max(map.getZoom(), 15));
    }
  }, [value?.lat, value?.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  // A dica de onde fica pode chegar depois de o mapa abrir (busca pela cidade)
  useEffect(() => {
    if (!value && fallback) map.setView([fallback.lat, fallback.lng], FALLBACK_ZOOM);
  }, [fallback?.lat, fallback?.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
};

/**
 * A roda do mouse só dá zoom depois de apertar o botão no mapa (clicar ou
 * começar a arrastar) e volta a rolar a página quando o cursor sai dele (o
 * mapa fica no meio de telas que rolam).
 */
const WheelZoomOnFocus: React.FC = () => {
  const map = useMap();
  useEffect(() => {
    const container = map.getContainer();
    const enable = () => map.scrollWheelZoom.enable();
    const disable = () => map.scrollWheelZoom.disable();
    // 'mousedown', e não 'click': arrastar o mapa religa o zoom sem precisar de
    // um clique, que moveria o pino. O 'focus' não serve para isso: o contêiner
    // continua focado depois do 'mouseout' e não dispara de novo.
    map.on('mousedown', enable);
    map.on('mouseout', disable);
    // Foco pelo teclado (Tab) também libera; sair do mapa desliga
    container.addEventListener('focus', enable);
    container.addEventListener('blur', disable);
    return () => {
      map.off('mousedown', enable);
      map.off('mouseout', disable);
      container.removeEventListener('focus', enable);
      container.removeEventListener('blur', disable);
    };
  }, [map]);
  return null;
};

/**
 * Mini-mapa de seleção de coordenadas (Leaflet), com alternador Mapa | Satélite.
 * Clique no mapa ou arraste o pino para definir a posição. O zoom pela roda
 * do mouse liga ao clicar ou arrastar o mapa; os botões + e − funcionam sempre.
 */
const MapPicker: React.FC<MapPickerProps> = ({ value, onChange, height = 260, fallbackCenter = null }) => {
  const center = value ?? fallbackCenter ?? DEFAULT_CENTER;
  return (
    // isolation: as camadas do Leaflet (z-index 400+) não passam por cima do
    // rodapé fixo e do × do modal enquanto o formulário rola
    <div style={{ height, borderRadius: 10, overflow: 'hidden', border: '1px solid var(--parish-border)', isolation: 'isolate' }}>
      <MapContainer
        center={[center.lat, center.lng]}
        zoom={value ? 15 : fallbackCenter ? FALLBACK_ZOOM : 4}
        style={{ height: '100%', width: '100%' }}
        scrollWheelZoom={false}
      >
        <BaseMapLayers />
        <ClickHandler onChange={onChange} />
        <WheelZoomOnFocus />
        <Recenter value={value} fallback={fallbackCenter} />
        {value && (
          <Marker
            position={[value.lat, value.lng]}
            draggable
            eventHandlers={{
              dragend: (e) => {
                const pos = (e.target as L.Marker).getLatLng();
                onChange(pos.lat, pos.lng);
              },
            }}
          />
        )}
      </MapContainer>
    </div>
  );
};

export default MapPicker;
