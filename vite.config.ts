import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => {
  // Sem VITE_API_URL o build "passa", mas o painel chama "undefined/..." em ~20
  // pontos. Em build de produção (Vercel e CI), melhor falhar com mensagem clara.
  if (command === 'build' && mode === 'production') {
    const env = loadEnv(mode, '.', 'VITE_')
    if (!env.VITE_API_URL?.trim()) {
      throw new Error(
        'VITE_API_URL não definida: configure a URL da API (ex.: https://…/api/v1) nas variáveis do ambiente antes do build.',
      )
    }
  }

  return {
    plugins: [react()],
    build: {
      // Um CSS só, mesmo quando as telas forem carregadas sob demanda
      // (React.lazy): o painel depende da ordem da cascata entre as folhas das
      // telas (ex.: título de modal com cabeçalho escuro). Com CSS por pedaço,
      // a ordem mudaria conforme a tela aberta.
      cssCodeSplit: false,
    },
    server: {
      port: 5173,
      host: true,
    },
  }
})
