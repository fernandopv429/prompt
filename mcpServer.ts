import crypto from 'node:crypto';
import type { Express, Request, Response, NextFunction } from 'express';
import type { Pool } from 'pg';
import {
  AGENT_TRIGGER_LOCAL_DIGITS,
  AGENT_TRIGGER_PHONE_DIGITS,
  formatPhoneDisplayFromDigits,
  getAgentControlState,
  setAgentActive,
  upsertContactWithSync,
} from './agentControl';
import { normalizePhoneDigits } from './pandapeSync';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PROMPT_LENGTH = 500_000;
const MAX_SSE_SESSIONS = 50;
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface MainPromptRecord {
  id: string;
  title: string;
  created_at: string;
  latest_content: string;
  latest_version_id: string | null;
  latest_version_created_at: string | null;
}

interface SseSession {
  res: Response;
  heartbeat: ReturnType<typeof setInterval>;
}

export const MCP_TOOLS = [
  {
    name: 'get_prompt',
    description:
      'Obtém o conteúdo atual (última versão salva) do prompt principal, incluindo ID e data da última atualização.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'update_prompt',
    description:
      'Atualiza o prompt principal substituindo todo o conteúdo e salvando automaticamente uma nova versão no histórico.',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: 'O novo conteúdo completo do prompt.',
        },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  {
    name: 'patch_prompt',
    description:
      'Substitui um trecho exato dentro do prompt atual por um novo texto, criando uma nova versão no histórico sem precisar reenviar o prompt inteiro.',
    inputSchema: {
      type: 'object',
      properties: {
        search: {
          type: 'string',
          description: 'Trecho exato atual presente no prompt que deve ser substituído.',
        },
        replace: {
          type: 'string',
          description: 'Novo texto que substituirá o trecho encontrado.',
        },
        replace_all: {
          type: 'boolean',
          description: 'Se true, substitui todas as ocorrências encontradas. Padrão: false.',
        },
      },
      required: ['search', 'replace'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_prompt_versions',
    description:
      'Lista o histórico de versões salvas do prompt principal (da mais recente para a mais antiga).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Número máximo de versões a retornar (entre 1 e 50, padrão 10).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'restore_prompt_version',
    description:
      'Restaura uma versão anterior do histórico pelo seu UUID, criando uma nova versão ativa com o conteúdo daquela versão.',
    inputSchema: {
      type: 'object',
      properties: {
        version_id: {
          type: 'string',
          description: 'UUID da versão do histórico que deve ser restaurada.',
        },
      },
      required: ['version_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_agent_status',
    description:
      'Consulta se o agente de IA está ativado (active: true) ou desativado (active: false), e se está travado para contatos específicos.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'set_agent_active',
    description:
      'Ativa (active: true) ou desativa (active: false) o agente de IA.',
    inputSchema: {
      type: 'object',
      properties: {
        active: {
          type: 'boolean',
          description: 'true para ativar o agente de IA; false para desativar o agente de IA.',
        },
      },
      required: ['active'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_allowed_contacts',
    description:
      'Lista todos os contatos cadastrados/autorizados para os quais o agente de IA está travado para responder.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'lock_agent_to_contact',
    description:
      'Cria, cadastra, salva ou atualiza um contato (telefone, nome e experiências de trabalho) sem duplicar, sincroniza com o Pandapé e trava o agente de IA para responder apenas aos contatos cadastrados.',
    inputSchema: {
      type: 'object',
      properties: {
        phone: {
          type: 'string',
          description: 'Número de telefone com DDD (ex.: "5511999998888" ou "(11) 99999-8888").',
        },
        name: {
          type: 'string',
          description: 'Nome da pessoa (opcional).',
        },
        work_experience: {
          type: 'string',
          description: 'Experiências de trabalho ou perfil do contato (opcional).',
        },
      },
      required: ['phone'],
      additionalProperties: false,
    },
  },
  {
    name: 'unlock_agent_contact',
    description:
      'Exclui/remove um contato específico cadastrado (por telefone ou UUID) da lista de contatos autorizados do agente.',
    inputSchema: {
      type: 'object',
      properties: {
        phone: {
          type: 'string',
          description: 'Número de telefone do contato a ser removido.',
        },
        contact_id: {
          type: 'string',
          description: 'UUID do contato a ser removido.',
        },
      },
      additionalProperties: false,
    },
  },
] as const;

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function timingSafeCompare(provided: string, expected: string): boolean {
  return crypto.timingSafeEqual(sha256Buffer(provided), sha256Buffer(expected));
}

function extractApiKey(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) {
      return match[1].trim();
    }
  }

  const apiKeyHeader = req.headers['x-api-key'];
  if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim().length > 0) {
    return apiKeyHeader.trim();
  }

  return null;
}

export function isMcpConfigured(): boolean {
  return Boolean(process.env.MCP_API_KEY?.trim());
}

export async function getOrCreateMainPrompt(pool: Pool): Promise<MainPromptRecord> {
  const client = await pool.connect();
  try {
    const result = await client.query(`
      SELECT p.id,
             'Main Prompt' AS title,
             p.created_at,
             COALESCE(latest.content, '') AS latest_content,
             latest.id AS latest_version_id,
             latest.created_at AS latest_version_created_at
      FROM editor_prompts p
      LEFT JOIN LATERAL (
        SELECT pv.id, pv.content, pv.created_at
        FROM editor_prompt_versions pv
        WHERE pv.prompt_id = p.id
        ORDER BY pv.created_at DESC
        LIMIT 1
      ) latest ON true
      ORDER BY p.created_at ASC
      LIMIT 1
    `);

    if (result.rows.length > 0) {
      return result.rows[0] as MainPromptRecord;
    }

    await client.query('BEGIN');
    try {
      const promptResult = await client.query(
        'INSERT INTO editor_prompts (id) VALUES (DEFAULT) RETURNING id, created_at'
      );
      const prompt = promptResult.rows[0];
      const versionResult = await client.query(
        "INSERT INTO editor_prompt_versions (prompt_id, content) VALUES ($1, '') RETURNING id, content, created_at",
        [prompt.id]
      );
      await client.query('COMMIT');

      return {
        id: prompt.id,
        title: 'Main Prompt',
        created_at: prompt.created_at,
        latest_content: versionResult.rows[0].content,
        latest_version_id: versionResult.rows[0].id,
        latest_version_created_at: versionResult.rows[0].created_at,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  } finally {
    client.release();
  }
}

interface ToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  isError: boolean;
}

function makeToolSuccess(payload: unknown): ToolCallResult {
  return {
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
      },
    ],
    isError: false,
  };
}

function makeToolError(message: string): ToolCallResult {
  return {
    content: [
      {
        type: 'text',
        text: message,
      },
    ],
    isError: true,
  };
}

async function executeTool(
  pool: Pool,
  name: string,
  args: Record<string, unknown>
): Promise<ToolCallResult> {
  if (!process.env.DATABASE_URL) {
    return makeToolError('DATABASE_URL is not configured on the server.');
  }

  switch (name) {
    case 'get_prompt': {
      const prompt = await getOrCreateMainPrompt(pool);
      return makeToolSuccess({
        prompt_id: prompt.id,
        title: prompt.title,
        version_id: prompt.latest_version_id,
        updated_at: prompt.latest_version_created_at || prompt.created_at,
        character_count: prompt.latest_content.length,
        content: prompt.latest_content,
      });
    }

    case 'update_prompt': {
      const { content } = args;
      if (typeof content !== 'string') {
        return makeToolError('Invalid argument: "content" must be a string.');
      }
      if (content.length > MAX_PROMPT_LENGTH) {
        return makeToolError(
          `Content exceeds maximum allowed length of ${MAX_PROMPT_LENGTH} characters.`
        );
      }

      const prompt = await getOrCreateMainPrompt(pool);
      const inserted = await pool.query(
        'INSERT INTO editor_prompt_versions (prompt_id, content) VALUES ($1, $2) RETURNING id, prompt_id, created_at',
        [prompt.id, content]
      );
      const version = inserted.rows[0];

      return makeToolSuccess({
        status: 'updated',
        prompt_id: version.prompt_id,
        version_id: version.id,
        created_at: version.created_at,
        character_count: content.length,
      });
    }

    case 'patch_prompt': {
      const { search, replace, replace_all } = args;
      if (typeof search !== 'string' || search.length === 0) {
        return makeToolError('Invalid argument: "search" must be a non-empty string.');
      }
      if (typeof replace !== 'string') {
        return makeToolError('Invalid argument: "replace" must be a string.');
      }
      if (replace_all !== undefined && typeof replace_all !== 'boolean') {
        return makeToolError('Invalid argument: "replace_all" must be a boolean.');
      }

      const prompt = await getOrCreateMainPrompt(pool);
      const currentContent = prompt.latest_content || '';

      if (!currentContent.includes(search)) {
        return makeToolError(
          'The "search" snippet was not found in the current prompt. Call get_prompt first to inspect the exact text.'
        );
      }

      let updatedContent: string;
      let replacements = 0;

      if (replace_all) {
        const parts = currentContent.split(search);
        replacements = parts.length - 1;
        updatedContent = parts.join(replace);
      } else {
        const idx = currentContent.indexOf(search);
        replacements = 1;
        updatedContent =
          currentContent.slice(0, idx) + replace + currentContent.slice(idx + search.length);
      }

      if (updatedContent.length > MAX_PROMPT_LENGTH) {
        return makeToolError(
          `Resulting prompt exceeds maximum allowed length of ${MAX_PROMPT_LENGTH} characters.`
        );
      }

      const inserted = await pool.query(
        'INSERT INTO editor_prompt_versions (prompt_id, content) VALUES ($1, $2) RETURNING id, prompt_id, created_at',
        [prompt.id, updatedContent]
      );
      const version = inserted.rows[0];

      return makeToolSuccess({
        status: 'patched',
        prompt_id: version.prompt_id,
        version_id: version.id,
        replacements,
        created_at: version.created_at,
        character_count: updatedContent.length,
      });
    }

    case 'list_prompt_versions': {
      let limit = 10;
      if (args.limit !== undefined) {
        if (typeof args.limit !== 'number' || !Number.isFinite(args.limit)) {
          return makeToolError('Invalid argument: "limit" must be a number.');
        }
        limit = Math.min(50, Math.max(1, Math.floor(args.limit)));
      }

      const prompt = await getOrCreateMainPrompt(pool);
      const result = await pool.query(
        'SELECT id, prompt_id, content, created_at FROM editor_prompt_versions WHERE prompt_id = $1 ORDER BY created_at DESC LIMIT $2',
        [prompt.id, limit]
      );

      return makeToolSuccess({
        prompt_id: prompt.id,
        count: result.rows.length,
        versions: result.rows.map((row, index) => ({
          version_id: row.id,
          is_latest: index === 0,
          created_at: row.created_at,
          character_count: typeof row.content === 'string' ? row.content.length : 0,
          content: row.content,
        })),
      });
    }

    case 'restore_prompt_version': {
      const { version_id } = args;
      if (typeof version_id !== 'string' || !UUID_REGEX.test(version_id)) {
        return makeToolError('Invalid argument: "version_id" must be a valid UUID.');
      }

      const prompt = await getOrCreateMainPrompt(pool);
      const existing = await pool.query(
        'SELECT id, content FROM editor_prompt_versions WHERE id = $1 AND prompt_id = $2',
        [version_id, prompt.id]
      );

      if (existing.rows.length === 0) {
        return makeToolError(`Version "${version_id}" was not found.`);
      }

      const contentToRestore = existing.rows[0].content as string;
      const inserted = await pool.query(
        'INSERT INTO editor_prompt_versions (prompt_id, content) VALUES ($1, $2) RETURNING id, prompt_id, created_at',
        [prompt.id, contentToRestore]
      );
      const version = inserted.rows[0];

      return makeToolSuccess({
        status: 'restored',
        prompt_id: version.prompt_id,
        version_id: version.id,
        restored_from_version_id: version_id,
        created_at: version.created_at,
        character_count: contentToRestore.length,
      });
    }

    case 'get_agent_status': {
      const state = await getAgentControlState(pool);
      return makeToolSuccess({
        active: !state.triggerPresent,
        restricted_to_specific_contacts: state.otherContactsCount > 0,
        allowed_contacts_count: state.otherContactsCount,
      });
    }

    case 'set_agent_active': {
      const { active } = args;
      if (typeof active !== 'boolean') {
        return makeToolError('Invalid argument: "active" must be a boolean (true or false).');
      }

      const state = await setAgentActive(pool, active);
      return makeToolSuccess({
        active: !state.triggerPresent,
        restricted_to_specific_contacts: state.otherContactsCount > 0,
        allowed_contacts_count: state.otherContactsCount,
      });
    }

    case 'list_allowed_contacts': {
      const result = await pool.query(
        `SELECT id, name, phone, phone_digits, work_experience, created_at, updated_at
         FROM editor_contacts
         WHERE phone_digits <> $1
           AND regexp_replace(phone, '\\D', '', 'g') NOT IN ($1, $2)
         ORDER BY updated_at DESC, created_at DESC`,
        [AGENT_TRIGGER_PHONE_DIGITS, AGENT_TRIGGER_LOCAL_DIGITS]
      );

      return makeToolSuccess({
        restricted_to_specific_contacts: result.rows.length > 0,
        count: result.rows.length,
        contacts: result.rows,
      });
    }

    case 'lock_agent_to_contact': {
      const { phone, name, work_experience } = args;
      if (typeof phone !== 'string' || phone.trim().length === 0) {
        return makeToolError('Invalid argument: "phone" must be a non-empty string.');
      }
      if (name !== undefined && typeof name !== 'string') {
        return makeToolError('Invalid argument: "name" must be a string.');
      }
      if (work_experience !== undefined && typeof work_experience !== 'string') {
        return makeToolError('Invalid argument: "work_experience" must be a string.');
      }

      const rawPhone = phone.trim();
      const rawDigits = rawPhone.replace(/\D/g, '');
      const phoneDigits = normalizePhoneDigits(rawPhone);

      if (rawDigits.length < 10 || phoneDigits.length < 10 || phoneDigits.length > 15) {
        return makeToolError('Invalid argument: provide a valid phone number with area code (DDD).');
      }

      const trimmedName = typeof name === 'string' ? name.trim() : '';
      const trimmedExperience = typeof work_experience === 'string' ? work_experience.trim() : '';
      if (trimmedName.length > 200) {
        return makeToolError('Invalid argument: "name" exceeds 200 characters.');
      }
      if (trimmedExperience.length > 3000) {
        return makeToolError('Invalid argument: "work_experience" exceeds 3000 characters.');
      }

      const displayPhone = formatPhoneDisplayFromDigits(phoneDigits);
      const { contact, alreadyExisted, pandape } = await upsertContactWithSync(pool, {
        name: trimmedName,
        phone: displayPhone,
        phoneDigits,
        workExperience: trimmedExperience,
      });

      return makeToolSuccess({
        status: alreadyExisted ? 'updated' : 'added',
        contact,
        pandape_synced: pandape.synced,
      });
    }

    case 'unlock_agent_contact': {
      const { phone, contact_id } = args;
      if (phone === undefined && contact_id === undefined) {
        return makeToolError('Provide either "phone" or "contact_id" to remove a contact.');
      }

      let removedCount = 0;

      if (contact_id !== undefined) {
        if (typeof contact_id !== 'string' || !UUID_REGEX.test(contact_id)) {
          return makeToolError('Invalid argument: "contact_id" must be a valid UUID.');
        }
        const deleted = await pool.query(
          `DELETE FROM editor_contacts
           WHERE id = $1
             AND phone_digits <> $2
             AND regexp_replace(phone, '\\D', '', 'g') NOT IN ($2, $3)
           RETURNING id`,
          [contact_id, AGENT_TRIGGER_PHONE_DIGITS, AGENT_TRIGGER_LOCAL_DIGITS]
        );
        removedCount = deleted.rows.length;
      } else if (phone !== undefined) {
        if (typeof phone !== 'string' || phone.trim().length === 0) {
          return makeToolError('Invalid argument: "phone" must be a non-empty string.');
        }
        const phoneDigits = normalizePhoneDigits(phone.trim());
        const localDigits = phoneDigits.startsWith('55') ? phoneDigits.slice(2) : phoneDigits;
        if (phoneDigits.length < 10 || phoneDigits.length > 15) {
          return makeToolError('Invalid argument: provide a valid phone number.');
        }
        if (phoneDigits === AGENT_TRIGGER_PHONE_DIGITS) {
          return makeToolError(
            'Use set_agent_active(active: true/false) to activate or deactivate the agent.'
          );
        }
        const deleted = await pool.query(
          `DELETE FROM editor_contacts
           WHERE (phone_digits = $1 OR regexp_replace(phone, '\\D', '', 'g') IN ($1, $2))
             AND phone_digits <> $3
             AND regexp_replace(phone, '\\D', '', 'g') NOT IN ($3, $4)
           RETURNING id`,
          [phoneDigits, localDigits, AGENT_TRIGGER_PHONE_DIGITS, AGENT_TRIGGER_LOCAL_DIGITS]
        );
        removedCount = deleted.rows.length;
      }

      const state = await getAgentControlState(pool);
      return makeToolSuccess({
        removed: removedCount > 0,
        removed_count: removedCount,
        restricted_to_specific_contacts: state.otherContactsCount > 0,
        remaining_allowed_contacts: state.otherContactsCount,
      });
    }

    default:
      return makeToolError(`Unknown tool: "${name}".`);
  }
}

async function handleJsonRpcMessage(
  pool: Pool,
  message: unknown
): Promise<{ response: JsonRpcResponse | null; isInitialize?: boolean }> {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return {
      response: {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      },
    };
  }

  const req = message as Partial<JsonRpcRequest>;
  const hasId = req.id !== undefined;
  const id = req.id ?? null;

  if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return {
      response: {
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Invalid Request' },
      },
    };
  }

  // Notifications have no id and expect no JSON-RPC response
  if (!hasId) {
    return { response: null };
  }

  const params =
    req.params && typeof req.params === 'object' && !Array.isArray(req.params)
      ? req.params
      : {};

  try {
    switch (req.method) {
      case 'initialize': {
        const requestedVersion =
          typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const negotiatedVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
          ? requestedVersion
          : DEFAULT_PROTOCOL_VERSION;

        return {
          isInitialize: true,
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: negotiatedVersion,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
              },
              serverInfo: {
                name: 'prompt-editor-mcp',
                version: '1.0.0',
              },
              instructions:
                'Use get_prompt, update_prompt, patch_prompt, list_prompt_versions, and restore_prompt_version to manage the prompt. Use get_agent_status and set_agent_active (active: true/false) to check, activate, or deactivate the AI agent. Use lock_agent_to_contact to create, save, or update a contact (and lock the agent to specific contacts), list_allowed_contacts to list saved contacts, and unlock_agent_contact to delete/remove a contact.',
            },
          },
        };
      }

      case 'ping':
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {},
          },
        };

      case 'tools/list':
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              tools: MCP_TOOLS,
            },
          },
        };

      case 'tools/call': {
        const toolName = params.name;
        const toolArgs =
          params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};

        if (typeof toolName !== 'string' || toolName.length === 0) {
          return {
            response: {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Invalid params: "name" is required.' },
            },
          };
        }

        const result = await executeTool(pool, toolName, toolArgs);
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result,
          },
        };
      }

      case 'resources/list':
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              resources: [
                {
                  uri: 'prompt://main',
                  name: 'Main Prompt',
                  description: 'Conteúdo atual do prompt principal',
                  mimeType: 'text/plain',
                },
              ],
            },
          },
        };

      case 'resources/read': {
        const uri = params.uri;
        if (uri !== 'prompt://main') {
          return {
            response: {
              jsonrpc: '2.0',
              id,
              error: { code: -32002, message: 'Resource not found.' },
            },
          };
        }
        if (!process.env.DATABASE_URL) {
          return {
            response: {
              jsonrpc: '2.0',
              id,
              error: { code: -32000, message: 'DATABASE_URL is not configured.' },
            },
          };
        }
        const prompt = await getOrCreateMainPrompt(pool);
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [
                {
                  uri: 'prompt://main',
                  mimeType: 'text/plain',
                  text: prompt.latest_content || '',
                },
              ],
            },
          },
        };
      }

      case 'prompts/list':
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: { prompts: [] },
          },
        };

      default:
        return {
          response: {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          },
        };
    }
  } catch (error) {
    console.error('MCP execution error:', error);
    return {
      response: {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: 'Internal error' },
      },
    };
  }
}

function mcpAuthMiddleware(req: Request, res: Response, next: NextFunction) {
  const configuredKey = process.env.MCP_API_KEY?.trim();
  if (!configuredKey) {
    res.status(503).json({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32000,
        message: 'MCP endpoint disabled: set MCP_API_KEY in server environment variables.',
      },
    });
    return;
  }

  const providedKey = extractApiKey(req);
  if (!providedKey || !timingSafeCompare(providedKey, configuredKey)) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="prompt-editor-mcp"');
    res.status(401).json({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32001,
        message: 'Unauthorized: provide a valid Authorization: Bearer <MCP_API_KEY> or X-API-Key header.',
      },
    });
    return;
  }

  next();
}

export function registerMcpRoutes(app: Express, pool: Pool) {
  const sseSessions = new Map<string, SseSession>();

  // Streamable HTTP MCP endpoint (Spec 2025-03-26 / 2025-06-18)
  app.post('/mcp', mcpAuthMiddleware, async (req: Request, res: Response) => {
    const body = req.body;

    if (Array.isArray(body)) {
      if (body.length === 0 || body.length > 20) {
        res.status(400).json({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid batch request.' },
        });
        return;
      }

      const responses: JsonRpcResponse[] = [];
      let initialized = false;

      for (const item of body) {
        const outcome = await handleJsonRpcMessage(pool, item);
        if (outcome.isInitialize) initialized = true;
        if (outcome.response) responses.push(outcome.response);
      }

      if (initialized) {
        res.setHeader('Mcp-Session-Id', crypto.randomUUID());
      }

      if (responses.length === 0) {
        res.status(202).end();
        return;
      }

      res.json(responses);
      return;
    }

    const outcome = await handleJsonRpcMessage(pool, body);
    if (outcome.isInitialize) {
      res.setHeader('Mcp-Session-Id', crypto.randomUUID());
    }

    if (!outcome.response) {
      res.status(202).end();
      return;
    }

    res.json(outcome.response);
  });

  app.get('/mcp', mcpAuthMiddleware, (_req: Request, res: Response) => {
    res.setHeader('Allow', 'POST, DELETE');
    res.status(405).json({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32000,
        message: 'Use POST /mcp for Streamable HTTP or GET /mcp/sse for legacy SSE transport.',
      },
    });
  });

  app.delete('/mcp', mcpAuthMiddleware, (_req: Request, res: Response) => {
    res.status(204).end();
  });

  // Legacy SSE MCP transport (Spec 2024-11-05) for clients like n8n / older MCP clients
  app.get('/mcp/sse', mcpAuthMiddleware, (req: Request, res: Response) => {
    if (sseSessions.size >= MAX_SSE_SESSIONS) {
      res.status(503).json({ error: 'Too many active SSE sessions.' });
      return;
    }

    const sessionId = crypto.randomUUID();
    req.socket.setTimeout(0);
    req.socket.setNoDelay(true);
    req.socket.setKeepAlive(true);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Content-Encoding', 'identity');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    res.write(`event: endpoint\ndata: /mcp/messages?sessionId=${sessionId}\n\n`);

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 20_000);

    sseSessions.set(sessionId, { res, heartbeat });

    req.on('close', () => {
      const session = sseSessions.get(sessionId);
      if (session) {
        clearInterval(session.heartbeat);
        sseSessions.delete(sessionId);
      }
    });
  });

  app.post('/mcp/messages', mcpAuthMiddleware, async (req: Request, res: Response) => {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : '';
    if (!UUID_REGEX.test(sessionId)) {
      res.status(400).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid or missing sessionId.' },
      });
      return;
    }

    const session = sseSessions.get(sessionId);
    if (!session || session.res.writableEnded) {
      res.status(404).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'SSE session not found or closed.' },
      });
      return;
    }

    const outcome = await handleJsonRpcMessage(pool, req.body);
    if (outcome.response) {
      session.res.write(`event: message\ndata: ${JSON.stringify(outcome.response)}\n\n`);
    }

    res.status(202).end();
  });
}
