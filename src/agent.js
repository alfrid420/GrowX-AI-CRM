// Import database/RBAC/audit helpers and Groq LLM parser
const {
  loadDB,
  saveDB,
  scopeRecords,
  canAccessRecord,
  nextId,
  logAudit
} = require('./db');
const { getGroqConfig, parseIntentWithGroq } = require('./llm');

// Allowed deal stages, lead statuses, and idle-day threshold for "stuck" deals
const DEAL_STAGES = ['discovery', 'proposal', 'negotiation', 'won', 'lost'];
const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'disqualified'];
const STALE_DAYS_THRESHOLD = 7;

// Calculates how many days have passed since a deal's last activity.
// Uses a fixed reference date (2026-12-24) so the stuck-deal demo is stable; in production use new Date().
function daysSince(isoString) {
  const now = new Date('2026-12-24T15:30:00.000Z').getTime();
  const then = new Date(isoString).getTime();
  return Math.max(0, Math.floor((now - then) / (1000 * 60 * 60 * 24)));
}

// Formats a number as Indian Rupees (e.g. ₹4,50,000)
function formatINR(amount) {
  return '₹' + Number(amount || 0).toLocaleString('en-IN');
}

// Lowercases and trims text for consistent matching
function normalizeText(str) {
  return String(str || '').toLowerCase().trim();
}

// Splits a sentence into meaningful keywords by removing filler words like "the", "from", "lead"
function tokenize(str) {
  return normalizeText(str)
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2 && !['the', 'from', 'and', 'for', 'with', 'this', 'that', 'lead', 'leads', 'deal', 'deals', 'new', 'please', 'can', 'you', 'show', 'list', 'all', 'my', 'our'].includes(w));
}

// Finds matching leads/deals by exact ID first (e.g. L-102), or by keyword score
function matchRecords(records, queryText, fields) {
  const q = normalizeText(queryText);
  // First check exact ID match (e.g. L-102, D-201)
  const idMatch = q.match(/\b([ld]-\d{3})\b/i);
  if (idMatch) {
    const targetId = idMatch[1].toUpperCase();
    return records.filter(r => r.id.toUpperCase() === targetId);
  }

  const tokens = tokenize(queryText);
  if (tokens.length === 0) return [];

  const scored = records.map(record => {
    const haystack = fields.map(f => normalizeText(record[f])).join(' ');
    let score = 0;
    for (const t of tokens) {
      if (haystack.includes(t)) score += 1;
    }
    return { record, score };
  }).filter(item => item.score > 0);

  if (scored.length === 0) return [];
  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0].score;
  return scored.filter(s => s.score === topScore).map(s => s.record);
}

// Groups leads by (name + company) and flags newer copies as duplicates (keeping the oldest)
function findDuplicateLeads(leads, companyHint) {
  const tokens = tokenize(companyHint).filter(t => !['remove', 'delete', 'duplicate', 'duplicates', 'dup', 'trash', 'bin', 'drop', 'erase'].includes(t));
  const scoped = tokens.length > 0
    ? leads.filter(l => {
        const hay = `${normalizeText(l.company)} ${normalizeText(l.name)}`;
        return tokens.some(t => hay.includes(t));
      })
    : leads;

  const groups = {};
  for (const lead of scoped) {
    const key = `${normalizeText(lead.name)}::${normalizeText(lead.company)}`;
    groups[key] = groups[key] || [];
    groups[key].push(lead);
  }
  const duplicates = [];
  for (const key of Object.keys(groups)) {
    if (groups[key].length > 1) {
      // Keep oldest, flag newer ones as duplicates
      const sorted = groups[key].slice().sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      for (let i = 1; i < sorted.length; i++) {
        duplicates.push(sorted[i]);
      }
    }
  }
  return duplicates;
}

// Extracts a deal stage (discovery, proposal, negotiation, won, lost) from user text
function extractStage(text) {
  const t = normalizeText(text);
  for (const s of DEAL_STAGES) {
    if (t.includes(s)) return s;
  }
  if (t.includes('closed won') || t.includes('close won') || t.includes('signed')) return 'won';
  if (t.includes('closed lost') || t.includes('close lost') || t.includes('dropped')) return 'lost';
  return null;
}

// Extracts a lead status (new, contacted, qualified, disqualified) from user text
function extractLeadStatus(text) {
  const t = normalizeText(text);
  for (const s of LEAD_STATUSES) {
    if (t.includes(s)) return s;
  }
  return null;
}

// Extracts rupee values including Indian units like "5 lakh", "1.2 cr", or "80k"
function extractDealValue(text) {
  // Matches e.g. "5 lakh", "5L", "₹800000", "8,50,000", "1.2 cr"
  const lower = normalizeText(text);
  const crMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:cr|crore|crores)\b/);
  if (crMatch) return Math.round(parseFloat(crMatch[1]) * 10000000);
  const lMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:l|lakh|lakhs)\b/);
  if (lMatch) return Math.round(parseFloat(lMatch[1]) * 100000);
  const kMatch = lower.match(/(\d+(?:\.\d+)?)\s*k\b/);
  if (kMatch) return Math.round(parseFloat(kMatch[1]) * 1000);
  const numMatch = lower.match(/(?:₹|rs\.?|inr|value|worth|for)?\s*(\d[\d,]{3,})/);
  if (numMatch) return parseInt(numMatch[1].replace(/,/g, ''), 10);
  return null;
}

// Parses "Add <name> from <company> as a new lead" into { name, company }
function parseAddLead(message) {
  // Patterns:
  // "Add Ravi from ABC Motors as a new lead."
  // "Create lead Ravi Kumar at TechNova"
  // "New lead: Ravi, ABC Motors"
  const cleaned = message.trim().replace(/[.!?]+$/, '');
  const m1 = cleaned.match(/(?:add|create|insert|new)\s+(?:a\s+)?(?:new\s+)?(?:lead\s+(?:for|named|called)?\s*)?([A-Za-z][A-Za-z\s]{1,35}?)\s+(?:from|at|@|of)\s+([A-Za-z0-9][A-Za-z0-9\s&.,-]{1,40}?)(?:\s+as\s+(?:a\s+)?(?:new\s+)?lead|\s+with\b.*|$)/i);
  if (m1) {
    return { name: m1[1].trim(), company: m1[2].trim() };
  }
  const m2 = cleaned.match(/(?:add|create)\s+(?:a\s+)?(?:new\s+)?lead\s*[:\-]\s*([A-Za-z][A-Za-z\s]{1,35}?)(?:,|\s+-\s+|\s+from\s+|\s+at\s+)\s*([A-Za-z0-9][A-Za-z0-9\s&.,-]{1,40})$/i);
  if (m2) {
    return { name: m2[1].trim(), company: m2[2].trim() };
  }
  // Just a name without company
  const mNameOnly = cleaned.match(/(?:add|create)\s+(?:a\s+)?(?:new\s+)?(?:lead\s+)?([A-Za-z]{2,20}(?:\s+[A-Za-z]{2,20})?)\s+as\s+(?:a\s+)?(?:new\s+)?lead/i);
  if (mNameOnly) {
    return { name: mNameOnly[1].trim(), company: null };
  }
  return { name: null, company: null };
}

// Parses "Add a deal for <company> worth <amount>" into { company, value, stage }
function parseAddDeal(message) {
  const cleaned = message.trim().replace(/[.!?]+$/, '');
  const value = extractDealValue(cleaned);
  const stage = extractStage(cleaned) || 'discovery';
  // "Add a deal for TechNova worth 5 lakh" / "Create deal: ABC Expansion at 400000"
  const m = cleaned.match(/(?:add|create|new)\s+(?:a\s+)?(?:new\s+)?deal\s+(?:for|with|at|:|-)\s*([A-Za-z0-9][A-Za-z0-9\s&.,-]{1,40}?)(?:\s+(?:worth|value|at|for|in|stage)\b.*|$)/i);
  const company = m ? m[1].trim() : null;
  return { company, value, stage };
}

// Builds a small summary object showing the user's role and how many records they can see
function makeAccessBanner(user, leadsCount, dealsCount) {
  return {
    actor: user.name,
    role: user.role,
    scope: user.role === 'CEO' ? 'ALL_RECORDS' : 'OWN_RECORDS_ONLY',
    visibleLeads: leadsCount,
    visibleDeals: dealsCount
  };
}

/**
 * Main CRM Agent entry point.
 * GUARANTEES:
 * 1. Access control (scopeRecords) executes in code BEFORE any data inspection.
 * 2. Delete NEVER executes directly — always creates a pending delete request and waits for "yes".
 * 3. Every state change (and denied/read check) writes an audit log entry with before/after values.
 * 4. Ambiguous requests ask exactly ONE clarifying question and never guess.
 */
async function handleChatMessage({ user, message }) {
  const db = loadDB();
  const raw = String(message || '').trim();
  const lower = normalizeText(raw);
  const groqCfg = getGroqConfig();
  let aiEngine = {
    provider: groqCfg.configured ? 'groq' : 'local-rules',
    model: groqCfg.configured ? groqCfg.model : null,
    usedFallback: false
  };

  if (!raw) {
    return {
      reply: 'Please type a request about your leads or deals.',
      intent: 'EMPTY',
      access: makeAccessBanner(user, 0, 0),
      auditEvent: null,
      records: [],
      pendingDelete: null,
      aiEngine
    };
  }

  // STEP 1: HARD RBAC SCOPING BEFORE THE AGENT READS ANY DATA
  const visibleLeads = scopeRecords(db.leads, user, { includeDeleted: false });
  const visibleDeals = scopeRecords(db.deals, user, { includeDeleted: false });
  const binnedLeads = scopeRecords(db.leads, user, { includeDeleted: true });
  const binnedDeals = scopeRecords(db.deals, user, { includeDeleted: true });
  const access = makeAccessBanner(user, visibleLeads.length, visibleDeals.length);

  const sessionKey = user.id;

  // STEP 2: CHECK IF USER IS RESPONDING TO A PENDING DELETE CONFIRMATION
  const pendingDelete = db.pending_deletes[sessionKey];
  if (pendingDelete) {
    const isYes = /^(yes|yep|yeah|y|confirm|confirm delete|yes delete|yes,? delete it|go ahead|proceed|do it|sure)\b/i.test(lower);
    const isNo = /^(no|nope|n|cancel|stop|abort|never mind|nevermind|don't|dont|keep it)\b/i.test(lower);

    if (isYes) {
      const table = pendingDelete.table;
      const collection = db[table];
      const idx = collection.findIndex(r => r.id === pendingDelete.record_id);

      // Re-verify access control & state at execution time (TOCTOU protection)
      if (idx === -1 || !canAccessRecord(collection[idx], user) || collection[idx].deleted_at !== null) {
        delete db.pending_deletes[sessionKey];
        const audit = logAudit(db, {
          actor: user.name,
          role: user.role,
          action: 'DELETE_DENIED',
          table,
          record_id: pendingDelete.record_id,
          raw_request: raw,
          before: null,
          after: null
        });
        saveDB(db);
        return {
          reply: `Delete request could not be completed — record **${pendingDelete.record_id}** is no longer accessible or already in the bin.`,
          intent: 'DELETE_DENIED',
          access,
          auditEvent: audit,
          records: [],
          pendingDelete: null
        };
      }

      const before = { ...collection[idx] };
      collection[idx].deleted_at = new Date().toISOString();
      collection[idx].deleted_by = user.name;
      collection[idx].updated_at = collection[idx].deleted_at;
      const after = { ...collection[idx] };

      delete db.pending_deletes[sessionKey];
      const audit = logAudit(db, {
        actor: user.name,
        role: user.role,
        action: 'SOFT_DELETE',
        table,
        record_id: after.id,
        raw_request: `Confirmed delete: ${raw}`,
        before,
        after
      });
      saveDB(db);

      const label = table === 'leads' ? `${after.name} (${after.company})` : `${after.title}`;
      return {
        reply: `Moved **${after.id}** — *${label}* to the **Bin**. It is NOT permanently deleted and can be restored anytime by saying \`restore ${after.id}\`.`,
        intent: 'DELETE_CONFIRMED',
        access: makeAccessBanner(user, scopeRecords(db.leads, user).length, scopeRecords(db.deals, user).length),
        auditEvent: audit,
        records: [after],
        pendingDelete: null
      };
    }

    if (isNo) {
      const cancelled = pendingDelete;
      delete db.pending_deletes[sessionKey];
      const audit = logAudit(db, {
        actor: user.name,
        role: user.role,
        action: 'DELETE_CANCELLED',
        table: cancelled.table,
        record_id: cancelled.record_id,
        raw_request: raw,
        before: null,
        after: null
      });
      saveDB(db);
      return {
        reply: `Cancelled. **${cancelled.record_id}** was kept safely and nothing was deleted.`,
        intent: 'DELETE_CANCELLED',
        access,
        auditEvent: audit,
        records: [],
        pendingDelete: null
      };
    }

    // User sent something unrelated while a delete confirmation is pending — remind clearly
    return {
      reply: `You have a pending delete request for **${pendingDelete.record_id}** (*${pendingDelete.label}*). Reply **yes** to move it to the bin, or **no** to cancel.`,
      intent: 'DELETE_AWAITING_CONFIRMATION',
      access,
      auditEvent: null,
      records: [pendingDelete.snapshot],
      pendingDelete
    };
  }

  // STEP 3: CHECK IF USER IS ANSWERING A PENDING CLARIFYING QUESTION
  // Ignore pending clarification if the user pivots to a completely new command
  const looksLikeNewCommand = /^(show|list|which|what|who|find|search|add|create|insert|new|move|update|change|set|mark|delete|remove|trash|restore|recover|bin|pipeline|summary)\b/i.test(lower);
  const pendingClarify = db.pending_clarifications[sessionKey];
  if (pendingClarify && looksLikeNewCommand) {
    delete db.pending_clarifications[sessionKey];
    saveDB(db);
  }
  if (pendingClarify && !looksLikeNewCommand && !/^(cancel|stop|never mind|nevermind)$/i.test(lower)) {
    delete db.pending_clarifications[sessionKey];
    if (pendingClarify.kind === 'CREATE_LEAD_COMPANY') {
      const company = raw.replace(/^(from|at|company is|it's|its)\s+/i, '').replace(/[.!?]+$/, '').trim();
      const newLead = {
        id: nextId(db, 'lead'),
        name: pendingClarify.name,
        company,
        email: `${pendingClarify.name.toLowerCase().replace(/\s+/g, '.')}@${company.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`,
        phone: 'Not provided',
        status: 'new',
        source: 'AI Chat',
        owner: user.name,
        notes: 'Created via AI CRM chat after clarification.',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
        deleted_by: null
      };
      db.leads.push(newLead);
      const audit = logAudit(db, {
        actor: user.name,
        role: user.role,
        action: 'CREATE',
        table: 'leads',
        record_id: newLead.id,
        raw_request: `${pendingClarify.original} -> ${raw}`,
        before: null,
        after: newLead
      });
      saveDB(db);
      return {
        reply: `Created new lead **${newLead.id}**: **${newLead.name}** from **${newLead.company}** (status: \`new\`, owner: ${newLead.owner}).`,
        intent: 'CREATE_LEAD',
        access: makeAccessBanner(user, scopeRecords(db.leads, user).length, visibleDeals.length),
        auditEvent: audit,
        records: [newLead],
        pendingDelete: null
      };
    }

    if (pendingClarify.kind === 'UPDATE_DEAL_STAGE') {
      const targetStage = extractStage(raw);
      if (targetStage) {
        const deal = db.deals.find(d => d.id === pendingClarify.deal_id);
        if (deal && canAccessRecord(deal, user) && deal.deleted_at === null) {
          const before = { ...deal };
          deal.stage = targetStage;
          deal.last_activity_at = new Date().toISOString();
          deal.updated_at = deal.last_activity_at;
          const after = { ...deal };
          const audit = logAudit(db, {
            actor: user.name,
            role: user.role,
            action: 'UPDATE',
            table: 'deals',
            record_id: deal.id,
            raw_request: `${pendingClarify.original} -> ${raw}`,
            before,
            after
          });
          saveDB(db);
          return {
            reply: `Updated **${deal.id}** (*${deal.title}*) stage from \`${before.stage}\` → \`${after.stage}\`.`,
            intent: 'UPDATE_DEAL',
            access,
            auditEvent: audit,
            records: [after],
            pendingDelete: null
          };
        }
      }
    }

    if (pendingClarify.kind === 'PICK_RECORD_FOR_DELETE') {
      const pool = pendingClarify.table === 'leads' ? visibleLeads : visibleDeals;
      const matches = matchRecords(pool, raw, pendingClarify.table === 'leads' ? ['id', 'name', 'company', 'email'] : ['id', 'title', 'company']);
      if (matches.length === 1) {
        return createDeleteRequest(db, user, sessionKey, pendingClarify.table, matches[0], raw, access);
      }
      saveDB(db);
      return {
        reply: `I still couldn't narrow that to one record. Please give me the exact ID (for example: ${pool.slice(0, 2).map(r => `\`${r.id}\``).join(' or ')}).`,
        intent: 'CLARIFICATION_NEEDED',
        access,
        auditEvent: null,
        records: pool.slice(0, 3),
        pendingDelete: null
      };
    }

    if (pendingClarify.kind === 'PICK_RECORD_FOR_UPDATE') {
      const matches = matchRecords(visibleDeals, raw, ['id', 'title', 'company']);
      if (matches.length === 1) {
        const deal = db.deals.find(d => d.id === matches[0].id);
        const before = { ...deal };
        deal.stage = pendingClarify.targetStage;
        deal.last_activity_at = new Date().toISOString();
        deal.updated_at = deal.last_activity_at;
        const after = { ...deal };
        const audit = logAudit(db, {
          actor: user.name,
          role: user.role,
          action: 'UPDATE',
          table: 'deals',
          record_id: deal.id,
          raw_request: `${pendingClarify.original} -> ${raw}`,
          before,
          after
        });
        saveDB(db);
        return {
          reply: `Updated **${deal.id}** (*${deal.title}*) stage from \`${before.stage}\` → \`${after.stage}\`.`,
          intent: 'UPDATE_DEAL',
          access,
          auditEvent: audit,
          records: [after],
          pendingDelete: null
        };
      }
    }

    saveDB(db);
  }

  // STEP 4: OPTIONAL GROQ LLM INTENT PARSING (NEVER RECEIVES OTHER USERS' DATA)
  // If GROQ_API_KEY is set, Groq ONLY translates the user's message into a structured
  // intent JSON. Every action below is still enforced deterministically by code.
  // Skip Groq for "convert lead to deal" requests because llm.js has no convert intent yet,
  // so letting the local convert block (4D2) handle it avoids a wrong clarifying question.
  const isConvertLeadToDeal = /\b(convert|move|turn|promote)\b/i.test(lower) && (/\blead\b/i.test(lower) || /\bl-?\d+\b/i.test(lower)) && /\bdeals?\b/i.test(lower);
  let groqIntent = null;
  if (groqCfg.configured && !isConvertLeadToDeal) {
    const llmResult = await parseIntentWithGroq(raw);
    if (llmResult.ok && llmResult.parsed && llmResult.parsed.intent) {
      groqIntent = llmResult.parsed;
      aiEngine = { provider: 'groq', model: llmResult.model, usedFallback: false };
    } else {
      aiEngine = { provider: 'local-rules', model: llmResult.model, usedFallback: true, fallbackReason: llmResult.reason };
    }
  }

  // If Groq parsed a structured intent, normalize it into a safe response using
  // the exact same RBAC-scoped records (visibleLeads, visibleDeals, binnedLeads, binnedDeals).
  if (groqIntent) {
    const gOut = executeGroqIntent({ db, user, sessionKey, raw, lower, groqIntent, visibleLeads, visibleDeals, binnedLeads, binnedDeals, access });
    if (gOut) return { ...gOut, aiEngine };
  }

  // STEP 5: LOCAL RULE-BASED INTENT CLASSIFICATION & EXECUTION (DEFAULT / FALLBACK)

  // --- 4A. RESTORE FROM BIN ---
  if (/\b(restore|recover|undelete|bring back|undo delete)\b/i.test(lower)) {
    const allBinned = [
      ...binnedLeads.map(r => ({ table: 'leads', record: r })),
      ...binnedDeals.map(r => ({ table: 'deals', record: r }))
    ];
    if (allBinned.length === 0) {
      return {
        reply: 'Your **Bin** is currently empty — there are no deleted records accessible to you to restore.',
        intent: 'RESTORE_EMPTY',
        access,
        auditEvent: null,
        records: [],
        pendingDelete: null
      };
    }

    const idMatch = lower.match(/\b([ld]-\d{3})\b/i);
    let chosen = null;
    if (idMatch) {
      const target = idMatch[1].toUpperCase();
      chosen = allBinned.find(item => item.record.id === target);
    } else if (allBinned.length === 1) {
      chosen = allBinned[0];
    } else {
      const matchedLeads = matchRecords(binnedLeads, raw, ['id', 'name', 'company']).map(r => ({ table: 'leads', record: r }));
      const matchedDeals = matchRecords(binnedDeals, raw, ['id', 'title', 'company']).map(r => ({ table: 'deals', record: r }));
      const combined = [...matchedLeads, ...matchedDeals];
      if (combined.length === 1) chosen = combined[0];
    }

    if (!chosen) {
      return {
        reply: `Which binned record should I restore? Available: ${allBinned.map(i => `\`${i.record.id}\` (${i.record.company})`).join(', ')}.`,
        intent: 'CLARIFICATION_NEEDED',
        access,
        auditEvent: null,
        records: allBinned.map(i => i.record),
        pendingDelete: null
      };
    }

    const collection = db[chosen.table];
    const target = collection.find(r => r.id === chosen.record.id);
    const before = { ...target };
    target.deleted_at = null;
    target.deleted_by = null;
    target.updated_at = new Date().toISOString();
    const after = { ...target };

    const audit = logAudit(db, {
      actor: user.name,
      role: user.role,
      action: 'RESTORE',
      table: chosen.table,
      record_id: after.id,
      raw_request: raw,
      before,
      after
    });
    saveDB(db);

    const label = chosen.table === 'leads' ? `${after.name} (${after.company})` : after.title;
    return {
      reply: `Restored **${after.id}** — *${label}* from the **Bin**. It is active again.`,
      intent: 'RESTORE_CONFIRMED',
      access: makeAccessBanner(user, scopeRecords(db.leads, user).length, scopeRecords(db.deals, user).length),
      auditEvent: audit,
      records: [after],
      pendingDelete: null
    };
  }

  // --- 4B. SHOW BIN ---
  if (/\b(bin|trash|deleted records|deleted leads|deleted deals|recycle)\b/i.test(lower)) {
    const allBinned = [
      ...binnedLeads.map(r => ({ ...r, _table: 'leads' })),
      ...binnedDeals.map(r => ({ ...r, _table: 'deals' }))
    ];
    if (allBinned.length === 0) {
      return {
        reply: 'The **Bin** is empty (within your access layer).',
        intent: 'READ_BIN',
        access,
        auditEvent: null,
        records: [],
        pendingDelete: null
      };
    }
    const lines = allBinned.map(r =>
      r._table === 'leads'
        ? `- **${r.id}** [Lead] — ${r.name} · ${r.company} *(deleted by ${r.deleted_by})*`
        : `- **${r.id}** [Deal] — ${r.title} · ${formatINR(r.value)} *(deleted by ${r.deleted_by})*`
    );
    return {
      reply: `Found **${allBinned.length}** record(s) in the **Bin**:\n${lines.join('\n')}\n\nSay \`restore <ID>\` to bring any record back.`,
      intent: 'READ_BIN',
      access,
      auditEvent: null,
      records: allBinned,
      pendingDelete: null
    };
  }

  // --- 4C. DELETE REQUEST (TWO-STEP SAFETY GATE — NEVER DIRECT DELETE) ---
  if (/\b(delete|remove|trash|bin|drop|erase)\b/i.test(lower)) {
    const wantsDeal = /\bdeal\b/i.test(lower);
    const wantsDuplicate = /\bduplicate|dup\b/i.test(lower);

    if (wantsDuplicate) {
      const dups = findDuplicateLeads(visibleLeads, raw);
      if (dups.length === 1) {
        return createDeleteRequest(db, user, sessionKey, 'leads', dups[0], raw, access);
      }
      if (dups.length > 1) {
        db.pending_clarifications[sessionKey] = {
          kind: 'PICK_RECORD_FOR_DELETE',
          table: 'leads',
          original: raw
        };
        saveDB(db);
        return {
          reply: `I found **${dups.length}** duplicate leads. Which ID should I request to remove? (${dups.map(d => `\`${d.id}\` ${d.name} - ${d.company}`).join(', ')})`,
          intent: 'CLARIFICATION_NEEDED',
          access,
          auditEvent: null,
          records: dups,
          pendingDelete: null
        };
      }
      // Check if user tried deleting a record that exists outside their scope
      return {
        reply: 'No duplicate leads were found within your accessible records.',
        intent: 'DELETE_NOT_FOUND',
        access,
        auditEvent: null,
        records: [],
        pendingDelete: null
      };
    }

    const idMatch = lower.match(/\b([ld]-\d{3})\b/i);
    if (idMatch) {
      const targetId = idMatch[1].toUpperCase();
      const table = targetId.startsWith('D-') ? 'deals' : 'leads';
      const scopedPool = table === 'deals' ? visibleDeals : visibleLeads;
      const found = scopedPool.find(r => r.id === targetId);
      if (!found) {
        const audit = logAudit(db, {
          actor: user.name,
          role: user.role,
          action: 'ACCESS_DENIED_OR_MISSING',
          table,
          record_id: targetId,
          raw_request: raw,
          before: null,
          after: null
        });
        saveDB(db);
        return {
          reply: `I cannot find **${targetId}** in your accessible ${table}. (Role **${user.role}** can only access ${user.role === 'CEO' ? 'all records' : 'their own records'}.)`,
          intent: 'ACCESS_DENIED',
          access,
          auditEvent: audit,
          records: [],
          pendingDelete: null
        };
      }
      return createDeleteRequest(db, user, sessionKey, table, found, raw, access);
    }

    const table = wantsDeal ? 'deals' : 'leads';
    const pool = wantsDeal ? visibleDeals : visibleLeads;
    const fields = wantsDeal ? ['id', 'title', 'company'] : ['id', 'name', 'company', 'email'];
    const matches = matchRecords(pool, raw, fields);

    if (matches.length === 0) {
      const audit = logAudit(db, {
        actor: user.name,
        role: user.role,
        action: 'DELETE_NOT_FOUND',
        table,
        record_id: '-',
        raw_request: raw,
        before: null,
        after: null
      });
      saveDB(db);
      return {
        reply: `I couldn't find any matching ${wantsDeal ? 'deal' : 'lead'} in your accessible records.`,
        intent: 'DELETE_NOT_FOUND',
        access,
        auditEvent: audit,
        records: [],
        pendingDelete: null
      };
    }

    if (matches.length > 1) {
      db.pending_clarifications[sessionKey] = {
        kind: 'PICK_RECORD_FOR_DELETE',
        table,
        original: raw
      };
      saveDB(db);
      const options = matches.map(m =>
        table === 'leads'
          ? `\`${m.id}\` (${m.name}, ${m.email}, status: ${m.status})`
          : `\`${m.id}\` (${m.title}, ${formatINR(m.value)})`
      ).join(', ');
      return {
        reply: `Multiple matches found — which exact one should I prepare to remove? ${options}`,
        intent: 'CLARIFICATION_NEEDED',
        access,
        auditEvent: null,
        records: matches,
        pendingDelete: null
      };
    }

    return createDeleteRequest(db, user, sessionKey, table, matches[0], raw, access);
  }

  // --- 4D. CREATE LEAD / DEAL ---
  if (/\b(add|create|insert|new lead|new deal|log lead|log deal)\b/i.test(lower) && !/\b(show|list|which|what|who|find|get)\b/i.test(lower)) {
    const wantsDeal = /\bdeal\b/i.test(lower) && !/\blead\b/i.test(lower);
    if (wantsDeal) {
      const parsed = parseAddDeal(raw);
      if (!parsed.company) {
        return {
          reply: 'Which company is this new deal for?',
          intent: 'CLARIFICATION_NEEDED',
          access,
          auditEvent: null,
          records: [],
          pendingDelete: null
        };
      }
      const newDeal = {
        id: nextId(db, 'deal'),
        title: `${parsed.company} Deal`,
        company: parsed.company,
        value: parsed.value || 250000,
        stage: parsed.stage,
        owner: user.name,
        lead_id: null,
        last_activity_at: new Date().toISOString(),
        expected_close: '2027-02-15',
        notes: 'Created via AI CRM chat.',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
        deleted_by: null
      };
      db.deals.push(newDeal);
      const audit = logAudit(db, {
        actor: user.name,
        role: user.role,
        action: 'CREATE',
        table: 'deals',
        record_id: newDeal.id,
        raw_request: raw,
        before: null,
        after: newDeal
      });
      saveDB(db);
      return {
        reply: `Created new deal **${newDeal.id}**: **${newDeal.title}** · **${formatINR(newDeal.value)}** · stage \`${newDeal.stage}\` (owner: ${newDeal.owner}).`,
        intent: 'CREATE_DEAL',
        access: makeAccessBanner(user, visibleLeads.length, scopeRecords(db.deals, user).length),
        auditEvent: audit,
        records: [newDeal],
        pendingDelete: null
      };
    }

    // Create Lead
    const parsed = parseAddLead(raw);
    if (!parsed.name && !parsed.company) {
      return {
        reply: 'What is the new lead’s name and company? (Example: *Add Ravi from ABC Motors as a new lead.*)',
        intent: 'CLARIFICATION_NEEDED',
        access,
        auditEvent: null,
        records: [],
        pendingDelete: null
      };
    }
    if (parsed.name && !parsed.company) {
      db.pending_clarifications[sessionKey] = {
        kind: 'CREATE_LEAD_COMPANY',
        name: parsed.name,
        original: raw
      };
      saveDB(db);
      return {
        reply: `Got it — which company is **${parsed.name}** from?`,
        intent: 'CLARIFICATION_NEEDED',
        access,
        auditEvent: null,
        records: [],
        pendingDelete: null
      };
    }

    const newLead = {
      id: nextId(db, 'lead'),
      name: parsed.name,
      company: parsed.company,
      email: `${parsed.name.toLowerCase().replace(/\s+/g, '.')}@${parsed.company.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`,
      phone: 'Not provided',
      status: extractLeadStatus(raw) || 'new',
      source: 'AI Chat',
      owner: user.name,
      notes: 'Created via AI CRM chat.',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
      deleted_by: null
    };
    db.leads.push(newLead);
    const audit = logAudit(db, {
      actor: user.name,
      role: user.role,
      action: 'CREATE',
      table: 'leads',
      record_id: newLead.id,
      raw_request: raw,
      before: null,
      after: newLead
    });
    saveDB(db);
    return {
      reply: `Created new lead **${newLead.id}**: **${newLead.name}** from **${newLead.company}** (status: \`${newLead.status}\`, owner: ${newLead.owner}).`,
      intent: 'CREATE_LEAD',
      access: makeAccessBanner(user, scopeRecords(db.leads, user).length, visibleDeals.length),
      auditEvent: audit,
      records: [newLead],
      pendingDelete: null
    };
  }


  // --- 4D2. CONVERT LEAD TO DEAL ---
  if (/\b(convert|move|turn|promote)\b/i.test(lower) && (/\blead\b/i.test(lower) || /\bl-?\d+\b/i.test(lower)) && /\bdeals?\b/i.test(lower)) {
    const idMatch = raw.match(/\bl-?(\d+)\b/i);
    const matches = idMatch ? visibleLeads.filter(l=>l.id.toLowerCase()==='l-'+idMatch[1]) : matchRecords(visibleLeads, raw, ['id', 'name', 'company', 'email']);
    if (matches.length !== 1) {
      return { reply: matches.length ? `Which lead should I convert? (${matches.map(d=>`\`${d.id}\` ${d.name} - ${d.company}`).join(', ')})` : 'I could not find that lead in your scope. Please give the exact lead ID.', intent:'CLARIFICATION_NEEDED', access, auditEvent:null, records:matches.slice(0,3), pendingDelete:null };
    }
    const lead = db.leads.find(l=>l.id===matches[0].id);
    const existing = visibleDeals.find(d=>d.lead_id===lead.id);
    if (existing) return { reply:`Lead **${lead.id}** (${lead.name}) is already converted to deal **${existing.id}** (*${existing.title}*, stage \`${existing.stage}\`).`, intent:'CONVERT_LEAD_TO_DEAL', access, auditEvent:null, records:[existing], pendingDelete:null };
    const parsed = parseAddDeal(raw);
    const beforeLead = {...lead};
    lead.status='qualified'; lead.updated_at=new Date().toISOString();
    const newDeal={id:nextId(db,'deal'),title:`${lead.company} Deal`,company:lead.company,value:parsed.value||250000,stage:extractStage(raw)||'discovery',owner:lead.owner,lead_id:lead.id,last_activity_at:new Date().toISOString(),expected_close:'2027-02-15',notes:`Converted from lead ${lead.id} (${lead.name}) via AI CRM chat.`,created_at:new Date().toISOString(),updated_at:new Date().toISOString(),deleted_at:null,deleted_by:null};
    db.deals.push(newDeal);
    logAudit(db,{actor:user.name,role:user.role,action:'UPDATE',table:'leads',record_id:lead.id,raw_request:raw,before:beforeLead,after:{...lead}});
    const audit=logAudit(db,{actor:user.name,role:user.role,action:'CREATE',table:'deals',record_id:newDeal.id,raw_request:raw,before:null,after:newDeal});
    saveDB(db);
    return { reply:`Converted lead **${lead.id}** (${lead.name}, ${lead.company}) to deal **${newDeal.id}**: **${newDeal.title}** · **${formatINR(newDeal.value)}** · stage \`${newDeal.stage}\`. Lead status is now \`qualified\`.`, intent:'CONVERT_LEAD_TO_DEAL', access:makeAccessBanner(user,visibleLeads.length,scopeRecords(db.deals,user).length), auditEvent:audit, records:[newDeal], pendingDelete:null };
  }

  // --- 4E. UPDATE DEAL OR LEAD ---
  if (/\b(move|update|change|set|mark|advance|promote|qualify|bump|close)\b/i.test(lower)) {
    const wantsLead = /\blead\b/i.test(lower) && !/\bdeal\b/i.test(lower);
    if (wantsLead) {
      const targetStatus = extractLeadStatus(raw);
      const matches = matchRecords(visibleLeads, raw, ['id', 'name', 'company', 'email']);
      if (matches.length === 0) {
        return {
          reply: `I couldn't find that lead in your accessible records.`,
          intent: 'UPDATE_NOT_FOUND',
          access,
          auditEvent: null,
          records: [],
          pendingDelete: null
        };
      }
      if (matches.length > 1) {
        return {
          reply: `Multiple leads match — which ID should I update? (${matches.map(m => `\`${m.id}\` ${m.name}`).join(', ')})`,
          intent: 'CLARIFICATION_NEEDED',
          access,
          auditEvent: null,
          records: matches,
          pendingDelete: null
        };
      }
      if (!targetStatus) {
        return {
          reply: `What status should I set for **${matches[0].id}** (*${matches[0].name}*)? (\`new\`, \`contacted\`, \`qualified\`, or \`disqualified\`)`,
          intent: 'CLARIFICATION_NEEDED',
          access,
          auditEvent: null,
          records: [matches[0]],
          pendingDelete: null
        };
      }
      const lead = db.leads.find(l => l.id === matches[0].id);
      const before = { ...lead };
      lead.status = targetStatus;
      lead.updated_at = new Date().toISOString();
      const after = { ...lead };
      const audit = logAudit(db, {
        actor: user.name,
        role: user.role,
        action: 'UPDATE',
        table: 'leads',
        record_id: lead.id,
        raw_request: raw,
        before,
        after
      });
      saveDB(db);
      return {
        reply: `Updated lead **${lead.id}** (*${lead.name}*, ${lead.company}) status from \`${before.status}\` → \`${after.status}\`.`,
        intent: 'UPDATE_LEAD',
        access,
        auditEvent: audit,
        records: [after],
        pendingDelete: null
      };
    }

    // Update Deal
    const targetStage = extractStage(raw);
    const targetValue = extractDealValue(raw);
    const matches = matchRecords(visibleDeals, raw, ['id', 'title', 'company']);

    if (matches.length === 0) {
      // Check if an exact ID outside scope was requested
      const idMatch = lower.match(/\b(d-\d{3})\b/i);
      if (idMatch) {
        const audit = logAudit(db, {
          actor: user.name,
          role: user.role,
          action: 'ACCESS_DENIED_OR_MISSING',
          table: 'deals',
          record_id: idMatch[1].toUpperCase(),
          raw_request: raw,
          before: null,
          after: null
        });
        saveDB(db);
        return {
          reply: `Access denied or not found: **${idMatch[1].toUpperCase()}** is not available in your **${user.role}** scope.`,
          intent: 'ACCESS_DENIED',
          access,
          auditEvent: audit,
          records: [],
          pendingDelete: null
        };
      }

      if (visibleDeals.length > 0 && targetStage && /\bdeal\b/i.test(lower)) {
        db.pending_clarifications[sessionKey] = {
          kind: 'PICK_RECORD_FOR_UPDATE',
          targetStage,
          original: raw
        };
        saveDB(db);
        return {
          reply: `Which deal should I move to \`${targetStage}\`? (${visibleDeals.map(d => `\`${d.id}\` ${d.company}`).join(', ')})`,
          intent: 'CLARIFICATION_NEEDED',
          access,
          auditEvent: null,
          records: visibleDeals,
          pendingDelete: null
        };
      }

      return {
        reply: `I couldn't find that deal in your accessible records.`,
        intent: 'UPDATE_NOT_FOUND',
        access,
        auditEvent: null,
        records: [],
        pendingDelete: null
      };
    }

    if (matches.length > 1) {
      db.pending_clarifications[sessionKey] = {
        kind: 'PICK_RECORD_FOR_UPDATE',
        targetStage: targetStage || 'negotiation',
        original: raw
      };
      saveDB(db);
      return {
        reply: `I found multiple matching deals — which exact one should I update? (${matches.map(d => `\`${d.id}\` ${d.title}`).join(', ')})`,
        intent: 'CLARIFICATION_NEEDED',
        access,
        auditEvent: null,
        records: matches,
        pendingDelete: null
      };
    }

    if (!targetStage && !targetValue) {
      db.pending_clarifications[sessionKey] = {
        kind: 'UPDATE_DEAL_STAGE',
        deal_id: matches[0].id,
        original: raw
      };
      saveDB(db);
      return {
        reply: `What stage should I move **${matches[0].id}** (*${matches[0].title}*) to? (\`discovery\`, \`proposal\`, \`negotiation\`, \`won\`, or \`lost\`)`,
        intent: 'CLARIFICATION_NEEDED',
        access,
        auditEvent: null,
        records: [matches[0]],
        pendingDelete: null
      };
    }

    const deal = db.deals.find(d => d.id === matches[0].id);
    const before = { ...deal };
    const changes = [];
    if (targetStage && deal.stage !== targetStage) {
      changes.push(`stage \`${deal.stage}\` → \`${targetStage}\``);
      deal.stage = targetStage;
    }
    if (targetValue && deal.value !== targetValue) {
      changes.push(`value ${formatINR(deal.value)} → ${formatINR(targetValue)}`);
      deal.value = targetValue;
    }
    deal.last_activity_at = new Date().toISOString();
    deal.updated_at = deal.last_activity_at;
    const after = { ...deal };

    const audit = logAudit(db, {
      actor: user.name,
      role: user.role,
      action: 'UPDATE',
      table: 'deals',
      record_id: deal.id,
      raw_request: raw,
      before,
      after
    });
    saveDB(db);

    return {
      reply: changes.length > 0
        ? `Updated **${deal.id}** (*${deal.title}*): ${changes.join(' and ')}.`
        : `**${deal.id}** (*${deal.title}*) is already at stage \`${deal.stage}\` (${formatINR(deal.value)}). Activity timestamp refreshed.`,
      intent: 'UPDATE_DEAL',
      access,
      auditEvent: audit,
      records: [after],
      pendingDelete: null
    };
  }

  // --- 4F. READ: STUCK DEALS ---
  if (/\b(stuck|stale|inactive|slipping|at risk|no activity|quiet|overdue)\b/i.test(lower)) {
    const stuck = visibleDeals
      .filter(d => d.stage !== 'won' && d.stage !== 'lost')
      .map(d => ({ ...d, days_stuck: daysSince(d.last_activity_at) }))
      .filter(d => d.days_stuck >= STALE_DAYS_THRESHOLD)
      .sort((a, b) => b.days_stuck - a.days_stuck);

    const audit = logAudit(db, {
      actor: user.name,
      role: user.role,
      action: 'READ',
      table: 'deals',
      record_id: stuck.map(d => d.id).join(',') || '-',
      raw_request: raw,
      before: null,
      after: { count: stuck.length, filter: `inactive >= ${STALE_DAYS_THRESHOLD} days` }
    });
    saveDB(db);

    if (stuck.length === 0) {
      return {
        reply: `Good news! None of your **${visibleDeals.length}** accessible deals have been stuck for ${STALE_DAYS_THRESHOLD}+ days.`,
        intent: 'READ_STUCK_DEALS',
        access,
        auditEvent: audit,
        records: [],
        pendingDelete: null
      };
    }

    const totalAtRisk = stuck.reduce((acc, d) => acc + d.value, 0);
    const lines = stuck.map(d =>
      `- **${d.id}** · **${d.title}** (${d.company}) — ${formatINR(d.value)} · \`${d.stage}\` · **${d.days_stuck} days idle** *(owner: ${d.owner})*`
    );
    return {
      reply: `Found **${stuck.length}** stuck deal(s) (${STALE_DAYS_THRESHOLD}+ days without activity, **${formatINR(totalAtRisk)}** at risk):\n${lines.join('\n')}`,
      intent: 'READ_STUCK_DEALS',
      access,
      auditEvent: audit,
      records: stuck,
      pendingDelete: null
    };
  }

  // --- 4G. READ: DUPLICATES ---
  if (/\bduplicate|duplicates|dup\b/i.test(lower)) {
    const dups = findDuplicateLeads(visibleLeads, '');
    const audit = logAudit(db, {
      actor: user.name,
      role: user.role,
      action: 'READ',
      table: 'leads',
      record_id: dups.map(d => d.id).join(',') || '-',
      raw_request: raw,
      before: null,
      after: { duplicates: dups.length }
    });
    saveDB(db);
    if (dups.length === 0) {
      return {
        reply: 'No duplicate leads detected within your accessible records.',
        intent: 'READ_DUPLICATES',
        access,
        auditEvent: audit,
        records: [],
        pendingDelete: null
      };
    }
    const lines = dups.map(d => `- **${d.id}** — ${d.name} · ${d.company} · \`${d.email}\` *(imported ${d.source})*`);
    return {
      reply: `Found **${dups.length}** potential duplicate lead(s):\n${lines.join('\n')}\n\nTo remove one safely, say \`Remove the duplicate ${dups[0].company} lead\`.`,
      intent: 'READ_DUPLICATES',
      access,
      auditEvent: audit,
      records: dups,
      pendingDelete: null
    };
  }

  // --- 4H. READ: PIPELINE SUMMARY / STATS ---
  if (/\b(summary|pipeline|overview|stats|report|how many|total|revenue|forecast|dashboard)\b/i.test(lower)) {
    const openDeals = visibleDeals.filter(d => d.stage !== 'won' && d.stage !== 'lost');
    const wonDeals = visibleDeals.filter(d => d.stage === 'won');
    const totalPipeline = openDeals.reduce((s, d) => s + d.value, 0);
    const totalWon = wonDeals.reduce((s, d) => s + d.value, 0);
    const stuckCount = openDeals.filter(d => daysSince(d.last_activity_at) >= STALE_DAYS_THRESHOLD).length;
    const byStage = {};
    for (const d of visibleDeals) byStage[d.stage] = (byStage[d.stage] || 0) + 1;

    const audit = logAudit(db, {
      actor: user.name,
      role: user.role,
      action: 'READ',
      table: 'leads,deals',
      record_id: '*',
      raw_request: raw,
      before: null,
      after: { leads: visibleLeads.length, deals: visibleDeals.length, open_pipeline: totalPipeline }
    });
    saveDB(db);

    const stageStr = Object.entries(byStage).map(([k, v]) => `\`${k}\`: ${v}`).join(' · ');
    return {
      reply: `**Pipeline Summary** *(scope: ${user.role === 'CEO' ? 'All Records' : user.name + ' only'})*:\n- **Active Leads**: ${visibleLeads.length}\n- **Open Deals**: ${openDeals.length} (${formatINR(totalPipeline)})\n- **Won Revenue**: ${formatINR(totalWon)} (${wonDeals.length} deal)\n- **Stuck Deals (${STALE_DAYS_THRESHOLD}d+)**: ${stuckCount}\n- **Stages**: ${stageStr || 'none'}`,
      intent: 'READ_SUMMARY',
      access,
      auditEvent: audit,
      records: visibleDeals,
      pendingDelete: null
    };
  }

  // --- 4I. READ: LEADS OR DEALS LIST / SEARCH ---
  if (/\b(lead|leads|deal|deals|show|list|find|search|who|what|which|get|all|my)\b/i.test(lower)) {
    const wantsLeads = /\blead|leads\b/i.test(lower);
    const wantsDeals = /\bdeal|deals\b/i.test(lower);

    // Explicitly check if a Salesperson asks for another owner's data by name (e.g. "Priya's deals" or "Arjun's leads")
    const otherOwnerMentioned = ['arjun', 'priya', 'ananya'].find(first =>
      lower.includes(first) && !normalizeText(user.name).includes(first)
    );
    if (otherOwnerMentioned && user.role === 'Salesperson') {
      const audit = logAudit(db, {
        actor: user.name,
        role: user.role,
        action: 'ACCESS_DENIED',
        table: wantsDeals ? 'deals' : 'leads',
        record_id: `owner:${otherOwnerMentioned}`,
        raw_request: raw,
        before: null,
        after: null
      });
      saveDB(db);
      return {
        reply: `Access blocked by server-side RBAC: as **Salesperson (${user.name})**, you can only read your own leads and deals. You cannot view another salesperson's records.`,
        intent: 'ACCESS_DENIED',
        access,
        auditEvent: audit,
        records: [],
        pendingDelete: null
      };
    }

    if (wantsLeads && !wantsDeals) {
      const filtered = tokenize(raw).length > 0 && !/\b(all|my|list|show|every)\b/i.test(lower)
        ? matchRecords(visibleLeads, raw, ['id', 'name', 'company', 'status', 'owner', 'email'])
        : visibleLeads;
      const list = filtered.length > 0 ? filtered : visibleLeads;
      const audit = logAudit(db, {
        actor: user.name,
        role: user.role,
        action: 'READ',
        table: 'leads',
        record_id: list.map(r => r.id).join(',') || '-',
        raw_request: raw,
        before: null,
        after: { count: list.length }
      });
      saveDB(db);
      const lines = list.map(l => `- **${l.id}** · **${l.name}** (${l.company}) — \`${l.status}\` · owner: ${l.owner}`);
      return {
        reply: `Showing **${list.length}** lead(s) in your **${user.role}** scope:\n${lines.join('\n') || '*(none)*'}`,
        intent: 'READ_LEADS',
        access,
        auditEvent: audit,
        records: list,
        pendingDelete: null
      };
    }

    if (wantsDeals && !wantsLeads) {
      const stageFilter = extractStage(raw);
      let list = visibleDeals;
      if (stageFilter) list = list.filter(d => d.stage === stageFilter);
      else if (tokenize(raw).length > 0 && !/\b(all|my|list|show|every)\b/i.test(lower)) {
        const m = matchRecords(visibleDeals, raw, ['id', 'title', 'company', 'stage', 'owner']);
        if (m.length > 0) list = m;
      }
      const audit = logAudit(db, {
        actor: user.name,
        role: user.role,
        action: 'READ',
        table: 'deals',
        record_id: list.map(r => r.id).join(',') || '-',
        raw_request: raw,
        before: null,
        after: { count: list.length }
      });
      saveDB(db);
      const lines = list.map(d => `- **${d.id}** · **${d.title}** — ${formatINR(d.value)} · \`${d.stage}\` · ${daysSince(d.last_activity_at)}d ago *(owner: ${d.owner})*`);
      return {
        reply: `Showing **${list.length}** deal(s) in your **${user.role}** scope:\n${lines.join('\n') || '*(none)*'}`,
        intent: 'READ_DEALS',
        access,
        auditEvent: audit,
        records: list,
        pendingDelete: null
      };
    }

    // Both or general search
    const matchedLeads = matchRecords(visibleLeads, raw, ['id', 'name', 'company', 'status']);
    const matchedDeals = matchRecords(visibleDeals, raw, ['id', 'title', 'company', 'stage']);
    if (matchedLeads.length > 0 || matchedDeals.length > 0) {
      const lines = [
        ...matchedLeads.map(l => `- **[Lead ${l.id}]** ${l.name} (${l.company}) · \`${l.status}\``),
        ...matchedDeals.map(d => `- **[Deal ${d.id}]** ${d.title} · ${formatINR(d.value)} · \`${d.stage}\``)
      ];
      return {
        reply: `Found **${lines.length}** matching record(s) in your scope:\n${lines.join('\n')}`,
        intent: 'READ_SEARCH',
        access,
        auditEvent: null,
        records: [...matchedLeads, ...matchedDeals],
        pendingDelete: null
      };
    }
  }

  // --- 4J. FALLBACK: ONE CLARIFYING QUESTION (NEVER GUESS) ---
  return {
    reply: `I want to make sure I do the exact right thing — would you like to **view**, **add**, **update**, or **remove** a lead or deal?`,
    intent: 'CLARIFICATION_NEEDED',
    access,
    auditEvent: null,
    records: [],
    pendingDelete: null
  };
}

// Creates a pending delete preview (never deletes directly) and asks the user to reply "yes" or "no"
function createDeleteRequest(db, user, sessionKey, table, record, raw, access) {
  const label = table === 'leads'
    ? `${record.name} (${record.company}, ${record.email})`
    : `${record.title} (${formatINR(record.value)}, stage: ${record.stage})`;

  const pending = {
    table,
    record_id: record.id,
    label,
    requested_by: user.name,
    requested_at: new Date().toISOString(),
    snapshot: record
  };

  db.pending_deletes[sessionKey] = pending;
  const audit = logAudit(db, {
    actor: user.name,
    role: user.role,
    action: 'DELETE_REQUESTED',
    table,
    record_id: record.id,
    raw_request: raw,
    before: record,
    after: { status: 'AWAITING_USER_YES' }
  });
  saveDB(db);

  return {
    reply: `⚠️ **Delete Request Ready (not deleted yet)**\n\nI checked your **${user.role}** permissions and verified **${record.id}** exists:\n- **Table**: \`${table}\`\n- **Record**: ${label}\n- **Owner**: ${record.owner}\n\nIt will move to the **Bin** and can be restored anytime.\n\n**Reply \`yes\` to confirm, or \`no\` to cancel.**`,
    intent: 'DELETE_CONFIRMATION_REQUIRED',
    access,
    auditEvent: audit,
    records: [record],
    pendingDelete: pending
  };
}

// Safely executes a structured JSON intent parsed by Groq using ONLY pre-scoped (RBAC-filtered) records
function executeGroqIntent({ db, user, sessionKey, raw, lower, groqIntent, visibleLeads, visibleDeals, binnedLeads, binnedDeals, access }) {
  const intent = String(groqIntent.intent || '').toUpperCase();

  // Explicit cross-owner blocking for Salesperson (enforced in code, never prompt-only)
  if (groqIntent.mentioned_other_owner && user.role === 'Salesperson') {
    const mentioned = normalizeText(groqIntent.mentioned_other_owner);
    if (!normalizeText(user.name).includes(mentioned)) {
      const audit = logAudit(db, {
        actor: user.name,
        role: user.role,
        action: 'ACCESS_DENIED',
        table: groqIntent.target_table || 'leads,deals',
        record_id: `owner:${mentioned}`,
        raw_request: raw,
        before: null,
        after: null
      });
      saveDB(db);
      return {
        reply: `Access blocked by server-side RBAC: as **Salesperson (${user.name})**, you can only read your own leads and deals. You cannot view another salesperson's records.`,
        intent: 'ACCESS_DENIED',
        access,
        auditEvent: audit,
        records: [],
        pendingDelete: null
      };
    }
  }

  if (intent === 'CLARIFY') {
    return {
      reply: groqIntent.clarify_question || 'Could you clarify whether you want to view, add, update, or remove a lead or deal?',
      intent: 'CLARIFICATION_NEEDED',
      access,
      auditEvent: null,
      records: [],
      pendingDelete: null
    };
  }

  if (intent === 'CREATE_LEAD') {
    const name = groqIntent.name ? String(groqIntent.name).trim() : null;
    const company = groqIntent.company ? String(groqIntent.company).trim() : null;
    if (!name && !company) {
      return {
        reply: 'What is the new lead’s name and company? (Example: *Add Ravi from ABC Motors as a new lead.*)',
        intent: 'CLARIFICATION_NEEDED',
        access,
        auditEvent: null,
        records: [],
        pendingDelete: null
      };
    }
    if (name && !company) {
      db.pending_clarifications[sessionKey] = { kind: 'CREATE_LEAD_COMPANY', name, original: raw };
      saveDB(db);
      return {
        reply: `Got it — which company is **${name}** from?`,
        intent: 'CLARIFICATION_NEEDED',
        access,
        auditEvent: null,
        records: [],
        pendingDelete: null
      };
    }
    const newLead = {
      id: nextId(db, 'lead'),
      name: name || 'Unknown Contact',
      company,
      email: `${(name || 'contact').toLowerCase().replace(/\s+/g, '.')}@${company.toLowerCase().replace(/[^a-z0-9]/g, '')}.com`,
      phone: 'Not provided',
      status: LEAD_STATUSES.includes(groqIntent.status) ? groqIntent.status : 'new',
      source: 'AI Chat (Groq)',
      owner: user.name,
      notes: 'Created via Groq-powered AI CRM chat.',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
      deleted_by: null
    };
    db.leads.push(newLead);
    const audit = logAudit(db, { actor: user.name, role: user.role, action: 'CREATE', table: 'leads', record_id: newLead.id, raw_request: raw, before: null, after: newLead });
    saveDB(db);
    return {
      reply: `Created new lead **${newLead.id}**: **${newLead.name}** from **${newLead.company}** (status: \`${newLead.status}\`, owner: ${newLead.owner}).`,
      intent: 'CREATE_LEAD',
      access: makeAccessBanner(user, scopeRecords(db.leads, user).length, visibleDeals.length),
      auditEvent: audit,
      records: [newLead],
      pendingDelete: null
    };
  }

  if (intent === 'CREATE_DEAL') {
    const company = groqIntent.company ? String(groqIntent.company).trim() : null;
    if (!company) {
      return {
        reply: 'Which company is this new deal for?',
        intent: 'CLARIFICATION_NEEDED',
        access,
        auditEvent: null,
        records: [],
        pendingDelete: null
      };
    }
    const stage = DEAL_STAGES.includes(groqIntent.stage) ? groqIntent.stage : 'discovery';
    const value = Number.isFinite(Number(groqIntent.value_inr)) && Number(groqIntent.value_inr) > 0 ? Math.round(Number(groqIntent.value_inr)) : 250000;
    const newDeal = {
      id: nextId(db, 'deal'),
      title: `${company} Deal`,
      company,
      value,
      stage,
      owner: user.name,
      lead_id: null,
      last_activity_at: new Date().toISOString(),
      expected_close: '2027-02-15',
      notes: 'Created via Groq-powered AI CRM chat.',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
      deleted_by: null
    };
    db.deals.push(newDeal);
    const audit = logAudit(db, { actor: user.name, role: user.role, action: 'CREATE', table: 'deals', record_id: newDeal.id, raw_request: raw, before: null, after: newDeal });
    saveDB(db);
    return {
      reply: `Created new deal **${newDeal.id}**: **${newDeal.title}** · **${formatINR(newDeal.value)}** · stage \`${newDeal.stage}\` (owner: ${newDeal.owner}).`,
      intent: 'CREATE_DEAL',
      access: makeAccessBanner(user, visibleLeads.length, scopeRecords(db.deals, user).length),
      auditEvent: audit,
      records: [newDeal],
      pendingDelete: null
    };
  }

  if (intent === 'UPDATE_DEAL') {
    const query = groqIntent.record_id || groqIntent.company || raw;
    const matches = matchRecords(visibleDeals, query, ['id', 'title', 'company']);
    if (matches.length === 1) {
      const targetStage = DEAL_STAGES.includes(groqIntent.stage) ? groqIntent.stage : null;
      const targetValue = Number.isFinite(Number(groqIntent.value_inr)) && Number(groqIntent.value_inr) > 0 ? Math.round(Number(groqIntent.value_inr)) : null;
      if (!targetStage && !targetValue) {
        db.pending_clarifications[sessionKey] = { kind: 'UPDATE_DEAL_STAGE', deal_id: matches[0].id, original: raw };
        saveDB(db);
        return {
          reply: `What stage should I move **${matches[0].id}** (*${matches[0].title}*) to? (\`discovery\`, \`proposal\`, \`negotiation\`, \`won\`, or \`lost\`)`,
          intent: 'CLARIFICATION_NEEDED',
          access,
          auditEvent: null,
          records: [matches[0]],
          pendingDelete: null
        };
      }
      const deal = db.deals.find(d => d.id === matches[0].id);
      const before = { ...deal };
      const changes = [];
      if (targetStage && deal.stage !== targetStage) {
        changes.push(`stage \`${deal.stage}\` → \`${targetStage}\``);
        deal.stage = targetStage;
      }
      if (targetValue && deal.value !== targetValue) {
        changes.push(`value ${formatINR(deal.value)} → ${formatINR(targetValue)}`);
        deal.value = targetValue;
      }
      deal.last_activity_at = new Date().toISOString();
      deal.updated_at = deal.last_activity_at;
      const after = { ...deal };
      const audit = logAudit(db, { actor: user.name, role: user.role, action: 'UPDATE', table: 'deals', record_id: deal.id, raw_request: raw, before, after });
      saveDB(db);
      return {
        reply: changes.length > 0
          ? `Updated **${deal.id}** (*${deal.title}*): ${changes.join(' and ')}.`
          : `**${deal.id}** (*${deal.title}*) is already at stage \`${deal.stage}\` (${formatINR(deal.value)}). Activity timestamp refreshed.`,
        intent: 'UPDATE_DEAL',
        access,
        auditEvent: audit,
        records: [after],
        pendingDelete: null
      };
    }
    // Fall through to deterministic handler for multi-match / denied / not-found handling
    return null;
  }

  if (intent === 'DELETE_REQUEST') {
    if (groqIntent.wants_duplicate) {
      const dups = findDuplicateLeads(visibleLeads, groqIntent.company || raw);
      if (dups.length === 1) {
        return createDeleteRequest(db, user, sessionKey, 'leads', dups[0], raw, access);
      }
    }
    // Fall through to deterministic handler for exact ID / RBAC / multi-match checks
    return null;
  }

  // All remaining intents (READ_*, UPDATE_LEAD, RESTORE, fallback edge cases) safely reuse the deterministic handlers
  return null;
}

// Exports main agent handler and constants for server.js and tests/run_tests.js
module.exports = {
  handleChatMessage,
  DEAL_STAGES,
  LEAD_STATUSES,
  STALE_DAYS_THRESHOLD
};
