import React, { useState, useEffect, useCallback, useId } from 'react';
import api, { getErrorMessage } from '../services/api';
import { notify, confirm } from '../services/notification.service';
import SaintAvatar from './SaintAvatar';
import { useDialog, ModalCloseButton, useSubmitLock, SubmitButton, useLatestRequest, LoadingState } from './ui';
import '../pages/modules/ModulePages.css';

/**
 * Gerenciador de santos padroeiros de uma entidade (diocese, paróquia ou
 * comunidade). Abre como modal a partir do card da entidade: lista os
 * padroeiros vinculados, vincula um santo do catálogo e remove vínculos.
 */

export type PatronLevel = 'diocese' | 'parish' | 'community';

export interface PatronSaint {
  id: string; // id do vínculo (SaintPatronage)
  isPrimary: boolean;
  notes?: string | null;
  saint: { id: string; name: string; imageUrl?: string | null; feastMonth?: number | null; feastDay?: number | null };
}

interface CatalogSaint {
  id: string;
  name: string;
  imageUrl?: string | null;
  feastMonth?: number | null;
  feastDay?: number | null;
  patronOf?: string | null;
}

const MONTHS_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

function feastShort(saint: { feastMonth?: number | null; feastDay?: number | null }): string | null {
  if (!saint.feastMonth || !saint.feastDay) return null;
  return `${String(saint.feastDay).padStart(2, '0')} ${MONTHS_SHORT[saint.feastMonth - 1]}`;
}

/** Busca sem acento: "jose" encontra "José". */
function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

interface PatronSaintsManagerProps {
  level: PatronLevel;
  entityId: string;
  entityName: string;
  /** Chamado ao fechar; sinaliza se houve alteração (para a página recarregar os cards) */
  onClose: (changed: boolean) => void;
}

const LEVEL_PARAM: Record<PatronLevel, string> = {
  diocese: 'dioceseId',
  parish: 'parishId',
  community: 'communityId',
};

/** Teto de ids por consulta em GET /saints/patronages?level=&ids= (API) */
const PATRONAGE_IDS_PER_REQUEST = 200;

type PatronageRow = PatronSaint & { dioceseId?: string | null; parishId?: string | null; communityId?: string | null };

/**
 * Padroados de um nível agrupados por entidade — para as páginas exibirem o
 * padroeiro nos cards sem uma chamada por card. Com `ids` (os itens exibidos),
 * pede só os vínculos dessas entidades; sem `ids`, o nível inteiro (a API
 * limita a 2.000 vínculos).
 */
export function usePatronSaints(level: PatronLevel, ids?: readonly string[]) {
  const [patronsByEntity, setPatronsByEntity] = useState<Record<string, PatronSaint[]>>({});
  // Chave estável: a mesma lista (em qualquer ordem) não refaz a busca a cada render
  const idsKey = ids ? Array.from(new Set(ids.filter(Boolean))).sort().join(',') : null;
  const latest = useLatestRequest();

  const refresh = useCallback(async () => {
    const isLatest = latest();
    try {
      let rows: PatronageRow[] = [];
      if (idsKey === null) {
        const res = await api.get('/saints/patronages', { params: { level } });
        rows = Array.isArray(res.data) ? res.data : [];
      } else if (idsKey) {
        const all = idsKey.split(',');
        const chunks: string[][] = [];
        for (let i = 0; i < all.length; i += PATRONAGE_IDS_PER_REQUEST) {
          chunks.push(all.slice(i, i + PATRONAGE_IDS_PER_REQUEST));
        }
        const responses = await Promise.all(
          chunks.map((chunk) => api.get('/saints/patronages', { params: { level, ids: chunk.join(',') } })),
        );
        rows = responses.flatMap((res) => (Array.isArray(res.data) ? res.data : []));
      }
      if (!isLatest()) return;
      const map: Record<string, PatronSaint[]> = {};
      const seen = new Set<string>();
      for (const p of rows) {
        const key = p.dioceseId ?? p.parishId ?? p.communityId;
        // Servidor antigo ignora `ids` e devolve o nível inteiro em cada consulta
        if (!key || seen.has(p.id)) continue;
        seen.add(p.id);
        (map[key] ??= []).push(p);
      }
      setPatronsByEntity(map);
    } catch {
      if (isLatest()) setPatronsByEntity({});
    }
  }, [level, idsKey, latest]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { patronsByEntity, refresh };
}

/** Chips com avatar + nome dos padroeiros de uma entidade (para os cards). */
export const PatronSaintsBadge: React.FC<{ patrons?: PatronSaint[] }> = ({ patrons }) => {
  if (!patrons?.length) return null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', margin: '0.5rem 0' }}>
      {patrons.map((p) => (
        <span
          key={p.id}
          title={p.isPrimary ? 'Padroeiro principal' : 'Co-padroeiro'}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.4rem',
            background: '#f4f6f8',
            borderRadius: 20,
            padding: '0.15rem 0.65rem 0.15rem 0.15rem',
            fontSize: '0.82rem',
            color: '#444',
          }}
        >
          <SaintAvatar saint={p.saint} small />
          🕊️ {p.saint.name}
        </span>
      ))}
    </div>
  );
};

const PatronSaintsManager: React.FC<PatronSaintsManagerProps> = ({ level, entityId, entityName, onClose }) => {
  const [loading, setLoading] = useState(true);
  const [patronages, setPatronages] = useState<PatronSaint[]>([]);
  const [catalog, setCatalog] = useState<CatalogSaint[]>([]);
  const [changed, setChanged] = useState(false);
  const [form, setForm] = useState({ saintId: '', isPrimary: true });
  const [search, setSearch] = useState('');
  const vincular = useSubmitLock();
  const uid = useId();
  const close = () => onClose(changed);
  // Santo escolhido e ainda não vinculado: o fundo não fecha e o Esc pergunta
  const dialog = useDialog({ open: true, onClose: close, isDirty: Boolean(form.saintId) });

  const fetchPatronages = useCallback(async () => {
    try {
      const res = await api.get('/saints/patronages', { params: { [LEVEL_PARAM[level]]: entityId } });
      setPatronages(res.data);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao carregar padroeiros'));
    } finally {
      setLoading(false);
    }
  }, [level, entityId]);

  useEffect(() => {
    fetchPatronages();
    api.get('/saints').then((res) => setCatalog(res.data)).catch(() => setCatalog([]));
  }, [fetchPatronages]);

  const handleLink = async (e: React.FormEvent) => {
    e.preventDefault();
    await vincular.run(async () => {
      if (!form.saintId) return;
      try {
        await api.post(`/saints/${form.saintId}/patronages`, {
          [LEVEL_PARAM[level]]: entityId,
          isPrimary: form.isPrimary,
        });
        notify.success('Padroeiro vinculado!');
        setForm({ saintId: '', isPrimary: false });
        setSearch('');
        setChanged(true);
        fetchPatronages();
      } catch (error) {
        notify.error(getErrorMessage(error, 'Erro ao vincular padroeiro'));
      }
    });
  };

  const handleUnlink = async (patronage: PatronSaint) => {
    const confirmed = await confirm.delete(`o vínculo com ${patronage.saint.name}`);
    if (!confirmed) return;
    try {
      await api.delete(`/saints/patronages/${patronage.id}`);
      notify.success('Vínculo removido.');
      setChanged(true);
      fetchPatronages();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao remover vínculo'));
    }
  };

  const linkedIds = new Set(patronages.map((p) => p.saint.id));
  const feast = (saint: PatronSaint['saint']) =>
    saint.feastMonth && saint.feastDay
      ? `${String(saint.feastDay).padStart(2, '0')}/${String(saint.feastMonth).padStart(2, '0')}`
      : null;

  return (
    <div className="module-modal-overlay" {...dialog.overlayProps}>
      <div className="module-modal" {...dialog.dialogProps}>
        <ModalCloseButton onClick={close} />
        <h2 {...dialog.titleProps}>🕊️ Padroeiros — {entityName}</h2>

        {loading ? (
          <LoadingState compact label="Carregando padroeiros…" />
        ) : (
          <>
            {patronages.length === 0 && (
              <p style={{ color: 'var(--parish-text-muted)', marginBottom: '1rem' }}>Nenhum santo vinculado ainda.</p>
            )}
            {patronages.map((patronage) => (
              <div
                key={patronage.id}
                style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.5rem 0', borderBottom: '1px solid #f0f0f0' }}
              >
                <SaintAvatar saint={patronage.saint} small />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong>{patronage.saint.name}</strong>
                  <div style={{ fontSize: '0.82rem', color: 'var(--parish-text-muted)' }}>
                    {patronage.isPrimary ? 'Padroeiro principal' : 'Co-padroeiro'}
                    {feast(patronage.saint) ? ` · festa ${feast(patronage.saint)}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-small danger"
                  onClick={() => handleUnlink(patronage)}
                  aria-label={`Remover ${patronage.saint.name}`}
                >
                  Remover
                </button>
              </div>
            ))}
          </>
        )}

        <form onSubmit={handleLink} style={{ marginTop: '1.25rem' }}>
          <div className="form-group">
            <label htmlFor={`${uid}-busca`}>Vincular santo do catálogo</label>
            <input
              id={`${uid}-busca`}
              type="text"
              className="saint-picker-search"
              placeholder="Buscar santo... (ex.: rita, aparecida)"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="saint-picker-list">
              {(() => {
                const available = catalog
                  .filter((s) => !linkedIds.has(s.id))
                  .filter((s) => !search.trim() || normalize(s.name).includes(normalize(search)))
                  .sort((a, b) => a.name.localeCompare(b.name));
                if (available.length === 0) {
                  return <div className="saint-picker-empty">Nenhum santo encontrado para "{search}".</div>;
                }
                return available.map((s) => {
                  const selected = form.saintId === s.id;
                  const meta = [feastShort(s) ? `festa ${feastShort(s)}` : null, s.patronOf ? `padroeiro(a) ${s.patronOf}` : null]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className={`saint-picker-item ${selected ? 'selected' : ''}`}
                      aria-pressed={selected}
                      onClick={() => setForm({ ...form, saintId: selected ? '' : s.id })}
                    >
                      <SaintAvatar saint={s} small />
                      <span className="picker-info">
                        <span className="picker-name">{s.name}</span>
                        {meta && <span className="picker-meta" style={{ display: 'block' }}>{meta}</span>}
                      </span>
                      {selected && <span className="picker-check">✓</span>}
                    </button>
                  );
                });
              })()}
            </div>
          </div>
          <label className="form-check">
            <input
              type="checkbox"
              checked={form.isPrimary}
              onChange={(e) => setForm({ ...form, isPrimary: e.target.checked })}
            />
            Padroeiro principal (desmarque para co-padroeiro)
          </label>
          <div className="modal-actions ui-modal-footer">
            <button type="button" className="btn-cancel" onClick={close}>Fechar</button>
            <SubmitButton className="btn-submit" busy={vincular.busy} busyLabel="Vinculando…" disabled={!form.saintId}>
              Vincular
            </SubmitButton>
          </div>
        </form>
      </div>
    </div>
  );
};

export default PatronSaintsManager;
