import React, { useEffect, useRef, useState } from 'react';
import { usePlanEntitlements } from '../hooks/usePlanEntitlements';
import { currentPlanShowcase, PLAN_REQUIRED_EVENT, setPlanShowcase, type PlanRequiredDetail } from '../services/planErrors';
import FeatureShowcase from '../pages/plan/FeatureShowcase';

/**
 * Guarda de rota do plano: recurso pago BLOQUEADO (modo "on" + comunidade sem
 * acesso) mostra a vitrine do recurso no lugar da tela — inclusive para quem
 * chega pela URL. Enquanto os entitlements carregam, mostra `fallback` (o
 * carregando de rota), para a vitrine não piscar em quem tem o plano.
 * Fora do modo "on", com acesso (piloto, teste, pagante) ou SYSTEM_ADMIN, o
 * backend manda tudo liberado e a tela abre como sempre.
 *
 * Modo SUAVE (`soft`, ou recurso de nível paróquia para quem não administra a
 * paróquia): o /me/entitlements é o "tudo ou nada" da comunidade principal,
 * mas o backend libera as rotas "minhas" (catequista com turma em comunidade
 * com plano, a própria escala, as próprias pastorais) e os recursos de nível
 * paróquia quando outra comunidade tem plano. Nesses casos a tela ABRE e a
 * vitrine só entra se uma chamada deste recurso devolver 403 PLAN_REQUIRED.
 *
 * Com a vitrine na tela, a guarda avisa `setPlanShowcase`: a faixa de plano do
 * AdminLayout e o toast de erro da tela deixam de repetir o mesmo aviso.
 */
const PlanGate: React.FC<{ feature: string; soft?: boolean; fallback?: React.ReactNode; children: React.ReactNode }> = ({
  feature,
  soft = false,
  fallback = null,
  children,
}) => {
  const { isLocked, isSoftLocked, baseLocked, ready } = usePlanEntitlements();
  // O backend recusou este recurso nesta tela (403 PLAN_REQUIRED com a mesma chave)
  const [denied, setDenied] = useState(false);
  // Valores atuais para o ouvinte decidir, na hora do 403, se a vitrine vai entrar
  const latest = useRef({ soft, ready, baseLocked, isSoftLocked });
  latest.current = { soft, ready, baseLocked, isSoftLocked };

  useEffect(() => {
    setDenied(false);
    const onPlanError = (event: Event) => {
      const detail = (event as CustomEvent<PlanRequiredDetail>).detail;
      if (detail?.code !== 'PLAN_REQUIRED' || detail.feature !== feature) return;
      setDenied(true);
      const now = latest.current;
      if (now.soft ? now.ready && now.baseLocked(feature) : now.isSoftLocked(feature)) setPlanShowcase(feature);
    };
    window.addEventListener(PLAN_REQUIRED_EVENT, onPlanError);
    return () => {
      window.removeEventListener(PLAN_REQUIRED_EVENT, onPlanError);
      if (currentPlanShowcase() === feature) setPlanShowcase(null);
    };
  }, [feature]);

  // Rota "minha": abre já (sem esperar os entitlements); a vitrine depende do 403
  const showcase: 'locked' | 'denied' | null = soft
    ? denied && ready && baseLocked(feature)
      ? 'denied'
      : null
    : !ready
      ? null
      : isLocked(feature)
        ? 'locked'
        : isSoftLocked(feature) && denied
          ? 'denied'
          : null;

  useEffect(() => {
    if (!showcase) return undefined;
    setPlanShowcase(feature);
    return () => {
      if (currentPlanShowcase() === feature) setPlanShowcase(null);
    };
  }, [showcase, feature]);

  if (!soft && !ready) return <>{fallback}</>;
  if (showcase === 'locked') return <FeatureShowcase feature={feature} />;
  if (showcase === 'denied') return <FeatureShowcase feature={feature} forceLocked />;
  return <>{children}</>;
};

export default PlanGate;
