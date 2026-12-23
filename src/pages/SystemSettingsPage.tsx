import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import TitleIcon from '../components/TitleIcon';
import api, { getErrorMessage } from '../services/api';
import { notify } from '../services/notification.service';
import { ErrorState, LoadingState, confirmAction } from '../components/ui';
import { moduleReachesRole } from '../components/accessRules';
import { ROLE_LABELS } from '../contexts/AuthContext';
import { ROLE_SHORT_LABELS } from '../utils/auditLabels';
import './SystemSettingsPage.css';

/** Módulos do painel controláveis por papel (mesmas chaves do backend). */
const MODULES: Array<{ key: string; label: string; section: string }> = [
  { key: 'dioceses', label: 'Dioceses', section: 'Estrutura' },
  { key: 'parishes', label: 'Paróquias', section: 'Estrutura' },
  { key: 'communities', label: 'Comunidades', section: 'Estrutura' },
  { key: 'members', label: 'Membros', section: 'Comunidade' },
  { key: 'events', label: 'Eventos', section: 'Comunidade' },
  { key: 'fixed-schedule', label: 'Agenda fixa', section: 'Comunidade' },
  { key: 'schedules', label: 'Escalas', section: 'Comunidade' },
  { key: 'swaps', label: 'Trocas de escala', section: 'Comunidade' },
  { key: 'clergy-messages', label: 'Palavra pastoral', section: 'Pastoral' },
  { key: 'saints', label: 'Santos', section: 'Pastoral' },
  { key: 'pastorals', label: 'Pastorais', section: 'Pastoral' },
  { key: 'my-pastorals', label: 'Minhas pastorais', section: 'Pastoral' },
  { key: 'catechesis', label: 'Catequese', section: 'Pastoral' },
  { key: 'planning', label: 'Planejamento', section: 'Pastoral' },
  { key: 'documents', label: 'Documentos', section: 'Pastoral' },
  { key: 'formation', label: 'Formação', section: 'Pastoral' },
  { key: 'rooms', label: 'Espaços', section: 'Pastoral' },
  { key: 'visitation', label: 'Visitação', section: 'Pastoral' },
  { key: 'finance', label: 'Financeiro', section: 'Gestão' },
  { key: 'sacrament-processes', label: 'Preparação de sacramentos', section: 'Gestão' },
  { key: 'users', label: 'Usuários', section: 'Gestão' },
  { key: 'audit', label: 'Auditoria', section: 'Gestão' },
];

/** Recursos do Início do aplicativo (mesmas chaves do backend). */
const MOBILE_FEATURES: Array<{ key: string; label: string; hint: string }> = [
  { key: 'calendar', label: 'Calendário', hint: 'atalho do topo' },
  { key: 'my-schedule', label: 'Minha escala', hint: 'atalho do topo' },
  { key: 'pastorals', label: 'Pastorais', hint: 'atalho do topo' },
  { key: 'liturgy', label: 'Liturgia', hint: 'atalho do topo e seção “Liturgia do dia”' },
  { key: 'nearby-masses', label: 'Missas por perto', hint: 'cartão' },
  { key: 'tithe', label: 'Dízimo e ofertas', hint: 'cartão' },
  { key: 'prayer-wall', label: 'Mural de orações', hint: 'cartão' },
  { key: 'catechesis', label: 'Catequese', hint: 'cartão' },
  { key: 'next-celebration', label: 'Próxima celebração', hint: 'seção' },
  { key: 'pastoral-word', label: 'Palavra pastoral', hint: 'seção' },
  { key: 'upcoming-events', label: 'Próximos eventos', hint: 'seção' },
  { key: 'mass-schedules', label: 'Missas fixas', hint: 'seção' },
];

// Colunas com o nome curto (mesma fonte da lista de Usuários); o nome completo vai no leitor de tela
const ROLES: Array<{ key: string; label: string; fullLabel: string }> = [
  'DIOCESAN_ADMIN',
  'PARISH_ADMIN',
  'COMMUNITY_COORDINATOR',
  'PASTORAL_COORDINATOR',
  'VOLUNTEER',
  'FAITHFUL',
].map((key) => ({ key, label: ROLE_SHORT_LABELS[key] ?? key, fullLabel: ROLE_LABELS[key] ?? key }));

// Coluna "Módulo" fixa: no celular a matriz rola para o lado e o nome do módulo continua à vista
const STICKY_CELL: React.CSSProperties = { position: 'sticky', left: 0, background: '#fff', zIndex: 1 };

// .add-button (PastoralsPage.css) não tem estado desabilitado: sem isto o botão parece ativo
const DISABLED_BUTTON: React.CSSProperties = {
  background: 'var(--parish-btn-disabled-bg)',
  color: 'var(--parish-btn-disabled-text)',
  cursor: 'not-allowed',
};

/** "Membros → Adm. paroquial", para o resumo do que a gravação vai mudar. */
const describeCell = (key: string) => {
  const [moduleKey, role] = key.split(':');
  const module = MODULES.find((m) => m.key === moduleKey)?.label ?? moduleKey;
  return `${module} → ${ROLES.find((r) => r.key === role)?.label ?? role}`;
};
const listCells = (keys: string[]) => {
  const shown = keys.slice(0, 8).map(describeCell).join('; ');
  return keys.length > 8 ? `${shown} e mais ${keys.length - 8}` : shown;
};

/**
 * Configurações do sistema (SYSTEM_ADMIN): quais módulos do painel cada
 * perfil enxerga. Desmarcar esconde o módulo do menu daquele papel — o
 * controle de DADOS continua nos papéis do backend.
 *
 * Os PUT substituem a lista inteira no servidor: um bloco que não carregou
 * não aparece nem pode ser salvo (senão religaria tudo o que estava desligado).
 */
const SystemSettingsPage: React.FC = () => {
  const navigate = useNavigate();
  const [disabled, setDisabled] = useState<Set<string>>(new Set());
  // O que está gravado no servidor: base do resumo "vai esconder / vai mostrar"
  const [savedDisabled, setSavedDisabled] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [modulesError, setModulesError] = useState<string | null>(null);
  // Aplicativo: recursos do Início desligados (global)
  const [mobileDisabled, setMobileDisabled] = useState<Set<string>>(new Set());
  const [mobileDirty, setMobileDirty] = useState(false);
  const [mobileSaving, setMobileSaving] = useState(false);
  const [mobileError, setMobileError] = useState<string | null>(null);

  const loadModules = useCallback(async () => {
    setModulesError(null);
    try {
      const { data } = await api.get('/settings/module-access');
      const keys: string[] = (data?.disabled ?? []).map((d: { moduleKey: string; role: string }) => `${d.moduleKey}:${d.role}`);
      setDisabled(new Set(keys));
      setSavedDisabled(new Set(keys));
    } catch (error) {
      setModulesError(getErrorMessage(error, 'Não foi possível carregar os módulos do painel.'));
    }
  }, []);

  const loadMobile = useCallback(async () => {
    setMobileError(null);
    try {
      const { data } = await api.get('/settings/mobile-features');
      setMobileDisabled(new Set<string>(data?.disabled ?? []));
      setMobileDirty(false);
    } catch (error) {
      setMobileError(getErrorMessage(error, 'Não foi possível carregar os recursos do aplicativo.'));
    }
  }, []);

  useEffect(() => {
    // Cada bloco carrega por conta própria: a falha de um não descarta o outro
    void Promise.allSettled([loadModules(), loadMobile()]).then(() => setLoading(false));
  }, [loadModules, loadMobile]);

  const toggleMobile = (key: string) => {
    setMobileDisabled((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setMobileDirty(true);
  };

  const saveMobile = async () => {
    setMobileSaving(true);
    try {
      await api.put('/settings/mobile-features', { disabled: [...mobileDisabled] });
      setMobileDirty(false);
      notify.success('Aplicativo atualizado — o Início obedece na próxima abertura (até 5 min de cache).');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao salvar os recursos do aplicativo'));
    } finally {
      setMobileSaving(false);
    }
  };

  const toggle = (moduleKey: string, role: string) => {
    const key = `${moduleKey}:${role}`;
    setDisabled((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  /** Papéis que chegam a abrir o módulo: só neles a célula liga/desliga alguma coisa. */
  const reachableRoles = (moduleKey: string) => ROLES.filter((r) => moduleReachesRole(moduleKey, r.key));
  const rowAllOff = (moduleKey: string) => reachableRoles(moduleKey).every((r) => disabled.has(`${moduleKey}:${r.key}`));

  const toggleRow = (moduleKey: string) => {
    // Linha inteira: se algum papel está ativo, desativa todos; senão reativa todos
    const allOff = rowAllOff(moduleKey);
    setDisabled((prev) => {
      const next = new Set(prev);
      reachableRoles(moduleKey).forEach((r) => {
        const key = `${moduleKey}:${r.key}`;
        if (allOff) next.delete(key);
        else next.add(key);
      });
      return next;
    });
  };

  const toHide = [...disabled].filter((key) => !savedDisabled.has(key));
  const toShow = [...savedDisabled].filter((key) => !disabled.has(key));
  const dirty = toHide.length > 0 || toShow.length > 0;

  const save = async () => {
    // Vale para todas as paróquias do país: mostra o que muda antes de gravar
    const changes = [
      toHide.length ? `Vai esconder: ${listCells(toHide)}.` : '',
      toShow.length ? `Vai mostrar: ${listCells(toShow)}.` : '',
    ].filter(Boolean);
    const ok = await confirmAction({
      title: 'Salvar os módulos do painel?',
      text: `${changes.join(' ')} Vale para todas as paróquias.`,
      confirmLabel: 'Salvar',
      danger: toHide.length > 0,
    });
    if (!ok) return;
    setSaving(true);
    try {
      const snapshot = new Set(disabled);
      const payload = [...snapshot].map((key) => {
        const [moduleKey, role] = key.split(':');
        return { moduleKey, role };
      });
      await api.put('/settings/module-access', { disabled: payload });
      setSavedDisabled(snapshot);
      notify.success('Configurações salvas — o menu de cada perfil obedece na próxima carga.');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Erro ao salvar as configurações'));
    } finally {
      setSaving(false);
    }
  };

  // Alterações não salvas: perguntar antes de recarregar, fechar a aba ou sair pelo menu
  const hasUnsaved = !saving && !mobileSaving && (dirty || mobileDirty);
  useEffect(() => {
    if (!hasUnsaved) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    // Captura: roda antes do Link; com preventDefault o Link não navega
    const onLinkClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== '_self') || link.origin !== window.location.origin) return;
      if (link.pathname === window.location.pathname && link.search === window.location.search) return;
      event.preventDefault();
      const to = `${link.pathname}${link.search}${link.hash}`;
      void confirmAction({
        title: 'Sair sem salvar?',
        text: 'Você mudou as configurações e ainda não salvou.',
        confirmLabel: 'Sair sem salvar',
        cancelLabel: 'Continuar editando',
        danger: true,
      }).then((sair) => {
        if (sair) navigate(to);
      });
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onLinkClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onLinkClick, true);
    };
  }, [hasUnsaved, navigate]);

  if (loading) return <LoadingState label="Carregando configurações…" />;

  let lastSection = '';
  return (
    <div className="members-page settings-page">
      <div className="page-header">
        <h1 style={{ display: 'flex', alignItems: 'center' }}>
          <TitleIcon name="planejamento" />Configurações do sistema
        </h1>
        <p>
          Marque quais módulos do painel cada papel enxerga. Desmarcar esconde o módulo do menu — as permissões de dados continuam
          valendo no servidor. “—” indica que o papel não abre aquele módulo de jeito nenhum.
        </p>
      </div>

      {/* position:relative prende os .sr-only (absolutos) das células '—' dentro da rolagem da caixa */}
      <div style={{ position: 'relative', background: '#fff', border: '1px solid #e4ebf4', borderRadius: 14, padding: '1rem 1.2rem', overflowX: 'auto' }}>
        {modulesError ? (
          <ErrorState
            title="Não foi possível carregar os módulos do painel"
            message={
              <>
                {modulesError}
                <br />
                A tabela só aparece depois de carregar, para não desfazer o que já está configurado.
              </>
            }
            onRetry={() => void loadModules()}
            compact
          />
        ) : (
        <>
        <table style={{ borderCollapse: 'collapse', minWidth: 760, width: '100%' }}>
          <thead>
            <tr>
              <th style={{ ...STICKY_CELL, textAlign: 'left', padding: '0.5rem 0.6rem', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: '#64748b' }}>Módulo</th>
              {ROLES.map((role) => (
                <th key={role.key} title={role.fullLabel} style={{ padding: '0.5rem 0.4rem', fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.03em', color: '#64748b', whiteSpace: 'nowrap' }}>
                  {role.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {MODULES.map((module) => {
              const sectionRow =
                module.section !== lastSection ? (
                  <tr key={`section-${module.section}`}>
                    <td colSpan={ROLES.length + 1} style={{ padding: '0.7rem 0.6rem 0.25rem', fontSize: '0.7rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--parish-text-muted)' }}>
                      {module.section}
                    </td>
                  </tr>
                ) : null;
              lastSection = module.section;
              return (
                <React.Fragment key={module.key}>
                  {sectionRow}
                  <tr style={{ borderTop: '1px solid #f1f5f9' }}>
                    <td style={{ ...STICKY_CELL, padding: '0.45rem 0.6rem', fontSize: '0.88rem', fontWeight: 600, color: '#1a2b3c' }}>
                      <span className="settings-row-label">
                        {module.label}
                        <button
                          type="button"
                          className="ui-link-button"
                          onClick={() => toggleRow(module.key)}
                          aria-label={`${rowAllOff(module.key) ? 'Ligar' : 'Desligar'} ${module.label} para todos os papéis`}
                          style={{ fontSize: '0.75rem', fontWeight: 600, whiteSpace: 'nowrap' }}
                        >
                          {rowAllOff(module.key) ? 'ligar todos' : 'desligar todos'}
                        </button>
                      </span>
                    </td>
                    {ROLES.map((role) => {
                      if (!moduleReachesRole(module.key, role.key)) {
                        // O papel nunca abre este módulo: ligar ou desligar não mudaria nada
                        return (
                          <td
                            key={role.key}
                            title="Este papel não abre este módulo"
                            style={{ textAlign: 'center', padding: '0.35rem 0.4rem', color: 'var(--parish-text-muted)' }}
                          >
                            <span aria-hidden="true">—</span>
                            <span className="sr-only">{`${module.label}: não se aplica a ${role.fullLabel}`}</span>
                          </td>
                        );
                      }
                      const off = disabled.has(`${module.key}:${role.key}`);
                      return (
                        <td key={role.key} style={{ textAlign: 'center', padding: '0.35rem 0.4rem' }}>
                          <input
                            type="checkbox"
                            checked={!off}
                            onChange={() => toggle(module.key, role.key)}
                            title={off ? 'Desativado para este perfil' : 'Ativo para este perfil'}
                            aria-label={`${module.label}: ${role.fullLabel}`}
                            style={{ width: 17, height: 17, cursor: 'pointer', accentColor: '#075AA9' }}
                          />
                        </td>
                      );
                    })}
                  </tr>
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
        <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', marginTop: '1rem' }}>
          <button
            type="button"
            className="add-button"
            disabled={saving || !dirty}
            style={saving || !dirty ? DISABLED_BUTTON : undefined}
            onClick={() => void save()}
          >
            {saving ? 'Salvando…' : 'Salvar configurações'}
          </button>
          {dirty && <span style={{ fontSize: '0.82rem', color: '#b45309', fontWeight: 600 }}>Alterações não salvas</span>}
          <span style={{ marginLeft: 'auto', fontSize: '0.78rem', color: 'var(--parish-text-muted)' }}>
            O papel {ROLE_LABELS.SYSTEM_ADMIN} sempre vê tudo.
          </span>
        </div>
        </>
        )}
      </div>

      <div style={{ background: '#fff', border: '1px solid #e4ebf4', borderRadius: 14, padding: '1rem 1.2rem', marginTop: '1.2rem' }}>
        <h3 style={{ margin: '0 0 0.2rem' }}>Aplicativo — o que aparece no Início</h3>
        <p style={{ margin: '0 0 0.9rem', fontSize: '0.88rem', color: '#64748b' }}>
          Vale para todos os usuários do app. Desmarcar esconde o atalho, cartão ou seção da tela inicial
          (as telas continuam existindo — só deixam de ser oferecidas).
        </p>
        {mobileError ? (
          <ErrorState
            title="Não foi possível carregar os recursos do aplicativo"
            message={
              <>
                {mobileError}
                <br />
                As opções só aparecem depois de carregar, para não religar o que está desligado.
              </>
            }
            onRetry={() => void loadMobile()}
            compact
          />
        ) : (
        <>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '0.5rem 1rem' }}>
          {MOBILE_FEATURES.map((feature) => {
            const off = mobileDisabled.has(feature.key);
            return (
              <label key={feature.key} style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontSize: '0.9rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={!off}
                  onChange={() => toggleMobile(feature.key)}
                  style={{ width: 17, height: 17, cursor: 'pointer', accentColor: '#075AA9' }}
                />
                <span style={{ fontWeight: 600, color: off ? 'var(--parish-text-muted)' : '#1a2b3c' }}>{feature.label}</span>
                <span style={{ fontSize: '0.74rem', color: 'var(--parish-text-muted)' }}>{feature.hint}</span>
              </label>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', marginTop: '1rem' }}>
          <button
            type="button"
            className="add-button"
            disabled={mobileSaving || !mobileDirty}
            style={mobileSaving || !mobileDirty ? DISABLED_BUTTON : undefined}
            onClick={() => void saveMobile()}
          >
            {mobileSaving ? 'Salvando…' : 'Salvar aplicativo'}
          </button>
          {mobileDirty && <span style={{ fontSize: '0.82rem', color: '#b45309', fontWeight: 600 }}>Alterações não salvas</span>}
        </div>
        </>
        )}
      </div>
    </div>
  );
};

export default SystemSettingsPage;
