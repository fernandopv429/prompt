import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { Pool } from 'pg';
import {
  getOrCreateMainPrompt,
  isMcpConfigured,
  MCP_TOOLS,
  registerMcpRoutes,
} from './mcpServer';
import {
  isPandapeConfigured,
  normalizePhoneDigits,
  syncContactToPandape,
} from './pandapeSync';
import {
  getAgentControlState,
  setAgentActive,
  setContactDatabaseActive,
  upsertContactWithSync,
} from './agentControl';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PROMPT_LENGTH = 500_000;
const PORT = Number(process.env.PORT) || 3000;
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

async function initDb() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS editor_prompts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid()
      );
      ALTER TABLE editor_prompts ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;
      
      CREATE TABLE IF NOT EXISTS editor_prompt_versions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        prompt_id UUID REFERENCES editor_prompts(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS editor_contacts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        phone_digits TEXT NOT NULL DEFAULT '',
        work_experience TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        company TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE editor_contacts ALTER COLUMN name SET DEFAULT '';
      ALTER TABLE editor_contacts ADD COLUMN IF NOT EXISTS work_experience TEXT NOT NULL DEFAULT '';
      ALTER TABLE editor_contacts ADD COLUMN IF NOT EXISTS phone_digits TEXT NOT NULL DEFAULT '';

      CREATE TABLE IF NOT EXISTS editor_contacts_archive (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        phone_digits TEXT NOT NULL DEFAULT '',
        work_experience TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    const missingDigits = await client.query(
      "SELECT id, phone FROM editor_contacts WHERE phone_digits = '' AND phone <> ''"
    );
    for (const row of missingDigits.rows) {
      const normalized = normalizePhoneDigits(row.phone);
      if (normalized) {
        await client.query('UPDATE editor_contacts SET phone_digits = $1 WHERE id = $2', [
          normalized,
          row.id,
        ]);
      }
    }
  } finally {
    client.release();
  }
}

function parseContactPayload(body: unknown): {
  data?: { name: string; phone: string; phoneDigits: string; work_experience: string };
  error?: string;
} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Dados de contato inválidos' };
  }
  const raw = body as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const phone = typeof raw.phone === 'string' ? raw.phone.trim() : '';
  const work_experience =
    typeof raw.work_experience === 'string' ? raw.work_experience.trim() : '';
  const rawDigits = phone.replace(/\D/g, '');
  const phoneDigits = normalizePhoneDigits(phone);

  if (!phone || rawDigits.length < 10 || phoneDigits.length < 10 || phoneDigits.length > 15) {
    return { error: 'Informe um número de telefone válido (com DDD)' };
  }
  if (phone.length > 30) {
    return { error: 'Telefone excede o limite permitido' };
  }
  if (name.length > 200) {
    return { error: 'Nome excede o limite de 200 caracteres' };
  }
  if (work_experience.length > 3000) {
    return { error: 'Experiências de trabalho excedem o limite de 3000 caracteres' };
  }

  return { data: { name, phone, phoneDigits, work_experience } };
}

// Routes
app.get('/api/health', (req, res) => {
  res.json({
    hasDatabase: !!process.env.DATABASE_URL,
    hasMcpApiKey: isMcpConfigured(),
    hasPandapeApiKey: isPandapeConfigured(),
  });
});

app.get('/api/mcp/info', (req, res) => {
  res.json({
    configured: isMcpConfigured(),
    streamableHttpPath: '/mcp',
    ssePath: '/mcp/sse',
    tools: MCP_TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
    })),
  });
});

registerMcpRoutes(app, pool);

app.get('/api/prompt', async (req, res) => {
  try {
    const prompt = await getOrCreateMainPrompt(pool);
    res.json({
      id: prompt.id,
      title: prompt.title,
      created_at: prompt.created_at,
      latest_content: prompt.latest_content,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/api/prompts/:id/versions', async (req, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid prompt ID' });
    return;
  }
  try {
    const result = await pool.query(
      'SELECT * FROM editor_prompt_versions WHERE prompt_id = $1 ORDER BY created_at DESC',
      [req.params.id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/prompts/:id/versions', async (req, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid prompt ID' });
    return;
  }
  const { content } = req.body;
  if (typeof content !== 'string') {
    res.status(400).json({ error: 'Content must be a string' });
    return;
  }
  if (content.length > MAX_PROMPT_LENGTH) {
    res.status(413).json({ error: 'Prompt content exceeds maximum allowed length' });
    return;
  }
  try {
    const result = await pool.query(
      'INSERT INTO editor_prompt_versions (prompt_id, content) VALUES ($1, $2) RETURNING *',
      [req.params.id, content]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.delete('/api/prompt_versions/:id', async (req, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid version ID' });
    return;
  }
  try {
    await pool.query('DELETE FROM editor_prompt_versions WHERE id = $1', [req.params.id]);
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Contacts CRUD routes
app.get('/api/contacts', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT id, name, phone, phone_digits, work_experience, created_at, updated_at, true AS is_active
      FROM editor_contacts
      UNION ALL
      SELECT id, name, phone, phone_digits, work_experience, created_at, updated_at, false AS is_active
      FROM editor_contacts_archive
      ORDER BY is_active DESC, updated_at DESC, created_at DESC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/contacts', async (req, res) => {
  const parsed = parseContactPayload(req.body);
  if (parsed.error || !parsed.data) {
    res.status(400).json({ error: parsed.error || 'Invalid payload' });
    return;
  }
  const { name, phone, phoneDigits, work_experience } = parsed.data;
  try {
    const { contact, alreadyExisted, pandape } = await upsertContactWithSync(pool, {
      name,
      phone,
      phoneDigits,
      workExperience: work_experience,
    });

    res.status(alreadyExisted ? 200 : 201).json({
      ...contact,
      alreadyExisted,
      pandape,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/contacts/:id/active', async (req, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid contact ID' });
    return;
  }
  const { active } = req.body ?? {};
  if (typeof active !== 'boolean') {
    res.status(400).json({ error: 'Campo "active" deve ser booleano (true ou false).' });
    return;
  }
  try {
    const outcome = await setContactDatabaseActive(pool, req.params.id, active);
    if (!outcome) {
      res.status(404).json({ error: 'Contact not found' });
      return;
    }
    res.json({
      ...outcome.contact,
      pandape: outcome.pandape,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.put('/api/contacts/:id', async (req, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid contact ID' });
    return;
  }
  const parsed = parseContactPayload(req.body);
  if (parsed.error || !parsed.data) {
    res.status(400).json({ error: parsed.error || 'Invalid payload' });
    return;
  }
  const { name, phone, phoneDigits, work_experience } = parsed.data;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [phoneDigits]);

    const currentActive = await client.query(
      'SELECT id, phone, phone_digits FROM editor_contacts WHERE id = $1',
      [req.params.id]
    );
    const currentArchived =
      currentActive.rows.length === 0
        ? await client.query(
            'SELECT id, phone, phone_digits FROM editor_contacts_archive WHERE id = $1',
            [req.params.id]
          )
        : { rows: [] };

    const isActiveRecord = currentActive.rows.length > 0;
    const currentRow = isActiveRecord ? currentActive.rows[0] : currentArchived.rows[0];

    if (!currentRow) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Contact not found' });
      return;
    }

    const duplicate = await client.query(
      `SELECT id FROM editor_contacts WHERE phone_digits = $1 AND id <> $2
       UNION ALL
       SELECT id FROM editor_contacts_archive WHERE phone_digits = $1 AND id <> $2
       LIMIT 1`,
      [phoneDigits, req.params.id]
    );
    if (duplicate.rows.length > 0) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'Já existe outro contato salvo com este telefone.' });
      return;
    }

    const previousPhoneDigits = currentRow.phone_digits || normalizePhoneDigits(currentRow.phone);

    const updateSql = isActiveRecord
      ? `UPDATE editor_contacts
         SET name = $1, phone = $2, phone_digits = $3, work_experience = $4, updated_at = CURRENT_TIMESTAMP
         WHERE id = $5
         RETURNING id, name, phone, phone_digits, work_experience, created_at, updated_at, true AS is_active`
      : `UPDATE editor_contacts_archive
         SET name = $1, phone = $2, phone_digits = $3, work_experience = $4, updated_at = CURRENT_TIMESTAMP
         WHERE id = $5
         RETURNING id, name, phone, phone_digits, work_experience, created_at, updated_at, false AS is_active`;

    const result = await client.query(updateSql, [
      name,
      phone,
      phoneDigits,
      work_experience,
      req.params.id,
    ]);

    await client.query('COMMIT');
    const savedContact = result.rows[0];

    const pandape = await syncContactToPandape({
      name: savedContact.name,
      phone: savedContact.phone,
      phoneDigits,
      workExperience: savedContact.work_experience,
      previousPhoneDigits,
    });

    res.json({
      ...savedContact,
      pandape,
    });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    client.release();
  }
});

app.delete('/api/contacts/:id', async (req, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid contact ID' });
    return;
  }
  try {
    const [delActive, delArchived] = await Promise.all([
      pool.query('DELETE FROM editor_contacts WHERE id = $1 RETURNING id', [req.params.id]),
      pool.query('DELETE FROM editor_contacts_archive WHERE id = $1 RETURNING id', [req.params.id]),
    ]);
    if (delActive.rows.length === 0 && delArchived.rows.length === 0) {
      res.status(404).json({ error: 'Contact not found' });
      return;
    }
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/api/agent-control', async (req, res) => {
  try {
    const state = await getAgentControlState(pool);
    res.json(state);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/agent-control', async (req, res) => {
  const { active } = req.body ?? {};
  if (typeof active !== 'boolean') {
    res.status(400).json({ error: 'Campo "active" deve ser booleano (true ou false).' });
    return;
  }

  try {
    const state = await setAgentActive(pool, active);
    res.json(state);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

async function startServer() {
  if (process.env.DATABASE_URL) {
    await initDb().catch(console.error);
  } else {
    console.warn('DATABASE_URL is not set. Database features will fail.');
  }

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  // Prevent 502 Bad Gateway races behind Traefik/Caddy and keep SSE streams alive
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 0;
}

startServer();
