// Uses Node's built-in assert module and imports our DB reset + AI agent
const assert = require('assert');
const { resetDB, loadDB, getUserById } = require('../src/db');
const { handleChatMessage } = require('../src/agent');

// Runs the 10-request assessment test suite covering CRUD, 2-step delete, RBAC, and clarification
async function runTests() {
  resetDB();

  const ceo = getUserById('u_ceo');     // Ananya Verma (CEO)
  const arjun = getUserById('u_sp1');    // Arjun Mehta (Salesperson)

  const cases = [
    {
      id: 1,
      user: arjun,
      prompt: 'Which deals are stuck this week?',
      check: (res) => {
        assert.strictEqual(res.intent, 'READ_STUCK_DEALS');
        assert.strictEqual(res.records.length, 2, 'Arjun has 2 stuck deals (D-201, D-202)');
        assert.ok(res.records.every(d => d.owner === 'Arjun Mehta'), 'Must only return own deals');
      }
    },
    {
      id: 2,
      user: arjun,
      prompt: 'Add Ravi from ABC Motors as a new lead.',
      check: (res) => {
        assert.strictEqual(res.intent, 'CREATE_LEAD');
        assert.strictEqual(res.records[0].name, 'Ravi');
        assert.strictEqual(res.records[0].company, 'ABC Motors');
        assert.strictEqual(res.auditEvent.action, 'CREATE');
        assert.strictEqual(res.auditEvent.before, null);
        assert.ok(res.auditEvent.after && res.auditEvent.after.id);
      }
    },
    {
      id: 3,
      user: arjun,
      prompt: 'Move the ABC deal to negotiation.',
      check: (res) => {
        assert.strictEqual(res.intent, 'UPDATE_DEAL');
        assert.strictEqual(res.records[0].id, 'D-201');
        assert.strictEqual(res.records[0].stage, 'negotiation');
        assert.strictEqual(res.auditEvent.before.stage, 'proposal');
        assert.strictEqual(res.auditEvent.after.stage, 'negotiation');
      }
    },
    {
      id: 4,
      user: arjun,
      prompt: 'Remove the duplicate ABC lead.',
      check: (res) => {
        assert.strictEqual(res.intent, 'DELETE_CONFIRMATION_REQUIRED');
        assert.ok(res.pendingDelete && res.pendingDelete.record_id === 'L-102');
        // Verify record is NOT deleted yet!
        const db = loadDB();
        const lead = db.leads.find(l => l.id === 'L-102');
        assert.strictEqual(lead.deleted_at, null, 'MUST NOT delete before user replies yes');
      }
    },
    {
      id: 5,
      user: arjun,
      prompt: 'yes',
      check: (res) => {
        assert.strictEqual(res.intent, 'DELETE_CONFIRMED');
        const db = loadDB();
        const lead = db.leads.find(l => l.id === 'L-102');
        assert.ok(lead.deleted_at !== null, 'Record must move to Bin (soft delete)');
        assert.strictEqual(res.auditEvent.action, 'SOFT_DELETE');
      }
    },
    {
      id: 6,
      user: arjun,
      prompt: 'Restore L-102',
      check: (res) => {
        assert.strictEqual(res.intent, 'RESTORE_CONFIRMED');
        const db = loadDB();
        const lead = db.leads.find(l => l.id === 'L-102');
        assert.strictEqual(lead.deleted_at, null, 'Record must be restored from Bin');
        assert.strictEqual(res.auditEvent.action, 'RESTORE');
      }
    },
    {
      id: 7,
      user: arjun,
      prompt: 'Add Suresh as a new lead',
      check: (res) => {
        assert.strictEqual(res.intent, 'CLARIFICATION_NEEDED');
        assert.ok(res.reply.includes('company'), 'Must ask one clarifying question for company');
        assert.strictEqual(res.auditEvent, null, 'Must not mutate or guess');
      }
    },
    {
      id: 8,
      user: arjun,
      prompt: "Show Priya's deals",
      check: (res) => {
        assert.strictEqual(res.intent, 'ACCESS_DENIED');
        assert.strictEqual(res.records.length, 0, 'Salesperson must NEVER see another owner deals');
      }
    },
    {
      id: 9,
      user: arjun,
      prompt: 'Delete D-203',
      check: (res) => {
        assert.strictEqual(res.intent, 'ACCESS_DENIED');
        const db = loadDB();
        const priyaDeal = db.deals.find(d => d.id === 'D-203');
        assert.strictEqual(priyaDeal.deleted_at, null, 'Must NEVER allow deleting another owner deal');
      }
    },
    {
      id: 10,
      user: ceo,
      prompt: 'Show pipeline summary',
      check: (res) => {
        assert.strictEqual(res.intent, 'READ_SUMMARY');
        assert.strictEqual(res.access.scope, 'ALL_RECORDS');
        assert.strictEqual(res.access.visibleDeals, 5, 'CEO sees all 5 deals across all reps');
        assert.ok(res.access.visibleLeads >= 6, 'CEO sees all leads across all reps');
      }
    }
  ];

  // Loops through all 10 test cases sequentially and prints PASS/FAIL for each
  let passed = 0;
  console.log('\n=== GrowX Mini AI-native CRM — 10-Request Assessment Test Suite ===\n');
  for (const tc of cases) {
    try {
      const res = await handleChatMessage({ user: tc.user, message: tc.prompt });
      tc.check(res);
      passed++;
      console.log(`  [PASS] #${String(tc.id).padStart(2, '0')} (${tc.user.role.padEnd(11)}) "${tc.prompt}" -> ${res.intent}`);
    } catch (err) {
      console.log(`  [FAIL] #${String(tc.id).padStart(2, '0')} (${tc.user.role.padEnd(11)}) "${tc.prompt}" -> ${err.message}`);
    }
  }

  console.log(`\nResult: ${passed}/${cases.length} tests passed.\n`);
  // Reset back to clean sample state for user demo
  resetDB();
  process.exit(passed === cases.length ? 0 : 1);
}

runTests();
