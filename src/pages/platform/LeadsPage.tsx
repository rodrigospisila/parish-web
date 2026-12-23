import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import TitleIcon from '../../components/TitleIcon';
import { confirmAction, ModalCloseButton, useDialog, useLatestRequest } from '../../components/ui';
import api from '../../services/api';
import { notify } from '../../services/notification.service';
import { formatPhoneDisplay, whatsappNumber } from '../../utils/phone';
import { useDebouncedValue } from '../../utils/useDebouncedValue';
import { dataHoraBR, haQuanto, mensagemDeErro } from './platformShared';
import '../modules/ModulePages.css';
import './PlatformPages.css';

/**
 * Leads (saas-implantacao-18): paróquias interessadas — pedido de
 * demonstração do site, reivindicações e contatos manuais. Lista com filtro
 * por situação; a situação e as notas são editadas aqui (PATCH).
 */

type LeadStatus = 'NEW' | 'CONTACTED' | 'DEMO_SCHEDULED' | 'WON' | 'LOST';

interface Lead {
  id: string;
  source: string;
  status: LeadStatus;
  name: string;
  email?: string | null;
  phone?: string | null;
  role?: string | null;
  parishName?: string | null;
  city?: string | null;
  state?: string | null;
  parishId?: string | null;
  /** Paróquia do território ligada ao lead (managed = já tem gestão no Parish) */
  parish?: { id: string; name: string; city?: string | null; state?: string | null; managed?: boolean } | null;
  message?: string | null;
  notes?: string | null;
  consentAt?: string | null;
  createdAt: string;
  updatedAt?: string;
}

const STATUS: LeadStatus[] = ['NEW', 'CONTACTED', 'DEMO_SCHEDULED', 'WON', 'LOST'];
const STATUS_LABEL: Record<LeadStatus, string> = {
  NEW: 'Novo',
  CONTACTED: 'Contatado',
  DEMO_SCHEDULED: 'Demonstração marcada',
  WON: 'Virou cliente',
  LOST: 'Perdido',
};
const STATUS_TONE: Record<LeadStatus, string> = { NEW: 'yellow', CONTACTED: 'blue', DEMO_SCHEDULED: 'blue', WON: 'green', LOST: 'gray' };
const SOURCE_LABEL: Record<string, string> = {
  DEMO_REQUEST: 'Pedido de demonstração',
  CLAIM: 'Reivindicação',
  SITE: 'Site',
  SUGGESTION: 'Sugestão',
  MANUAL: 'Manual',
  PLAN_REQUEST: 'Pedido de contratação',
};

const asList = (data: any): Lead[] => {
  const arr = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
  return arr.filter((l: any) => l && typeof l.id === 'string');
};

const PAGE = 50;

/** Contato já anonimizado (DELETE /platform/leads/:id): não há mais o que apagar. */
const dadosApagados = (l: Lead) => l.name === 'Dados removidos' && !l.email && !l.phone;

const LeadsPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const inicial = searchParams.get('status');
  const [status, setStatus] = useState<LeadStatus | ''>(inicial && (STATUS as string[]).includes(inicial) ? (inicial as LeadStatus) : '');
  const [lista, setLista] = useState<Lead[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [contagens, setContagens] = useState<Partial<Record<LeadStatus, number>>>({});
  const [busca, setBusca] = useState('');
  const buscaDebounced = useDebouncedValue(busca.trim(), 400);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [editando, setEditando] = useState<{ lead: Lead; status: LeadStatus; notes: string } | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [apagando, setApagando] = useState<string | null>(null);
  // Última troca rápida de situação na linha (o lead pode ter saído do filtro): permite desfazer
  const [ultimaTroca, setUltimaTroca] = useState<{ lead: Lead; de: LeadStatus; para: LeadStatus } | null>(null);
  const [desfazendo, setDesfazendo] = useState(false);
  const fecharEdicao = () => setEditando(null);
  const edicaoAlterada =
    !!editando && (editando.status !== editando.lead.status || editando.notes.trim() !== (editando.lead.notes ?? '').trim());
  const dialog = useDialog({ open: !!editando, onClose: fecharEdicao, isDirty: edicaoAlterada, closeOnOverlay: !salvando });

  const ultimaCarga = useLatestRequest();

  /**
   * Primeira página (offset 0) ou a seguinte ("Carregar mais" passa o tamanho
   * atual da lista), já ordenada do mais novo para o mais antigo. Resposta
   * atrasada de um filtro ou busca anterior é descartada.
   */
  const carregar = useCallback(
    async (offset = 0) => {
      const isLatest = ultimaCarga();
      setCarregando(true);
      setErro('');
      try {
        const { data } = await api.get('/platform/leads', {
          params: {
            ...(status ? { status } : {}),
            ...(buscaDebounced ? { search: buscaDebounced } : {}),
            limit: PAGE,
            offset,
          },
        });
        if (!isLatest()) return;
        const novos = asList(data);
        setLista((prev) => (offset > 0 ? [...prev, ...novos.filter((n) => !prev.some((p) => p.id === n.id))] : novos));
        setTotal(typeof data?.total === 'number' ? data.total : null);
        if (data?.counts && typeof data.counts === 'object') setContagens(data.counts);
      } catch (e) {
        if (!isLatest()) return;
        if (offset === 0) setLista([]);
        setErro(mensagemDeErro(e, 'Não foi possível carregar os leads.'));
      } finally {
        if (isLatest()) setCarregando(false);
      }
    },
    [status, buscaDebounced, ultimaCarga],
  );

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const filtrar = (s: LeadStatus | '') => {
    setUltimaTroca(null);
    setStatus(s);
    const next = new URLSearchParams(searchParams);
    if (s) next.set('status', s);
    else next.delete('status');
    setSearchParams(next, { replace: true });
  };

  /** Depois de gravar: a linha (sai da lista se deixou o filtro), as contagens dos filtros e o total. */
  const aplicarTroca = (atualizado: Lead, de: LeadStatus) => {
    const para = atualizado.status;
    setLista((prev) =>
      prev
        .map((l) => (l.id === atualizado.id ? { ...l, ...atualizado } : l))
        // Saiu do filtro atual: some da lista
        .filter((l) => !status || l.status === status),
    );
    if (de === para) return;
    setContagens((c) => {
      const novo = { ...c };
      if (typeof novo[de] === 'number') novo[de] = Math.max(0, (novo[de] as number) - 1);
      if (typeof novo[para] === 'number') novo[para] = (novo[para] as number) + 1;
      return novo;
    });
    if (status === de) setTotal((t) => (t !== null ? Math.max(0, t - 1) : t));
  };

  const salvar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editando) return;
    setSalvando(true);
    try {
      const body: { status?: LeadStatus; notes?: string } = {};
      if (editando.status !== editando.lead.status) body.status = editando.status;
      if (editando.notes.trim() !== (editando.lead.notes ?? '').trim()) body.notes = editando.notes.trim();
      if (Object.keys(body).length === 0) {
        setEditando(null);
        return;
      }
      const { data } = await api.patch(`/platform/leads/${encodeURIComponent(editando.lead.id)}`, body);
      const atualizado: Lead = data && typeof data === 'object' && typeof data.id === 'string' ? data : { ...editando.lead, ...body };
      aplicarTroca(atualizado, editando.lead.status);
      if (ultimaTroca?.lead.id === atualizado.id) setUltimaTroca(null);
      notify.success('Lead atualizado.');
      setEditando(null);
    } catch (err) {
      notify.error(mensagemDeErro(err, 'Não foi possível salvar o lead.'));
    } finally {
      setSalvando(false);
    }
  };

  /** Troca rápida de situação direto na linha. */
  const mudarStatus = async (lead: Lead, s: LeadStatus) => {
    if (s === lead.status) return;
    try {
      await api.patch(`/platform/leads/${encodeURIComponent(lead.id)}`, { status: s });
      aplicarTroca({ ...lead, status: s }, lead.status);
      setUltimaTroca({ lead, de: lead.status, para: s });
    } catch (err) {
      notify.error(mensagemDeErro(err, 'Não foi possível mudar a situação.'));
    }
  };

  /** Volta o lead da última troca rápida para a situação anterior. */
  const desfazerTroca = async () => {
    if (!ultimaTroca || desfazendo) return;
    setDesfazendo(true);
    try {
      await api.patch(`/platform/leads/${encodeURIComponent(ultimaTroca.lead.id)}`, { status: ultimaTroca.de });
      notify.success(`${ultimaTroca.lead.name} voltou para “${STATUS_LABEL[ultimaTroca.de]}”.`);
      setUltimaTroca(null);
      // A linha pode voltar ao filtro atual: recarrega lista, contagens e total
      void carregar();
    } catch (err) {
      notify.error(mensagemDeErro(err, 'Não foi possível desfazer a troca.'));
    } finally {
      setDesfazendo(false);
    }
  };

  /** LGPD: apaga nome e contato do lead; origem, situação e paróquia ficam. */
  const apagarDados = async (lead: Lead) => {
    if (apagando) return;
    const ok = await confirmAction({
      title: 'Apagar os dados pessoais?',
      text: 'Os dados de contato desta pessoa serão apagados. O contato continua na lista sem nome, e-mail e telefone. Não dá para desfazer.',
      confirmLabel: 'Apagar dados',
      danger: true,
    });
    if (!ok) return;
    setApagando(lead.id);
    try {
      await api.delete(`/platform/leads/${encodeURIComponent(lead.id)}`);
      notify.success('Dados pessoais apagados.');
      void carregar();
    } catch (err) {
      notify.error(mensagemDeErro(err, 'Não foi possível apagar os dados.'));
    } finally {
      setApagando(null);
    }
  };

  return (
    <div className="module-page platform-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}>
          <TitleIcon name="usuarios" />Leads
        </h1>
        <div className="header-actions">
          <button type="button" className="pf-btn" onClick={() => void carregar()} disabled={carregando}>
            {carregando ? 'Atualizando…' : 'Atualizar'}
          </button>
        </div>
      </div>
      <p className="pf-nota">Paróquias interessadas. Só entre em contato com quem autorizou (o pedido do site exige o consentimento).</p>

      <div className="pf-filtros">
        <div className="pf-chips" role="group" aria-label="Situação">
          <button type="button" className={`pf-chip${status === '' ? ' on' : ''}`} aria-pressed={status === ''} onClick={() => filtrar('')}>
            Todos
          </button>
          {STATUS.map((s) => (
            <button key={s} type="button" className={`pf-chip${status === s ? ' on' : ''}`} aria-pressed={status === s} onClick={() => filtrar(s)}>
              {STATUS_LABEL[s]}
              {typeof contagens[s] === 'number' ? ` (${contagens[s]})` : ''}
            </button>
          ))}
        </div>
        <div className="pf-busca">
          <input
            type="search"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar nome, e-mail, paróquia, cidade ou telefone"
            aria-label="Buscar leads"
            maxLength={80}
          />
        </div>
      </div>

      {erro && (
        <p className="pf-erro">
          {erro}{' '}
          <button type="button" className="pf-link" onClick={() => void carregar()}>
            tentar de novo
          </button>
        </p>
      )}

      <div role="status">
        {ultimaTroca && (
          <p className="pf-alerta">
            {ultimaTroca.lead.name} foi para “{STATUS_LABEL[ultimaTroca.para]}”
            {status && status !== ultimaTroca.para ? ' e saiu deste filtro' : ''}.{' '}
            <button type="button" className="pf-link" onClick={() => void desfazerTroca()} disabled={desfazendo}>
              {desfazendo ? 'Desfazendo…' : 'Desfazer'}
            </button>
          </p>
        )}
      </div>

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Quando</th>
              <th scope="col">Quem</th>
              <th scope="col">Contato</th>
              <th scope="col">Paróquia</th>
              <th scope="col">Origem</th>
              <th scope="col">Situação</th>
              <th scope="col" aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {carregando && lista.length === 0 && (
              <tr>
                <td colSpan={7} className="pf-vazio">
                  Carregando…
                </td>
              </tr>
            )}
            {!carregando && lista.length === 0 && (
              <tr>
                <td colSpan={7} className="pf-vazio">
                  Nenhum lead nesta situação.
                </td>
              </tr>
            )}
            {lista.map((l) => {
              const wa = whatsappNumber(l.phone);
              return (
                <tr key={l.id}>
                  <td title={dataHoraBR(l.createdAt)}>
                    {haQuanto(l.createdAt)}
                    <span className="pf-sub">{dataHoraBR(l.createdAt)}</span>
                  </td>
                  <td>
                    <strong className="pf-nome">{l.name}</strong>
                    {l.role && <span className="pf-sub">{l.role}</span>}
                    {l.message && (
                      <span className="pf-sub pf-lead-msg" title={l.message}>
                        “{l.message}”
                      </span>
                    )}
                    {l.notes && <span className="pf-sub pf-lead-nota">Nota: {l.notes}</span>}
                  </td>
                  <td>
                    {l.email && (
                      <a href={`mailto:${l.email}`} className="pf-sub">
                        {l.email}
                      </a>
                    )}
                    {l.phone &&
                      (wa ? (
                        <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className="pf-sub">
                          {formatPhoneDisplay(l.phone)}
                        </a>
                      ) : (
                        <span className="pf-sub">{formatPhoneDisplay(l.phone)}</span>
                      ))}
                    {!l.consentAt && <span className="pf-sub pf-urgente">sem consentimento registrado</span>}
                  </td>
                  <td>
                    {l.parish?.name ?? l.parishName ?? '—'}
                    {(l.parish?.city || l.city || l.state) && (
                      <span className="pf-sub">
                        {[l.parish?.city ?? l.city, l.parish?.state ?? l.state].filter(Boolean).join('/')}
                      </span>
                    )}
                    {l.parish && <span className="pf-sub">{l.parish.managed ? 'já usa o Parish' : 'no território, sem gestão'}</span>}
                  </td>
                  <td>{SOURCE_LABEL[l.source] ?? l.source}</td>
                  <td>
                    <select
                      aria-label={`Situação de ${l.name}`}
                      className={`pf-lead-status status-badge ${STATUS_TONE[l.status] ?? 'gray'}`}
                      value={l.status}
                      onChange={(e) => void mudarStatus(l, e.target.value as LeadStatus)}
                    >
                      {STATUS.map((s) => (
                        <option key={s} value={s}>
                          {STATUS_LABEL[s]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="pf-direita">
                    <button type="button" className="pf-btn pf-btn-mini" onClick={() => setEditando({ lead: l, status: l.status, notes: l.notes ?? '' })}>
                      Notas
                    </button>
                    {!dadosApagados(l) && (
                      <>
                        {' '}
                        <button
                          type="button"
                          className="pf-btn pf-btn-mini pf-btn-perigo"
                          onClick={() => void apagarDados(l)}
                          disabled={apagando === l.id}
                          aria-label={`Apagar dados pessoais de ${l.name}`}
                        >
                          {apagando === l.id ? 'Apagando…' : 'Apagar dados pessoais'}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {total !== null && lista.length < total && (
        <div className="pf-paginacao">
          <span className="pf-mudo">
            {lista.length} de {total}
          </span>
          <button type="button" className="pf-btn pf-btn-mini" onClick={() => void carregar(lista.length)} disabled={carregando}>
            {carregando ? 'Carregando…' : 'Carregar mais'}
          </button>
        </div>
      )}

      {editando && (
        <div className="module-modal-overlay" {...dialog.overlayProps}>
          <div className="module-modal" {...dialog.dialogProps}>
            <ModalCloseButton onClick={fecharEdicao} />
            <h2 {...dialog.titleProps}>{editando.lead.name}</h2>
            <form onSubmit={salvar}>
              <div className="form-group">
                <label htmlFor="pf-lead-status">Situação</label>
                <select id="pf-lead-status" value={editando.status} onChange={(e) => setEditando({ ...editando, status: e.target.value as LeadStatus })}>
                  {STATUS.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="pf-lead-notas">Notas (próximo passo, motivo da perda...)</label>
                <textarea id="pf-lead-notas" rows={5} maxLength={2000} value={editando.notes} onChange={(e) => setEditando({ ...editando, notes: e.target.value })} />
              </div>
              <div className="modal-actions ui-modal-footer">
                <button type="button" className="btn-cancel" onClick={fecharEdicao} disabled={salvando}>
                  Cancelar
                </button>
                <button type="submit" className="btn-submit" disabled={salvando}>
                  {salvando ? 'Salvando…' : 'Salvar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default LeadsPage;
