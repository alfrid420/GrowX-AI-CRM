/**
 * Groq LLM Intent & Entity Extractor (zero-dependency, uses Node 18+ built-in fetch).
 *
 * SECURITY DESIGN:
 * - Groq ONLY parses the user's raw message into a strict JSON intent object.
 * - Groq NEVER receives database records from other users (zero cross-layer leakage).
 * - Groq NEVER executes SQL, deletes, or writes directly. Every action is validated
 *   and executed by deterministic code in src/agent.js with RBAC + 2-step delete + audit log.
 */

// Groq API endpoint and default open-source model (openai/gpt-oss-20b)
const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_MODEL = 'openai/gpt-oss-20b';

// Reads GROQ_API_KEY and GROQ_MODEL from environment variables and checks if a real key is set
function getGroqConfig() {
  const apiKey = (process.env.GROQ_API_KEY || '').trim();
  const model = (process.env.GROQ_MODEL || DEFAULT_MODEL).trim();
  const configured = Boolean(apiKey && !apiKey.includes('your_groq_api_key'));
  return { apiKey, model, configured };
}

// Instructions telling Groq to act ONLY as a JSON intent parser (never executes actions or sees DB data)
const SYSTEM_PROMPT = `You are an intent parser for a strict 2-table CRM (tables: "leads" and "deals").
You NEVER execute actions directly and NEVER guess missing required fields.
Convert the user's message into a single JSON object matching this schema:

{
  "intent": one of [
    "READ_STUCK_DEALS",
    "READ_DUPLICATES",
    "READ_SUMMARY",
    "READ_LEADS",
    "READ_DEALS",
    "READ_BIN",
    "CREATE_LEAD",
    "CREATE_DEAL",
    "UPDATE_DEAL",
    "UPDATE_LEAD",
    "DELETE_REQUEST",
    "RESTORE",
    "CLARIFY"
  ],
  "target_table": "leads" | "deals" | null,
  "record_id": string like "L-102" or "D-201" or null,
  "name": person name for lead creation or lookup, or null,
  "company": company name or null,
  "stage": one of ["discovery", "proposal", "negotiation", "won", "lost"] or null,
  "status": one of ["new", "contacted", "qualified", "disqualified"] or null,
  "value_inr": integer INR amount or null,
  "wants_duplicate": boolean,
  "mentioned_other_owner": first name like "priya", "arjun", "ananya" if user explicitly asks for someone else's records, or null,
  "clarify_question": exactly ONE short question if intent is "CLARIFY", else null
}

Rules:
- If the user wants to remove/delete anything, return "DELETE_REQUEST" (never say deleted).
- If the user says "restore" or "undelete" or "bring back", return "RESTORE".
- If the user asks to add a lead WITHOUT a company, return "CREATE_LEAD" with company: null.
- If the user asks to move/update a deal WITHOUT a stage or value, return "UPDATE_DEAL" with stage: null.
- If the user asks something completely unclear/unrelated, return "CLARIFY" with one crisp question.
- Convert Indian units: "5 lakh" -> 500000, "1.2 cr" -> 12000000, "80k" -> 80000.
- Output ONLY valid JSON.`;

// Calls Groq API with only the user's message (8s timeout, temperature 0) and returns structured JSON intent
async function parseIntentWithGroq(userMessage, { timeoutMs = 8000 } = {}) {
  const { apiKey, model, configured } = getGroqConfig();
  if (!configured) {
    return { ok: false, reason: 'not_configured', model };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(GROQ_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        // gpt-oss models reason by default; low effort keeps intent parsing fast.
        ...(model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}),
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: String(userMessage || '') }
        ]
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, reason: `http_${res.status}`, error: errText.slice(0, 200), model };
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) {
      return { ok: false, reason: 'empty_response', model };
    }

    const parsed = JSON.parse(content);
    return { ok: true, model, parsed };
  } catch (err) {
    return { ok: false, reason: err.name === 'AbortError' ? 'timeout' : 'network_or_parse_error', error: err.message, model };
  } finally {
    clearTimeout(timer);
  }
}

// Exports Groq config and intent parser for agent.js and server.js
module.exports = {
  getGroqConfig,
  parseIntentWithGroq,
  DEFAULT_MODEL
};
