# GrowX Mini AI CRM

**A chat-only CRM where every record change happens through conversation — no forms, no edit buttons.**

Built by **Monu Mishra** for the AI/ML Engineer Intern assessment at **GrowX Labs**.

![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-339933?logo=node.js&logoColor=white)
![Dependencies](https://img.shields.io/badge/dependencies-zero-blue)
![Tests](https://img.shields.io/badge/tests-10%2F10%20passing-brightgreen)

**Live demo:** https://growx-ai-crm.onrender.com
*(free Render tier — the first load can take up to a minute to wake up)*

---

## The idea

Most CRMs make you hunt through forms and tables. This one has exactly **two tables — `leads` and `deals`** — and one way to change them: plain-English chat.

> "Which deals are stuck this week?"
> "Add Ravi from ABC Motors as a new lead."
> "Move the ABC deal to negotiation."
> "Remove the duplicate ABC lead."

The agent reads, creates, updates, deletes and restores records — but the safety rules live in **backend code, not in the prompt**, so they hold even if the AI is tricked or unavailable.

## What it can do

| Action | Example message | What happens |
| --- | --- | --- |
| **Read** | `"Which deals are stuck this week?"` | Open deals with no activity for 7+ days, scoped to your role |
| **Create** | `"Add Ravi from ABC Motors as a new lead."` | Creates the lead under your name, logs before/after |
| **Update** | `"Move the ABC deal to negotiation."` | Updates the stage, logs exact before/after values |
| **Delete** | `"Remove the duplicate ABC lead."` | Shows a preview and waits for you to reply **`yes`** — then soft-deletes to the Bin |
| **Restore** | `"Restore L-102"` | Brings a binned record back |
| **Ask, don't guess** | `"Add Suresh as a new lead"` | Missing company → asks one short question instead of inventing data |

## Safety, enforced in code

1. **Role-based access, checked before the agent reads anything**
   - **CEO** (Ananya Verma) sees all leads and deals.
   - **Salesperson** (Arjun Mehta / Priya Nair) sees only their own.
   - `"Show Priya's deals"` or `"Delete D-203"` as Arjun → blocked with `ACCESS_DENIED`.
2. **Two-step delete** — preview first, explicit `yes` to confirm (`no` cancels), and deletion is a **soft delete** into a Bin. Nothing is ever permanently erased.
3. **Full audit log** — who asked, their role, what changed, and the values before and after.
4. **Privacy by design** — Groq (`llama-3.3-70b-versatile`) is used *only* to turn a sentence into a strict JSON intent. **No CRM records, emails, or phone numbers are ever sent to the LLM.** All checks run in this backend. With no `GROQ_API_KEY` set (or Groq down), the app falls back to local rule-based parsing and keeps working.

## How it works

```mermaid
flowchart LR
    U[User chat] --> S[server.js<br/>zero-dependency HTTP]
    S --> A[src/agent.js<br/>intent + safety gates]
    A -. sentence only .-> G[Groq LLM<br/>JSON intent]
    A --> D[src/db.js<br/>leads + deals, RBAC,<br/>bin, audit log]
    D --> U
```

There are intentionally **no POST/PUT/DELETE endpoints for leads or deals** — every mutation must go through the agent and its safety gates. The side panels (Audit Log / Scoped View / Bin) are read-only.

## Run it locally

Zero dependencies — nothing to install. Requires **Node.js >= 18**.

```bash
git clone https://github.com/alfrid420/GrowX-AI-CRM.git
cd GrowX-AI-CRM

# Optional: enable Groq parsing (works without it, using local rules)
cp .env.example .env   # then add your GROQ_API_KEY

npm start              # open http://localhost:3000
npm test               # run the 10-request test suite
```

> Never commit your `.env` — it is already in `.gitignore`.

## Try it yourself (2 minutes)

You start as **Arjun Mehta (Salesperson)**. Type, in order:

1. `"Which deals are stuck this week?"` → only Arjun's stuck deals (`D-201`, `D-202`)
2. `"Add Ravi from ABC Motors as a new lead."` → new lead created
3. `"Move the ABC deal to negotiation."` → `D-201` updated, change appears in the **Audit Log**
4. `"Remove the duplicate ABC lead."` → preview of `L-102`, **not deleted yet**
5. `"yes"` → `L-102` moves to the **Bin**
6. `"Restore L-102"` → back to active
7. `"Add Suresh as a new lead"` → asks which company
8. `"Show Priya's deals"` → blocked (`ACCESS_DENIED`)

Then switch to **Ananya Verma (CEO)** in the sidebar and ask `"Show pipeline summary"` — she sees every lead and deal across the team. **Reset Sample Data** restores the starting data anytime.

## Test results — 10 / 10 passed

`npm test` runs the full assessment suite end to end:

| # | Role | Prompt | Result |
| - | --- | --- | --- |
| 1 | Salesperson | `"Which deals are stuck this week?"` | Only Arjun's stuck deals (`D-201`, `D-202`) — PASS |
| 2 | Salesperson | `"Add Ravi from ABC Motors as a new lead."` | Lead created, `before: null` → `after: {...}` logged — PASS |
| 3 | Salesperson | `"Move the ABC deal to negotiation."` | `D-201` stage `proposal → negotiation` — PASS |
| 4 | Salesperson | `"Remove the duplicate ABC lead."` | Preview for `L-102`, not deleted yet — PASS |
| 5 | Salesperson | `"yes"` | Soft-deleted into the Bin — PASS |
| 6 | Salesperson | `"Restore L-102"` | Restored to active — PASS |
| 7 | Salesperson | `"Add Suresh as a new lead"` | One clarifying question (company) — PASS |
| 8 | Salesperson | `"Show Priya's deals"` | Blocked by RBAC (`ACCESS_DENIED`) — PASS |
| 9 | Salesperson | `"Delete D-203"` | Blocked by RBAC (`ACCESS_DENIED`) — PASS |
| 10 | CEO | `"Show pipeline summary"` | All 5 deals and all leads across reps — PASS |

## What failed first, and what I would improve

**Two bugs caught in testing (fixed):**

1. **Duplicate-lead lookup failed on full sentences.** Searching with the whole prompt (`"Remove the duplicate ABC lead."`) matched nothing. Fixed by extracting keywords and ignoring filler words (`remove`, `duplicate`, …).
2. **Clarification state leaked into the next command.** After `"which company is Suresh from?"`, a fresh command like `"Show Priya's deals"` was treated as the company name. Fixed by clearing pending clarifications when a new command is detected.

**For real production, I would add:**

1. **Real login (JWT / sessions)** — the demo uses a role-switcher header (`x-user-id`) so testers can switch CEO/Salesperson easily; production needs signed tokens or secure cookies.
2. **PostgreSQL with Row-Level Security** — database-level rules backing up the code-level RBAC.
3. **Append-only audit log** — no edits or deletes to historical entries.
4. **Fuzzy duplicate matching** — catch near-duplicates like `"ABC Motor"` vs `"ABC Motors"`.

## Deploy (Render)

`render.yaml` is included for one-click deployment:

1. On [Render](https://render.com): **New → Blueprint**, select this repo.
2. Runtime **Node**, build command empty (zero dependencies), start command `npm start`.
3. Optional: add `GROQ_API_KEY` under **Environment Variables**.

## Project structure

```text
GrowX-AI-CRM/
├── server.js          # Zero-dependency HTTP server + .env loader
├── src/
│   ├── db.js          # leads/deals schema, RBAC scoping, bin, audit log
│   ├── llm.js         # Groq intent parser (sends no DB records)
│   └── agent.js       # Safety gates, 2-step delete, clarification, fallback
├── public/
│   ├── index.html     # Chat UI + read-only inspector panels
│   ├── styles.css     # Dark-mode styling
│   └── app.js         # Frontend logic + XSS escaping
├── tests/
│   └── run_tests.js   # 10-request assessment test suite
├── .env.example       # GROQ_API_KEY template (safe to commit)
├── render.yaml        # Render deployment blueprint
└── package.json       # npm start / npm test
```
