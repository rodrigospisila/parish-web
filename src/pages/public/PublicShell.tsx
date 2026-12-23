import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import './DonatePage.css';

interface Props {
  kicker?: string;
  title: string;
  subtitle?: string | null;
  logoUrl?: string | null;
  children: React.ReactNode;
}

/** Moldura das páginas públicas de doação: faixa com identidade da paróquia + conteúdo + rodapé Parish. */
const PublicShell: React.FC<Props> = ({ kicker, title, subtitle, logoUrl, children }) => {
  const [logoBroken, setLogoBroken] = useState(false);
  const showLogo = Boolean(logoUrl) && !logoBroken;

  return (
    <div className="donate-page">
      <header className="donate-hero">
        <div className="donate-hero-inner">
          {/* Sem logo da paróquia, o símbolo do Parish (a inicial do título virava "S" de "Sua oferta") */}
          {showLogo ? (
            <img className="donate-logo" src={logoUrl ?? undefined} alt="" onError={() => setLogoBroken(true)} />
          ) : (
            <img className="donate-logo" src="/brand/parish-simbolo-cor.svg" alt="Parish" />
          )}
          <div className="donate-hero-text">
            {kicker && <div className="donate-hero-kicker">{kicker}</div>}
            <h1 className="donate-hero-title">{title}</h1>
            {subtitle && <div className="donate-hero-subtitle">{subtitle}</div>}
          </div>
        </div>
      </header>
      <main className="donate-main">{children}</main>
      <footer className="donate-footer">
        <Link to="/" aria-label="Parish — início" style={{ display: 'inline-block' }}>
          <img src="/brand/parish-logo-horizontal-cor.svg" alt="" />
        </Link>
        <div>
          Ofertas online com segurança ·{' '}
          {/* Nova aba: a página de doação tem formulário, e trocar de rota apagaria o que foi preenchido */}
          <Link to="/privacidade" target="_blank" rel="noopener noreferrer">
            Privacidade
          </Link>
        </div>
      </footer>
    </div>
  );
};

export default PublicShell;
