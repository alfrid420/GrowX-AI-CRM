// File-system helpers and paths for storing our CRM JSON database on disk
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'crm_store.json');

// Sample users for the two access layers
const USERS = [
  { id: 'u_ceo', name: 'Ananya Verma', role: 'CEO', title: 'Chief Executive Officer', avatar: 'AV' },
  { id: 'u_sp1', name: 'Arjun Mehta', role: 'Salesperson', title: 'Senior Account Executive', avatar: 'AM' },
  { id: 'u_sp2', name: 'Priya Nair', role: 'Salesperson', title: 'Account Executive', avatar: 'PN' }
];

// Initial sample CRM data: strictly 2 domain tables (leads and deals) + internal audit/pending state
const INITIAL_DATA = {
  // ONLY TWO DOMAIN TABLES: leads and deals
  leads: [
    {
      id: 'L-101',
      name: 'Rohit Sharma',
      company: 'ABC Motors',
      email: 'rohit@abcmotors.in',
      phone: '+91-98201-11223',
      status: 'qualified',
      source: 'Inbound Web',
      owner: 'Arjun Mehta',
      notes: 'Interested in fleet telemetry SaaS package.',
      created_at: '2026-12-10T09:30:00.000Z',
      updated_at: '2026-12-19T14:20:00.000Z',
      deleted_at: null,
      deleted_by: null
    },
    {
      id: 'L-102',
      name: 'Rohit Sharma',
      company: 'ABC Motors',
      email: 'r.sharma@abcmotors.in',
      phone: '+91-98201-11223',
      status: 'new',
      source: 'Cold Import',
      owner: 'Arjun Mehta',
      notes: 'Duplicate entry from trade show CSV import.',
      created_at: '2026-12-14T11:00:00.000Z',
      updated_at: '2026-12-14T11:00:00.000Z',
      deleted_at: null,
      deleted_by: null
    },
    {
      id: 'L-103',
      name: 'Sneha Kulkarni',
      company: 'Vertex FinTech',
      email: 'sneha@vertexfin.io',
      phone: '+91-98112-44556',
      status: 'contacted',
      source: 'LinkedIn',
      owner: 'Arjun Mehta',
      notes: 'Requested SOC2 documentation before next call.',
      created_at: '2026-12-12T10:15:00.000Z',
      updated_at: '2026-12-20T16:00:00.000Z',
      deleted_at: null,
      deleted_by: null
    },
    {
      id: 'L-104',
      name: 'Karan Malhotra',
      company: 'TechNova Cloud',
      email: 'karan@technova.co',
      phone: '+91-99002-77889',
      status: 'qualified',
      source: 'Referral',
      owner: 'Priya Nair',
      notes: 'Warm intro from CTO. Needs enterprise onboarding.',
      created_at: '2026-12-08T08:45:00.000Z',
      updated_at: '2026-12-21T12:10:00.000Z',
      deleted_at: null,
      deleted_by: null
    },
    {
      id: 'L-105',
      name: 'Meera Iyer',
      company: 'GreenGrid Energy',
      email: 'meera@greengrid.in',
      phone: '+91-97401-33445',
      status: 'new',
      source: 'Webinar',
      owner: 'Priya Nair',
      notes: 'Attended AI automation webinar on Dec 15.',
      created_at: '2026-12-15T15:00:00.000Z',
      updated_at: '2026-12-15T15:00:00.000Z',
      deleted_at: null,
      deleted_by: null
    },
    {
      id: 'L-106',
      name: 'Vikram Desai',
      company: 'Solstice Logistics',
      email: 'vikram@solsticelog.in',
      phone: '+91-98980-55667',
      status: 'contacted',
      source: 'Outbound Email',
      owner: 'Priya Nair',
      notes: 'Asked to reconnect after Q4 audit.',
      created_at: '2026-12-05T13:20:00.000Z',
      updated_at: '2026-12-11T09:10:00.000Z',
      deleted_at: null,
      deleted_by: null
    }
  ],
  deals: [
    {
      id: 'D-201',
      title: 'ABC Motors Fleet AI Deal',
      company: 'ABC Motors',
      value: 450000,
      stage: 'proposal',
      owner: 'Arjun Mehta',
      lead_id: 'L-101',
      last_activity_at: '2026-12-16T10:00:00.000Z', // 8 days stale -> stuck this week!
      expected_close: '2027-01-15',
      notes: 'Waiting on procurement review of annual SLA.',
      created_at: '2026-12-01T09:00:00.000Z',
      updated_at: '2026-12-16T10:00:00.000Z',
      deleted_at: null,
      deleted_by: null
    },
    {
      id: 'D-202',
      title: 'Vertex FinTech Risk Copilot',
      company: 'Vertex FinTech',
      value: 1200000,
      stage: 'negotiation',
      owner: 'Arjun Mehta',
      lead_id: 'L-103',
      last_activity_at: '2026-12-13T17:30:00.000Z', // 11 days stale -> stuck!
      expected_close: '2027-01-05',
      notes: 'Legal redlining indemnification clause.',
      created_at: '2026-11-22T11:30:00.000Z',
      updated_at: '2026-12-13T17:30:00.000Z',
      deleted_at: null,
      deleted_by: null
    },
    {
      id: 'D-203',
      title: 'TechNova Enterprise Suite',
      company: 'TechNova Cloud',
      value: 850000,
      stage: 'discovery',
      owner: 'Priya Nair',
      lead_id: 'L-104',
      last_activity_at: '2026-12-23T14:00:00.000Z', // Fresh (1 day ago)
      expected_close: '2027-01-30',
      notes: 'Technical demo scheduled for next Tuesday.',
      created_at: '2026-12-10T12:00:00.000Z',
      updated_at: '2026-12-23T14:00:00.000Z',
      deleted_at: null,
      deleted_by: null
    },
    {
      id: 'D-204',
      title: 'GreenGrid Smart Forecasting',
      company: 'GreenGrid Energy',
      value: 620000,
      stage: 'proposal',
      owner: 'Priya Nair',
      lead_id: 'L-105',
      last_activity_at: '2026-12-14T09:15:00.000Z', // 10 days stale -> stuck!
      expected_close: '2027-01-20',
      notes: 'Proposal sent; CFO has not replied yet.',
      created_at: '2026-12-03T15:00:00.000Z',
      updated_at: '2026-12-14T09:15:00.000Z',
      deleted_at: null,
      deleted_by: null
    },
    {
      id: 'D-205',
      title: 'Solstice Route Optimizer',
      company: 'Solstice Logistics',
      value: 340000,
      stage: 'won',
      owner: 'Priya Nair',
      lead_id: 'L-106',
      last_activity_at: '2026-12-22T18:00:00.000Z',
      expected_close: '2026-12-22',
      notes: 'Contract signed and kickoff complete.',
      created_at: '2026-11-15T10:00:00.000Z',
      updated_at: '2026-12-22T18:00:00.000Z',
      deleted_at: null,
      deleted_by: null
    }
  ],
  // Internal audit trail (tracks who asked, what changed, before & after values)
  audit_log: [
    {
      id: 'AUD-1000',
      timestamp: '2026-12-24T09:00:00.000Z',
      actor: 'System',
      role: 'SYSTEM',
      action: 'SEED',
      table: 'leads,deals',
      record_id: '*',
      raw_request: 'Initial sample data loaded',
      before: null,
      after: { leads_count: 6, deals_count: 5 }
    }
  ],
  // Track pending delete confirmations per user session (never auto-deletes)
  pending_deletes: {},
  // Track pending clarifications so multi-turn Q&A works seamlessly
  pending_clarifications: {},
  counters: { lead: 106, deal: 205, audit: 1000 }
};

// Makes sure the data/ folder and crm_store.json file exist before reading or writing
function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(INITIAL_DATA, null, 2), 'utf8');
  }
}

// Loads the entire CRM database from crm_store.json into memory
function loadDB() {
  ensureStore();
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

// Saves the updated CRM database safely: writes to a temp file first, then renames over crm_store.json
function saveDB(db) {
  ensureStore();
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

// Resets the CRM back to the clean initial sample data (used by tests and Reset button)
function resetDB() {
  ensureStore();
  fs.writeFileSync(DB_FILE, JSON.stringify(INITIAL_DATA, null, 2), 'utf8');
  return loadDB();
}

// Finds a user account object by ID (returns null if invalid)
function getUserById(userId) {
  return USERS.find(u => u.id === userId) || null;
}

/**
 * HARD ACCESS CONTROL LAYER (enforced in code BEFORE the agent reads any data).
 * - CEO: sees all records
 * - Salesperson: ONLY their own records (owner === user.name)
 */
function scopeRecords(records, user, { includeDeleted = false } = {}) {
  const activeFiltered = includeDeleted
    ? records.filter(r => r.deleted_at !== null)
    : records.filter(r => r.deleted_at === null);

  if (user.role === 'CEO') {
    return activeFiltered;
  }
  if (user.role === 'Salesperson') {
    return activeFiltered.filter(r => r.owner === user.name);
  }
  // Fail-closed: unknown role gets nothing
  return [];
}

// Checks if a single user is allowed to access/modify one specific record
function canAccessRecord(record, user) {
  if (!record || !user) return false;
  if (user.role === 'CEO') return true;
  if (user.role === 'Salesperson') return record.owner === user.name;
  return false;
}

// Generates the next sequential ID for leads (L-xxx), deals (D-xxx), or audit logs (AUD-xxx)
function nextId(db, kind) {
  db.counters[kind] = (db.counters[kind] || 100) + 1;
  const prefix = kind === 'lead' ? 'L' : kind === 'deal' ? 'D' : 'AUD';
  return `${prefix}-${db.counters[kind]}`;
}

// Writes an entry to audit_log with who asked, what changed, and before/after snapshots
function logAudit(db, { actor, role, action, table, record_id, raw_request, before, after }) {
  const entry = {
    id: nextId(db, 'audit'),
    timestamp: new Date().toISOString(),
    actor,
    role,
    action,
    table,
    record_id,
    raw_request,
    before: before ? JSON.parse(JSON.stringify(before)) : null,
    after: after ? JSON.parse(JSON.stringify(after)) : null
  };
  db.audit_log.unshift(entry);
  return entry;
}

// Exports all database, RBAC, and audit functions for server.js and agent.js
module.exports = {
  USERS,
  loadDB,
  saveDB,
  resetDB,
  getUserById,
  scopeRecords,
  canAccessRecord,
  nextId,
  logAudit
};
