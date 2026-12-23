import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { getErrorMessage } from '../services/api';
import TitleIcon from '../components/TitleIcon';
import { useAuth } from '../contexts/AuthContext';
import { notify, Swal } from '../services/notification.service';
import { confirmAction, ErrorState, saveBlob } from '../components/ui';

type ConsentType = 'DATA_PROCESSING' | 'IMAGE_USE' | 'COMMUNICATIONS';

interface ConsentRow {
  type: ConsentType;
  granted: boolean;
  /** Sem registro gravado: `granted` é o que o sistema aplica por padrão */
  implicit?: boolean;
  grantedAt?: string | null;
  revokedAt?: string | null;
}

/** Menor sob responsabilidade da conta (GET /members/me/dependents). */
interface Dependent {
  id: string;
  fullName: string;
}

const CONSENT_COPY: Record<ConsentType, { title: string; description: string }> = {
  COMMUNICATIONS: {
    title: 'Comunicações não essenciais',
    description:
      'Notícias, liturgia do dia e lembretes de eventos. Avisos de escala e do dízimo que você pediu continuam chegando.',
  },
  IMAGE_USE: {
    title: 'Uso de imagem',
    description: 'Fotos suas em publicações da comunidade (site, redes sociais, murais).',
  },
  DATA_PROCESSING: {
    title: 'Tratamento dos dados do cadastro',
    description:
      'Uso do seu cadastro pela comunidade (pastorais, escalas, sacramentos). Ao revogar, a sua escolha fica registrada no seu cadastro da paróquia, que deve deixar de usar o dado para isso; para apagar tudo, exclua a conta.',
  },
};

/** Textos para o cadastro de um filho ou outro dependente. */
function dependentCopy(type: ConsentType, name: string): { title: string; description: string } {
  switch (type) {
    case 'COMMUNICATIONS':
      return { title: CONSENT_COPY.COMMUNICATIONS.title, description: 'Notícias e lembretes de eventos ligados a este cadastro.' };
    case 'IMAGE_USE':
      return {
        title: CONSENT_COPY.IMAGE_USE.title,
        description: `Fotos de ${name} em publicações da comunidade (site, redes sociais, murais).`,
      };
    default:
      return {
        title: CONSENT_COPY.DATA_PROCESSING.title,
        description: `Uso do cadastro de ${name} pela comunidade (catequese, pastorais, sacramentos). Ao revogar, a sua escolha fica registrada no cadastro da paróquia, que deve deixar de usar o dado para isso.`,
      };
  }
}

const CONSENT_ORDER: ConsentType[] = ['COMMUNICATIONS', 'IMAGE_USE', 'DATA_PROCESSING'];

function consentStatusLabel(row: ConsentRow | undefined): string {
  if (!row?.granted) return 'Não autorizado';
  return row.implicit ? 'Autorizado (padrão)' : 'Autorizado';
}

/** Diálogo de exclusão com campo (não cabe no confirmAction): mesmos botões da paleta. */
const DANGER_DIALOG_STYLE = {
  reverseButtons: true,
  buttonsStyling: false,
  customClass: {
    container: 'ui-confirm',
    confirmButton: 'ui-btn ui-btn--danger',
    cancelButton: 'ui-btn ui-btn--secondary',
  },
} as const;

function saveJson(payload: unknown, fileName: string) {
  saveBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), fileName);
}

/** Trecho seguro para nome de arquivo ("Ana Maria" → "ana-maria"). */
function fileSlug(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'dependente'
  );
}

const card: React.CSSProperties = {
  background: '#fff',
  border: '1px solid #e4ebf4',
  borderRadius: 14,
  padding: '1.2rem 1.4rem',
  marginBottom: '1rem',
  maxWidth: 'var(--parish-content-narrow)',
};

/**
 * Privacidade e meus dados (B62 da auditoria): o titular revoga
 * consentimentos, sai das comunicações, baixa os próprios dados e exclui a
 * conta — direitos do art. 18 da LGPD, pelas rotas que a API já tinha.
 */
const MyDataPage: React.FC = () => {
  const { logout } = useAuth();
  const [memberId, setMemberId] = useState<string | null>(null);
  /** Consentimentos por cadastro: o da própria conta e os dos dependentes */
  const [consentsByMember, setConsentsByMember] = useState<Record<string, ConsentRow[]>>({});
  const [dependents, setDependents] = useState<Dependent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportingDependentId, setExportingDependentId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const { data: me } = await api.get('/users/me');
      const id: string | null = me?.member?.id ?? null;
      setMemberId(id);
      if (!id) {
        setConsentsByMember({});
        setDependents([]);
        return;
      }
      const [own, dependentsResult] = await Promise.all([
        api.get<ConsentRow[]>(`/members/${id}/consents`),
        // Falha na lista de dependentes não esconde os consentimentos da própria conta
        api.get<Dependent[]>('/members/me/dependents').catch(() => null),
      ]);
      const list = Array.isArray(dependentsResult?.data) ? dependentsResult.data : [];
      const dependentRows = await Promise.all(
        list.map((dependent) =>
          api
            .get<ConsentRow[]>(`/members/${dependent.id}/consents`)
            .then((response) => [dependent.id, Array.isArray(response.data) ? response.data : []] as const)
            .catch(() => null),
        ),
      );
      const next: Record<string, ConsentRow[]> = { [id]: Array.isArray(own.data) ? own.data : [] };
      for (const entry of dependentRows) {
        if (entry) next[entry[0]] = entry[1];
      }
      setConsentsByMember(next);
      setDependents(list.filter((dependent) => next[dependent.id]));
    } catch (error) {
      // Falha ao carregar não pode virar "sua conta não tem cadastro"
      setLoadError(getErrorMessage(error, 'Não foi possível carregar os seus consentimentos.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleConsent = async (ownerId: string, type: ConsentType, granted: boolean, dependentName?: string) => {
    if (type === 'DATA_PROCESSING' && !granted) {
      const ok = await confirmAction({
        title: dependentName
          ? `Revogar o tratamento do cadastro de ${dependentName}?`
          : 'Revogar o tratamento do cadastro?',
        text: dependentName
          ? dependentCopy('DATA_PROCESSING', dependentName).description
          : CONSENT_COPY.DATA_PROCESSING.description,
        confirmLabel: 'Revogar',
        danger: true,
      });
      if (!ok) return;
    }
    const key = `${ownerId}:${type}`;
    setSavingKey(key);
    try {
      await api.put(`/members/${ownerId}/consents`, { type, granted });
      setConsentsByMember((previous) => {
        const others = (previous[ownerId] ?? []).filter((row) => row.type !== type);
        return { ...previous, [ownerId]: [...others, { type, granted, implicit: false }] };
      });
      notify.success(granted ? 'Consentimento concedido' : 'Consentimento revogado');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível salvar a preferência'));
    } finally {
      setSavingKey(null);
    }
  };

  const downloadData = async () => {
    setExporting(true);
    try {
      const [{ data: account }, memberExport] = await Promise.all([
        api.get('/users/me'),
        memberId ? api.get(`/members/${memberId}/export`).then((response) => response.data) : Promise.resolve(null),
      ]);
      const payload = {
        exportedAt: new Date().toISOString(),
        account,
        member: memberExport?.member ?? null,
      };
      saveJson(payload, `meus-dados-parish-${new Date().toISOString().slice(0, 10)}.json`);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível gerar o arquivo agora'));
    } finally {
      setExporting(false);
    }
  };

  const downloadDependentData = async (dependent: Dependent) => {
    setExportingDependentId(dependent.id);
    try {
      const { data } = await api.get(`/members/${dependent.id}/export`);
      saveJson(data, `dados-parish-${fileSlug(dependent.fullName)}-${new Date().toISOString().slice(0, 10)}.json`);
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível gerar o arquivo agora'));
    } finally {
      setExportingDependentId(null);
    }
  };

  const deleteAccount = async () => {
    const result = await Swal.fire({
      title: 'Excluir minha conta',
      html:
        'A conta é apagada e o seu cadastro anonimizado: você sai das pastorais, das escalas futuras e das comunidades. ' +
        'Não dá para desfazer.<br/><br/>Digite <strong>EXCLUIR</strong> para confirmar.',
      input: 'text',
      inputPlaceholder: 'EXCLUIR',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Excluir definitivamente',
      cancelButtonText: 'Cancelar',
      ...DANGER_DIALOG_STYLE,
      preConfirm: (value: string) => {
        if ((value ?? '').trim().toUpperCase() !== 'EXCLUIR') {
          Swal.showValidationMessage('Digite EXCLUIR para confirmar');
          return false;
        }
        return true;
      },
    });
    if (!result.isConfirmed) return;

    // O servidor exige a senha atual para excluir a conta (reautenticação):
    // só a sessão aberta no navegador não basta
    const confirmation = await Swal.fire({
      title: 'Confirme a sua senha',
      text: 'Por segurança, digite a sua senha atual para excluir a conta.',
      input: 'password',
      inputPlaceholder: 'Senha atual',
      inputAttributes: { autocomplete: 'current-password', autocapitalize: 'off', autocorrect: 'off' },
      showCancelButton: true,
      confirmButtonText: 'Excluir definitivamente',
      cancelButtonText: 'Cancelar',
      ...DANGER_DIALOG_STYLE,
      preConfirm: (value: string) => {
        if (!value) {
          Swal.showValidationMessage('Digite a sua senha atual');
          return false;
        }
        return value;
      },
    });
    if (!confirmation.isConfirmed || typeof confirmation.value !== 'string') return;

    setDeleting(true);
    try {
      await api.delete('/users/me', { data: { password: confirmation.value } });
      notify.success('Sua conta foi excluída.');
      logout();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível excluir a conta agora'));
      setDeleting(false);
    }
  };

  /** As três linhas de consentimento de um cadastro (o da conta ou o de um dependente). */
  const renderConsentRows = (ownerId: string, dependentName?: string) =>
    CONSENT_ORDER.map((type) => {
      const row = (consentsByMember[ownerId] ?? []).find((item) => item.type === type);
      const granted = !!row?.granted;
      const copy = dependentName ? dependentCopy(type, dependentName) : CONSENT_COPY[type];
      const inputId = `consent-${ownerId}-${type}`;
      const statusId = `${inputId}-situacao`;
      return (
        <div
          key={type}
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.5rem 1rem',
            padding: '0.7rem 0',
            borderTop: '1px solid #eef2f7',
          }}
        >
          <div style={{ flex: '1 1 260px' }}>
            <strong>{copy.title}</strong>
            <p style={{ margin: '0.2rem 0 0', color: '#66788c', fontSize: '0.92rem' }}>{copy.description}</p>
          </div>
          {/* Rótulo fixo para a ação ("Autorizo") e a situação à parte: o texto
              da caixa não muda junto com o valor */}
          <span style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
            <input
              id={inputId}
              type="checkbox"
              checked={granted}
              disabled={savingKey === `${ownerId}:${type}`}
              onChange={(event) => void toggleConsent(ownerId, type, event.target.checked, dependentName)}
              aria-label={`Autorizo: ${copy.title}${dependentName ? ` de ${dependentName}` : ''}`}
              aria-describedby={statusId}
            />
            <label htmlFor={inputId} style={{ fontWeight: 600 }}>
              Autorizo
            </label>
            <small id={statusId} style={{ color: 'var(--parish-text-muted)', whiteSpace: 'nowrap' }}>
              Hoje: {consentStatusLabel(row).toLowerCase()}
            </small>
          </span>
        </div>
      );
    });

  return (
    <div className="members-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}>
          <TitleIcon name="vela" />Privacidade e meus dados
        </h1>
      </div>

      <div style={card}>
        <h3 style={{ margin: '0 0 0.6rem' }}>Consentimentos</h3>
        {loading ? (
          <p style={{ color: '#66788c' }}>Carregando…</p>
        ) : loadError ? (
          <ErrorState compact message={loadError} onRetry={() => void load()} />
        ) : !memberId ? (
          <p style={{ color: '#66788c', margin: 0 }}>
            Sua conta não tem cadastro de membro numa comunidade, então não há consentimentos a gerir aqui.
          </p>
        ) : (
          renderConsentRows(memberId)
        )}
      </div>

      {!loading &&
        dependents.map((dependent) => (
          <div key={dependent.id} style={card}>
            <h3 style={{ margin: '0 0 0.3rem' }}>Consentimentos de {dependent.fullName}</h3>
            <p style={{ margin: '0 0 0.6rem', color: '#66788c', fontSize: '0.92rem' }}>
              Você é o responsável por este cadastro e pode mudar estas escolhas a qualquer momento.
            </p>
            {renderConsentRows(dependent.id, dependent.fullName)}
            <div style={{ borderTop: '1px solid #eef2f7', paddingTop: '0.8rem' }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void downloadDependentData(dependent)}
                disabled={exportingDependentId === dependent.id}
              >
                {exportingDependentId === dependent.id ? 'Gerando…' : `Baixar os dados de ${dependent.fullName}`}
              </button>
            </div>
          </div>
        ))}

      <div style={card}>
        <h3 style={{ margin: '0 0 0.6rem' }}>Baixar meus dados</h3>
        <p style={{ margin: '0 0 0.8rem', color: '#66788c' }}>
          Arquivo com a sua conta, o seu cadastro, consentimentos, catequese, dízimo e notificações recebidas.
        </p>
        <button type="button" className="btn-primary" onClick={downloadData} disabled={exporting || loading || !!loadError}>
          {exporting ? 'Gerando…' : 'Baixar meus dados'}
        </button>
      </div>

      <div style={card}>
        <h3 style={{ margin: '0 0 0.6rem' }}>Termos e política</h3>
        <p style={{ margin: 0, display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
          <Link to="/termos" target="_blank">Termos de uso</Link>
          <Link to="/privacidade" target="_blank">Política de privacidade</Link>
        </p>
      </div>

      <div style={{ ...card, borderColor: '#f3c7cb' }}>
        <h3 style={{ margin: '0 0 0.6rem', color: '#b02a37' }}>Excluir minha conta</h3>
        <p style={{ margin: '0 0 0.8rem', color: '#66788c' }}>
          Apaga a conta e anonimiza o seu cadastro. Registros que a paróquia precisa guardar (sacramentos,
          contribuições) ficam sem identificar você.
        </p>
        <button type="button" className="ui-btn ui-btn--danger" onClick={deleteAccount} disabled={deleting}>
          {deleting ? 'Excluindo…' : 'Excluir minha conta'}
        </button>
      </div>
    </div>
  );
};

export default MyDataPage;
