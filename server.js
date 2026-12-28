// Load Node.js built-in modules (zero external npm packages needed)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
// Load our database/RBAC helpers, AI CRM agent, and Groq LLM parser
const {
  USERS,
  loadDB,
  resetDB,
  getUserById,
  scopeRecords
} = require('./src/db');
const { handleChatMessage } = require('./src/agent');
const { getGroqConfig } = require('./src/llm');

// Zero-dependency .env loader (reads GROQ_API_KEY, GROQ_MODEL, PORT if present)
(function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
})();

// Server port (uses Render/cloud PORT if provided, otherwise 3000) and static frontend folder
const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

// Maps file extensions to HTTP Content-Type headers so the browser renders files properly
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

// Helper: sends a JSON response and tells browsers not to cache sensitive CRM data
function sendJSON(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

// Helper: reads incoming POST request body safely, stops collecting and rejects once if > 1 MB, and parses JSON
function readJSONBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let done = false;
    req.on('data', chunk => {
      if (done) return;
      body += chunk;
      if (body.length > 1e6) {
        done = true;
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', err => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

// Helper: identifies which user (CEO or Salesperson) is making the request
function resolveUser(req, parsedUrl, body) {
  const userId =
    req.headers['x-user-id'] ||
    (body && body.userId) ||
    parsedUrl.searchParams.get('userId') ||
    'u_sp1';
  return getUserById(String(userId));
}

// Helper: serves frontend files from public/ and blocks path traversal attacks (including sibling folders like public2/)
function serveStatic(res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const fullPath = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (fullPath !== PUBLIC_DIR && !fullPath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(fullPath, (err, content) => {
    if (err) {
      // SPA fallback to index.html
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (fallbackErr, fallbackContent) => {
        if (fallbackErr) {
          res.writeHead(404);
          return res.end('Not found');
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fallbackContent);
      });
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

// Main HTTP server: routes every incoming request to the right API or static file
const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  try {
    // List demo accounts (CEO + 2 Salespeople)
    if (req.method === 'GET' && pathname === '/api/users') {
      return sendJSON(res, 200, { users: USERS });
    }

    // Primary chat-only CRM endpoint
    if (req.method === 'POST' && pathname === '/api/chat') {
      const body = await readJSONBody(req);
      const user = resolveUser(req, parsedUrl, body);
      if (!user) return sendJSON(res, 401, { error: 'Invalid user identity' });
      const result = await handleChatMessage({ user, message: body.message });
      return sendJSON(res, 200, result);
    }

    // Read-only inspector state (RBAC-scoped in code!)
    // NOTE: There are intentionally NO POST/PUT/DELETE endpoints for leads or deals.
    // Every record mutation MUST go through the AI agent + safety gates.
    if (req.method === 'GET' && pathname === '/api/state') {
      const user = resolveUser(req, parsedUrl, null);
      if (!user) return sendJSON(res, 401, { error: 'Invalid user identity' });

      const db = loadDB();
      const leads = scopeRecords(db.leads, user, { includeDeleted: false });
      const deals = scopeRecords(db.deals, user, { includeDeleted: false });
      const binLeads = scopeRecords(db.leads, user, { includeDeleted: true });
      const binDeals = scopeRecords(db.deals, user, { includeDeleted: true });

      const auditLog = user.role === 'CEO'
        ? db.audit_log.slice(0, 60)
        : db.audit_log.filter(a => a.actor === user.name || a.role === 'SYSTEM').slice(0, 40);

      return sendJSON(res, 200, {
        user,
        schema: {
          domainTables: ['leads', 'deals'],
          rule: 'Strict 2-table schema enforced'
        },
        counts: {
          leads: leads.length,
          deals: deals.length,
          bin: binLeads.length + binDeals.length,
          audit: auditLog.length
        },
        leads,
        deals,
        bin: [
          ...binLeads.map(r => ({ ...r, _table: 'leads' })),
          ...binDeals.map(r => ({ ...r, _table: 'deals' }))
        ],
        auditLog,
        pendingDelete: db.pending_deletes[user.id] || null,
        aiEngine: (() => {
          const cfg = getGroqConfig();
          return {
            provider: cfg.configured ? 'groq' : 'local-rules',
            model: cfg.configured ? cfg.model : null,
            configured: cfg.configured
          };
        })()
      });
    }

    // Demo reset helper: CEO-only so salespeople or visitors cannot wipe demo data
    if (req.method === 'POST' && pathname === '/api/reset') {
      const user = resolveUser(req, parsedUrl, null);
      if (!user) return sendJSON(res, 401, { error: 'Invalid user identity' });
      if (user.role !== 'CEO') {
        return sendJSON(res, 403, { error: 'Only the CEO can reset demo data.' });
      }
      resetDB();
      return sendJSON(res, 200, { ok: true, message: 'Sample CRM data reset to initial state.' });
    }

    // Serve static frontend assets
    if (req.method === 'GET') {
      return serveStatic(res, pathname);
    }

    return sendJSON(res, 404, { error: 'Not found' });
  } catch (err) {
    return sendJSON(res, 400, { error: err.message || 'Bad request' });
  }
});

// Starts the HTTP server and prints active AI engine, 2-table schema, and safety summary
server.listen(PORT, () => {
  const groq = getGroqConfig();
  console.log(`\nGrowX Mini AI-native CRM running at http://localhost:${PORT}`);
  console.log(`  AI Engine: ${groq.configured ? `Groq (${groq.model})` : 'Local Rules (set GROQ_API_KEY in .env to enable Groq)'}`);
  console.log(`  Tables: leads, deals (strict 2-table schema)`);
  console.log(`  Access layers: CEO (all records) | Salesperson (own records only)`);
  console.log(`  Safety: Two-step delete confirmation -> soft-delete Bin -> restore\n`);
});
