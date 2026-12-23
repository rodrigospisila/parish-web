import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { publicApi } from '../components/team/PublicFrame';
import './LegalPages.css';
// Suporte configurável (VITE_SUPPORT_EMAIL / VITE_SUPPORT_WHATSAPP); sem env, o e-mail de sempre
import { SUPPORT_EMAIL, SUPPORT_WHATSAPP_LABEL, supportWhatsappUrl } from './public/LandingSupport';

const UPDATED = '2026-07-23';
/** Correção dos fatos da política (localização, prestadores, crianças, dízimo, retenção) e página de exclusão. */
const PRIVACY_UPDATED = '2026-12-22';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** '2026-07-14' → '14 de julho de 2026' (meio-dia, para o fuso não virar o dia). */
function longDate(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * Versão que o aceite grava (acceptedTermsVersion), lida da API pública: a página mostra a mesma
 * que fica registrada para cada pessoa. Sem resposta, a linha da versão simplesmente não aparece.
 */
function usePolicyVersion(enabled: boolean): string {
  const [version, setVersion] = useState('');
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    publicApi
      .get<{ policyVersion?: unknown }>('/legal/policy-version', { timeout: 10_000 })
      .then(({ data }) => {
        if (!cancelled && typeof data?.policyVersion === 'string') setVersion(data.policyVersion);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return version;
}

/** O app do fiel já está em alguma loja (GET /public/app-config)? Falso até responder, como na landing. */
function useAppInStore(): boolean {
  const [inStore, setInStore] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const https = (u: unknown) => typeof u === 'string' && /^https:\/\//i.test(u);
    publicApi
      .get<{ iosUrl?: unknown; androidUrl?: unknown }>('/public/app-config', { timeout: 10_000 })
      .then(({ data }) => {
        if (!cancelled) setInStore(https(data?.iosUrl) || https(data?.androidUrl));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return inStore;
}

const Layout: React.FC<{ title: string; updated?: string; showPolicyVersion?: boolean; children: React.ReactNode }> = ({
  title,
  updated = UPDATED,
  showPolicyVersion = false,
  children,
}) => {
  const policyVersion = usePolicyVersion(showPolicyVersion);
  // Versão do aceite mais antiga que o texto: mostrá-la diria que vale um texto que não é o desta página.
  // A linha aparece quando a versão gravada no aceite acompanha (ou passa) a última atualização.
  const acceptedVersion = ISO_DAY.test(policyVersion) && policyVersion >= updated ? longDate(policyVersion) : '';
  const navigate = useNavigate();
  const location = useLocation();
  // Veio de outra tela do site (doação, convite, landing): "Voltar" leva de volta a ela; aberta direto, vai ao início
  const cameFromSite = location.key !== 'default';

  useEffect(() => {
    const previous = document.title;
    document.title = `${title} — Parish`;
    return () => {
      document.title = previous;
    };
  }, [title]);

  return (
    <div className="legal-page">
      <div className="legal-page-top">
        <Link to="/" className="legal-page-brand" aria-label="Parish — início">
          <img src="/brand/parish-logo-horizontal-cor.svg" alt="" width={83} height={32} />
        </Link>
        {cameFromSite ? (
          <button type="button" className="legal-page-back" onClick={() => navigate(-1)}>
            ← Voltar
          </button>
        ) : (
          <Link to="/" className="legal-page-back">
            ← Voltar
          </Link>
        )}
      </div>
      <h1>{title}</h1>
      <p className="legal-page-muted legal-page-updated">
        Parish — Gestão paroquial · Última atualização: <span className="legal-page-nowrap">{longDate(updated)}</span>
        {acceptedVersion && (
          <>
            {' '}· Versão registrada no aceite: <span className="legal-page-nowrap">{acceptedVersion}</span>
          </>
        )}
      </p>
      {children}
      <footer className="legal-page-footer">
        <nav aria-label="Páginas do Parish">
          <Link to="/privacidade">Privacidade</Link>
          <Link to="/termos">Termos de uso</Link>
          <Link to="/suporte">Suporte</Link>
        </nav>
        <p className="legal-page-muted">
          Dúvidas? <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
        </p>
      </footer>
    </div>
  );
};

export const PrivacyPage: React.FC = () => (
  <Layout title="Política de Privacidade" updated={PRIVACY_UPDATED} showPolicyVersion>
    <p>
      O <strong>Parish</strong> é uma plataforma de gestão para dioceses, paróquias e comunidades
      católicas, com um painel na internet e um aplicativo para celular. Esta política descreve como
      tratamos seus dados, em conformidade com a Lei Geral de Proteção de Dados (LGPD, Lei nº 13.709/2018).
    </p>

    <h2>Dados que coletamos</h2>
    <ul>
      <li>
        <strong>Cadastro:</strong> nome, e-mail, celular, data de nascimento, endereço e a
        comunidade/paróquia à qual você se vincula; CPF e RG quando a paróquia os registra.
      </li>
      <li>
        <strong>Vida na comunidade:</strong> pastorais, escalas, trocas, presenças, formação, visitas,
        eventos, intenções e pedidos de oração.
      </li>
      <li>
        <strong>Catequese:</strong> dados do catequizando e do responsável, turma, presenças e faltas,
        atestados anexados a faltas e documentos enviados na inscrição (por exemplo, a certidão de batismo).
      </li>
      <li><strong>Sacramentos:</strong> os registros sacramentais da paróquia e as certidões emitidas.</li>
      <li>
        <strong>Dízimo e doações:</strong> nome, e-mail, CPF (exigido pelo provedor de pagamento para
        cartão e boleto, e opcional no Pix), valores, datas, forma de pagamento e recibos. Na doação pelo
        site, o endereço de internet (IP) é registrado para prevenir fraudes.
      </li>
      <li>
        <strong>Fotos e arquivos:</strong> a foto de perfil e os documentos que você ou a sua paróquia
        enviam.
      </li>
      <li>
        <strong>Conta e segurança:</strong> e-mail ou celular de acesso, senha (guardada em formato
        irreversível), verificação em duas etapas, aparelhos usados para entrar e registros de acesso.
      </li>
      <li>
        <strong>Aparelho e notificações:</strong> o identificador do aparelho para enviar notificações e o
        nome do aparelho, para avisar quando a sua conta entra em um aparelho novo.
      </li>
      <li><strong>Uso do aplicativo:</strong> estatísticas somadas por dia, sem identificar pessoas.</li>
      <li>
        <strong>Localização (opcional):</strong> em <em>"Missas por perto"</em>, o mapa usa a posição do
        seu aparelho para mostrar a região em volta. A área do mapa é enviada ao servidor{' '}
        <strong>apenas para buscar as igrejas</strong> e <strong>não é gravada</strong>. Se você sugerir a
        posição de uma igreja, a coordenada enviada <strong>fica registrada</strong> junto com a sugestão.
      </li>
    </ul>
    <p>
      Como o Parish é usado por comunidades católicas, os dados que ligam você a uma paróquia revelam
      convicção religiosa, que a LGPD trata como <strong>dado sensível</strong>. Por isso o acesso a eles é
      restrito por papel e eles nunca são usados para publicidade.
    </p>

    <h2>Crianças e adolescentes</h2>
    <p>
      Crianças e adolescentes são cadastrados ligados a um responsável. A inscrição na catequese pelo
      aplicativo é feita pelo responsável, que aceita o termo da catequese e responde à parte sobre uso de
      imagem. Coletamos só o necessário para a atividade.
    </p>
    <p>
      <strong>Conferência automática de documentos:</strong> vem desligada. Quando a paróquia liga esse
      recurso, os documentos enviados na inscrição são lidos por um serviço de inteligência artificial da
      Anthropic, nos Estados Unidos, apenas para conferir se o nome e a data batem com a inscrição. Quem
      decide é a equipe da catequese. Documento recusado é apagado.
    </p>

    <h2>Como usamos</h2>
    <p>
      Para autenticar seu acesso, exibir a agenda e as informações da sua comunidade, organizar
      escalas, pastorais e catequese, registrar o dízimo e as doações e enviar avisos e comunicados da sua
      paróquia (no aplicativo, por e-mail, SMS ou WhatsApp). Não vendemos seus dados.
    </p>

    <h2>Compartilhamento</h2>
    <p>
      Seus dados ficam visíveis só para as pessoas da sua paróquia que precisam deles, conforme o papel de
      cada uma na plataforma. Uma paróquia não vê os dados de outra. Para funcionar, o Parish usa estes
      prestadores de serviço:
    </p>
    <ul>
      <li><strong>Railway:</strong> hospedagem do servidor e do banco de dados.</li>
      <li><strong>Vercel:</strong> hospedagem do site e do painel.</li>
      <li><strong>Expo, Apple e Google:</strong> envio das notificações no celular.</li>
      <li><strong>Twilio:</strong> SMS e WhatsApp (códigos de verificação, avisos e lembretes).</li>
      <li><strong>Provedor de e-mail:</strong> envio de e-mails.</li>
      <li>
        <strong>Asaas ou Mercado Pago:</strong> pagamento do dízimo e das doações, na conta da própria
        paróquia; o Asaas também cobra a assinatura das paróquias.
      </li>
      <li>
        <strong>Anthropic:</strong> conferência automática de documentos da catequese, só nas paróquias que
        ligarem o recurso.
      </li>
      <li>
        <strong>OpenStreetMap e Esri:</strong> mapas e busca de endereços; recebem a área do mapa exibida,
        o texto buscado e o endereço de internet do aparelho.
      </li>
    </ul>
    <p>Alguns desses prestadores ficam fora do Brasil, principalmente nos Estados Unidos.</p>

    <h2>Seus direitos (LGPD)</h2>
    <p>
      Você pode pedir acesso, correção, portabilidade, anonimização ou exclusão dos seus dados, saber com
      quem foram compartilhados e revogar consentimentos. No aplicativo, em{' '}
      <strong>Perfil › Privacidade</strong>, você baixa os seus dados, muda os seus consentimentos e exclui a
      sua conta (<strong>Excluir minha conta</strong>). No painel, use o menu <strong>Privacidade</strong>.
      Veja também <Link to="/excluir-conta">como excluir a sua conta</Link>. Quem não tem conta (por
      exemplo, um catequizando ou alguém cadastrado pela secretaria) faz o pedido à secretaria da paróquia.
      Para qualquer outro pedido, escreva para <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
    </p>

    <h2>Por quanto tempo guardamos</h2>
    <ul>
      <li>Conta no aplicativo: enquanto estiver ativa. Ao excluir a conta, os seus dados pessoais são apagados ou anonimizados.</li>
      <li>
        Registros sacramentais (livro paroquial) e lançamentos financeiros da paróquia continuam guardados
        pela paróquia depois da exclusão, como exigem a lei e as normas da Igreja; o restante do seu
        cadastro é anonimizado.
      </li>
      <li>Registros de acesso: 180 dias.</li>
      <li>Registros de alterações (auditoria): 5 anos, sem o seu nome depois que a conta é excluída.</li>
      <li>Documento da catequese recusado: apagado na recusa.</li>
      <li>Códigos de verificação e de recuperação de senha: 30 minutos.</li>
    </ul>

    <h2>Segurança</h2>
    <p>
      Os dados ficam separados por paróquia, com o acesso conferido no servidor a cada consulta. Senhas são
      guardadas em formato irreversível, credenciais de pagamento e de verificação em duas etapas são
      cifradas e toda a comunicação usa conexão segura (HTTPS).
    </p>
  </Layout>
);

export const DeleteAccountPage: React.FC = () => (
  <Layout title="Excluir a sua conta" updated={PRIVACY_UPDATED}>
    <p>
      Esta página explica como excluir a sua conta do aplicativo <strong>Parish</strong> (Parish — Gestão
      paroquial, mantido pela equipe do Parish) e o que acontece com os seus dados.
    </p>

    <h2>Pelo aplicativo</h2>
    <ol>
      <li>Abra o aplicativo Parish e entre na sua conta.</li>
      <li>Toque em <strong>Perfil</strong> e depois em <strong>Privacidade</strong>.</li>
      <li>Toque em <strong>Excluir minha conta</strong> e confirme com a sua senha.</li>
    </ol>
    <p>No painel pela internet, o caminho é o menu <strong>Privacidade</strong>.</p>

    <h2>Sem o aplicativo</h2>
    <p>
      Se você não tem mais o aplicativo ou não consegue entrar, peça a exclusão por e-mail para{' '}
      <a href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Pedido de exclusão de conta')}`}>{SUPPORT_EMAIL}</a>
      {supportWhatsappUrl() && (
        <>
          {' '}ou pelo WhatsApp{' '}
          <a
            href={supportWhatsappUrl('Olá! Quero excluir a minha conta do Parish.') ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
          >
            {SUPPORT_WHATSAPP_LABEL}
          </a>
        </>
      )}
      , informando o nome e o e-mail ou o celular usados na conta. Para a sua segurança, podemos pedir uma
      confirmação de que a conta é sua.
    </p>

    <h2>O que é apagado</h2>
    <ul>
      <li>Nome, e-mail, celular, senha e foto de perfil da conta.</li>
      <li>Aparelhos conectados, notificações, favoritos e o vínculo com as comunidades.</li>
      <li>
        No seu cadastro de membro: os dados pessoais, os vínculos com pastorais, as escalas futuras, os
        consentimentos e os documentos da catequese.
      </li>
      <li>O dízimo automático, se houver, é cancelado.</li>
    </ul>

    <h2>O que é guardado</h2>
    <ul>
      <li>
        Registros sacramentais (livro paroquial) e lançamentos financeiros da paróquia, que a lei e as
        normas da Igreja mandam guardar. O histórico de participação na comunidade fica sem identificar você.
      </li>
      <li>
        Mensagens que você enviou à comunidade ou à catequese continuam lá, assinadas como "Usuário removido".
      </li>
      <li>Registros de acesso por 180 dias e de alterações (auditoria) por 5 anos, sem o seu nome.</li>
    </ul>
    <p>
      Se você é a única pessoa que administra uma paróquia, passe a administração a outra pessoa antes de
      excluir a conta. Mais detalhes na <Link to="/privacidade">Política de Privacidade</Link>.
    </p>
  </Layout>
);

export const TermsPage: React.FC = () => (
  <Layout title="Termos de Uso" showPolicyVersion>
    <p>
      Ao usar o <strong>Parish</strong>, você concorda com estes termos. O app destina-se à gestão e à
      participação em atividades de dioceses, paróquias e comunidades católicas.
    </p>

    <h2>Conta e responsabilidade</h2>
    <ul>
      <li>Você é responsável por manter a confidencialidade das suas credenciais.</li>
      <li>Os conteúdos que você cadastra devem ser verdadeiros e respeitar terceiros e a legislação.</li>
      <li>O acesso a funções administrativas depende do papel atribuído pela sua paróquia/diocese.</li>
    </ul>

    <h2>Uso aceitável</h2>
    <p>
      É proibido usar a plataforma para fins ilícitos, enviar conteúdo ofensivo ou tentar acessar
      dados de terceiros sem autorização.
    </p>

    <h2>Disponibilidade</h2>
    <p>
      O serviço é fornecido "no estado em que se encontra". Podemos atualizar, suspender ou encerrar
      funcionalidades, buscando sempre comunicar mudanças relevantes.
    </p>

    <h2>Contato</h2>
    <p>
      Fale conosco em <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
    </p>
  </Layout>
);

export const SupportPage: React.FC = () => {
  const appInStore = useAppInStore();
  return (
    <Layout title="Suporte">
      <p>Precisa de ajuda com o <strong>Parish</strong>? Estamos à disposição.</p>

      <h2>Fale conosco</h2>
      <p>
        E-mail: <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a><br />
        {supportWhatsappUrl() && (
          <>
            WhatsApp:{' '}
            <a href={supportWhatsappUrl('Olá! Preciso de ajuda com o Parish.') ?? undefined} target="_blank" rel="noopener noreferrer">
              {SUPPORT_WHATSAPP_LABEL}
            </a>
            <br />
          </>
        )}
        Respondemos, em geral, em até 2 dias úteis.
      </p>

      <h2>Perguntas frequentes</h2>
      <ul>
        <li>
          <strong>Como entro no app?</strong>{' '}
          {appInStore
            ? 'Crie a sua conta no próprio app com o celular ou o e-mail e escolha a sua comunidade. Depois, entre com o celular ou o e-mail e a senha.'
            : 'O app Parish está chegando às lojas. Até lá, a secretaria da sua paróquia cuida do seu cadastro. Quando o app sair, crie a sua conta nele com o celular ou o e-mail e escolha a sua comunidade.'}
        </li>
        <li>
          <strong>Esqueci minha senha.</strong> Toque em "Esqueci minha senha" na tela de entrada do app ou do
          painel.
        </li>
        <li>
          <strong>Não encontro minha comunidade.</strong> Procure pela cidade no mapa do app. Se a igreja não
          aparecer, escreva para o suporte com o nome da igreja e a cidade.
        </li>
        <li>
          <strong>Sou da secretaria ou pároco e quero usar o Parish.</strong> Procure a sua paróquia em{' '}
          <Link to="/#encontre">Encontre sua paróquia</Link> e peça o acesso. A equipe do Parish confere o pedido
          antes de liberar.
        </li>
        <li>
          <strong>Recebi um convite e o link não abre.</strong> O convite vale por 7 dias. Se venceu, peça um novo a
          quem convidou você.
        </li>
        <li>
          <strong>Como baixo os meus dados ou excluo a minha conta?</strong> No aplicativo, em Perfil ›
          Privacidade, você baixa os seus dados e exclui a conta (Excluir minha conta). No painel, use o menu
          Privacidade. Sem o aplicativo, veja <Link to="/excluir-conta">como pedir a exclusão</Link>.
        </li>
      </ul>
    </Layout>
  );
};
