import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api, { getErrorMessage } from '../../services/api';
import { trackOnce } from '../../services/analytics';
import { notify } from '../../services/notification.service';
import { confirmAction } from '../ui';
import { planFeaturePath } from '../../services/planErrors';
import '../../pages/plan/plan.css';
import './team.css';

/**
 * "Primeiros passos" no Início do PARISH_ADMIN (Onda 1 — C5; saas-implantacao-08,
 * ux-dashboards-10). O progresso é calculado no backend a partir dos dados
 * reais; some quando dispensado ou com tudo feito.
 */

interface ChecklistItem {
  key: string;
  label: string;
  done: boolean;
  count?: number | null;
  href?: string | null;
  /** Recurso do plano completo e a paróquia está no grátis: fica fora do progresso */
  requiresPlan?: boolean;
}

interface Checklist {
  dismissed: boolean;
  progress: { done: number; total: number };
  items: ChecklistItem[];
}

/** Item que depende do plano completo: abre a vitrine do recurso (o que é e como ativar). */
const PLAN_FEATURE_OF_ITEM: Record<string, string> = {
  pastorals: 'pastorals',
  pix: 'tithe',
  catechesis: 'catechesis',
};

/** Destinos no painel quando o item não traz `href` (ou traz um caminho do app). */
const FALLBACK_HREF: Record<string, string> = {
  communities: '/admin/communities',
  massSchedules: '/admin/fixed-schedule',
  pastorals: '/admin/pastorals/community',
  team: '/admin/users',
  members: '/admin/importar',
  pix: '/admin/finance',
  catechesis: '/admin/catechesis',
  billing: '/admin/meu-plano',
};

const OnboardingChecklistCard: React.FC<{ parishId: string }> = ({ parishId }) => {
  const navigate = useNavigate();
  const [data, setData] = useState<Checklist | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  // Os concluídos ficam recolhidos: no celular a lista inteira empurrava as pendências para baixo
  const [showDone, setShowDone] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data: body } = await api.get<Checklist>('/onboarding/checklist', { params: { parishId } });
      setData(body && Array.isArray(body.items) ? body : null);
    } catch {
      // Servidor sem o checklist (ou falha momentânea): o Início segue sem o cartão
      setData(null);
    }
  }, [parishId]);

  useEffect(() => {
    void load();
  }, [load]);

  const countable = data && !data.dismissed ? data.items.filter((item) => !item.requiresPlan) : [];
  const total = data?.progress?.total || countable.length;
  const done = data?.progress?.done ?? countable.filter((item) => item.done).length;
  const visible = !!data && !data.dismissed && data.items.length > 0 && !(total > 0 && done >= total);

  // Uso do produto (só agregados): o cartão de implantação apareceu
  useEffect(() => {
    if (visible) trackOnce('web_onboarding');
  }, [visible]);

  // Escondido com passos ainda pendentes: um link discreto traz o cartão de volta (para toda a equipe)
  const restore = async () => {
    setRestoring(true);
    try {
      await api.post('/onboarding/dismiss', { parishId, dismissed: false });
      await load();
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível mostrar os primeiros passos agora'));
    } finally {
      setRestoring(false);
    }
  };
  if (data?.dismissed && data.items.some((item) => !item.requiresPlan && !item.done)) {
    return (
      <button
        type="button"
        className="ui-link-button"
        style={{ display: 'inline-flex', alignItems: 'center', alignSelf: 'flex-start', minHeight: 'var(--parish-touch-target)' }}
        onClick={() => void restore()}
        disabled={restoring}
      >
        {restoring ? 'Mostrando…' : 'Mostrar os primeiros passos da paróquia'}
      </button>
    );
  }

  if (!data || !visible) return null;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const doneItems = countable.filter((item) => item.done);
  const listed = data.items.filter((item) => item.requiresPlan || !item.done || showDone);

  const open = (item: ChecklistItem) => {
    const planFeature = item.requiresPlan ? PLAN_FEATURE_OF_ITEM[item.key] : undefined;
    if (planFeature) {
      navigate(planFeaturePath(planFeature));
      return;
    }
    const href = item.href && item.href.startsWith('/admin') ? item.href : FALLBACK_HREF[item.key] ?? item.href;
    if (!href) return;
    if (/^https?:\/\//i.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
    else navigate(href);
  };

  // A dispensa vale para a paróquia inteira (todos os administradores): pede confirmação
  const dismiss = async () => {
    const ok = await confirmAction({
      title: 'Esconder os primeiros passos?',
      text: 'O cartão some do Início para toda a equipe da paróquia. Dá para trazê-lo de volta depois, no próprio Início, pelo link "Mostrar os primeiros passos da paróquia".',
      confirmLabel: 'Esconder',
    });
    if (!ok) return;
    setDismissing(true);
    try {
      await api.post('/onboarding/dismiss', { parishId });
      setData((current) => (current ? { ...current, dismissed: true } : current));
      notify.info('Primeiros passos escondidos. Os atalhos continuam no menu.');
    } catch (error) {
      notify.error(getErrorMessage(error, 'Não foi possível esconder agora'));
    } finally {
      setDismissing(false);
    }
  };

  return (
    <section className={`onb-card${showDone ? ' is-showing-done' : ''}`} aria-labelledby="onb-title">
      <div className="onb-card__head">
        <div>
          <h2 id="onb-title" className="onb-card__title">
            Primeiros passos da paróquia
          </h2>
          <p className="onb-card__subtitle">
            {done} de {total} concluídos — cada item leva direto à tela certa.
          </p>
        </div>
        <button type="button" className="team-btn is-small" onClick={() => void dismiss()} disabled={dismissing}>
          {dismissing ? 'Dispensando…' : 'Dispensar'}
        </button>
      </div>
      <div
        className="onb-progress"
        role="progressbar"
        aria-label="Progresso dos primeiros passos"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${done} de ${total} concluídos`}
      >
        <div className="onb-progress__bar" style={{ width: `${percent}%` }} />
      </div>
      <ul className="onb-list">
        {listed.map((item) =>
          item.requiresPlan ? (
            // Fora do progresso: nem pendente nem feito — leva ao que o plano completo oferece
            <li key={item.key}>
              <button type="button" className="onb-item" onClick={() => open(item)}>
                <span className="onb-item__check" aria-hidden="true" style={{ visibility: 'hidden' }} />
                <span className="onb-item__label">
                  {item.label}
                  <span className="sr-only"> (faz parte do plano completo)</span>
                </span>
                <span className="planv-badge planv-badge--plan" aria-hidden="true">
                  plano completo
                </span>
              </button>
            </li>
          ) : (
            <li key={item.key}>
              <button type="button" className={`onb-item${item.done ? ' is-done' : ''}`} onClick={() => open(item)}>
                <span className="onb-item__check" aria-hidden="true">
                  {item.done ? '✓' : ''}
                </span>
                <span className="onb-item__label">
                  {item.label}
                  <span className="sr-only">{item.done ? ' (concluído)' : ' (pendente)'}</span>
                </span>
                {typeof item.count === 'number' && item.count > 0 && <span className="onb-item__count">{item.count}</span>}
              </button>
            </li>
          ),
        )}
      </ul>
      {doneItems.length > 0 && (
        <button
          type="button"
          className="ui-link-button"
          style={{ display: 'inline-flex', alignItems: 'center', minHeight: 'var(--parish-touch-target)', marginTop: '0.25rem' }}
          aria-expanded={showDone}
          onClick={() => setShowDone((current) => !current)}
        >
          {showDone ? 'Esconder os concluídos' : doneItems.length === 1 ? 'Ver o item concluído' : `Ver os ${doneItems.length} concluídos`}
        </button>
      )}
    </section>
  );
};

export default OnboardingChecklistCard;
