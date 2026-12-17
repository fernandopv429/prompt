# Prompt Editor

Aplicação web para edição e versionamento de prompts, com servidor **MCP (Model Context Protocol)** integrado para atualizações via IA e gerenciamento de contatos salvos no PostgreSQL.

## Funcionalidades

- **Editor de Prompt com Histórico**: edição direta do prompt principal com salvamento de versões, visualização do histórico, restauração e exclusão de versões antigas.
- **Servidor MCP Integrado**: expõe ferramentas via **Streamable HTTP** (`/mcp`) e **SSE** (`/mcp/sse`) para que agentes de IA possam ler, atualizar, aplicar edições parciais, listar histórico e restaurar versões do prompt.
- **Contatos**: cadastro, busca, edição e exclusão manual de contatos diretamente no PostgreSQL.
- **Pronto para Docker / Coolify**: build otimizado em múltiplos estágios com Node.js 22 Alpine na porta `3000`.

## Variáveis de Ambiente

Configure as variáveis abaixo no seu arquivo `.env` local ou nas **Environment Variables** do Coolify:

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `DATABASE_URL` | Sim | String de conexão PostgreSQL (ex.: `postgres://usuario:senha@host:5432/banco`) |
| `MCP_API_KEY` | Sim (para usar MCP) | Token secreto exigido no header `Authorization: Bearer <token>` ou `X-API-Key` |
| `PANDAPE_API_KEY` | Opcional | Chave de API enviada no header `X-API-Key` ao sincronizar contatos com o Pandapé |
| `PORT` | Não | Porta HTTP do servidor (padrão: `3000`) |

As tabelas `editor_prompts`, `editor_prompt_versions` e `editor_contacts` são criadas automaticamente na inicialização do servidor.

## Executar Localmente

**Pré-requisitos:** Node.js 22+ e PostgreSQL.

```bash
npm install
npm run dev
```

Para build e execução em produção:

```bash
npm run build
npm run start
```

## Deploy com Docker / Coolify

O projeto já inclui `Dockerfile` configurado para escutar na porta `3000`.

1. Conecte o repositório no Coolify usando o build pack **Dockerfile**.
2. Defina `DATABASE_URL` e `MCP_API_KEY` nas variáveis de ambiente do serviço.
3. Faça o deploy.

## Conexão MCP

- **Streamable HTTP (recomendado):** `POST https://seu-dominio/mcp`
- **SSE (clientes legados):** `GET https://seu-dominio/mcp/sse`

Exemplo de configuração para clientes MCP:

```json
{
  "mcpServers": {
    "prompt-editor": {
      "url": "https://seu-dominio/mcp",
      "headers": {
        "Authorization": "Bearer SEU_MCP_API_KEY"
      }
    }
  }
}
```

### Ferramentas MCP disponíveis

- `get_prompt` — retorna o conteúdo atual do prompt principal.
- `update_prompt` — substitui o conteúdo completo do prompt e grava uma nova versão.
- `patch_prompt` — substitui um trecho específico do prompt e grava uma nova versão.
- `list_prompt_versions` — lista o histórico de versões salvas.
- `restore_prompt_version` — restaura uma versão anterior pelo UUID.
- `get_agent_status` — consulta se o agente de IA está ativo (`true`) ou desativado (`false`).
- `set_agent_active` — ativa (`active: true`) ou desativa (`active: false`) o agente de IA.
- `list_allowed_contacts` — lista os contatos específicos para os quais o agente está travado.
- `lock_agent_to_contact` — trava o agente para um contato específico (adicionando/atualizando sem duplicar).
- `unlock_agent_contact` — remove um contato específico da lista de contatos travados do agente.
