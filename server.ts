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
        name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        company TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);
  } finally {
    client.release();
  }
}

function parseContactPayload(body: unknown): {
  data?: { name: string; phone: string; email: string; company: string; notes: string };
  error?: string;
} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Invalid contact payload' };
  }
  const raw = body as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const phone = typeof raw.phone === 'string' ? raw.phone.trim() : '';
  const email = typeof raw.email === 'string' ? raw.email.trim() : '';
  const company = typeof raw.company === 'string' ? raw.company.trim() : '';
  const notes = typeof raw.notes === 'string' ? raw.notes.trim() : '';

  if (!name) {
    return { error: 'Nome é obrigatório' };
  }
  if (name.length > 200) {
    return { error: 'Nome excede o limite de 200 caracteres' };
  }
  if (phone.length > 50) {
    return { error: 'Telefone excede o limite de 50 caracteres' };
  }
  if (email.length > 200) {
    return { error: 'E-mail excede o limite de 200 caracteres' };
  }
  if (company.length > 200) {
    return { error: 'Empresa excede o limite de 200 caracteres' };
  }
  if (notes.length > 2000) {
    return { error: 'Observações excedem o limite de 2000 caracteres' };
  }

  return { data: { name, phone, email, company, notes } };
}

// Routes
app.get('/api/health', (req, res) => {
  res.json({
    hasDatabase: !!process.env.DATABASE_URL,
    hasMcpApiKey: isMcpConfigured(),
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
    const result = await pool.query(
      'SELECT id, name, phone, email, company, notes, created_at, updated_at FROM editor_contacts ORDER BY created_at DESC'
    );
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
  const { name, phone, email, company, notes } = parsed.data;
  try {
    const result = await pool.query(
      `INSERT INTO editor_contacts (name, phone, email, company, notes)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, phone, email, company, notes, created_at, updated_at`,
      [name, phone, email, company, notes]
    );
    res.status(201).json(result.rows[0]);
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
  const { name, phone, email, company, notes } = parsed.data;
  try {
    const result = await pool.query(
      `UPDATE editor_contacts
       SET name = $1, phone = $2, email = $3, company = $4, notes = $5, updated_at = CURRENT_TIMESTAMP
       WHERE id = $6
       RETURNING id, name, phone, email, company, notes, created_at, updated_at`,
      [name, phone, email, company, notes, req.params.id]
    );
    if (result.rows.length === 0) {
      res.status(404).json({ error: 'Contact not found' });
      return;
    }
    res.json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.delete('/api/contacts/:id', async (req, res) => {
  if (!UUID_REGEX.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid contact ID' });
    return;
  }
  try {
    const result = await pool.query('DELETE FROM editor_contacts WHERE id = $1 RETURNING id', [
      req.params.id,
    ]);
    if (result.rows.length === 0) {
      res.status(404).json({ error: 'Contact not found' });
      return;
    }
    res.json({ success: true });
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
