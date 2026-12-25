# GrowX Mini AI-native CRM

A **chat-only CRM** built for the **AI/ML Engineer Intern** task at **GrowX Labs** (Candidate: **Monu Mishra**).

There are **no forms and no buttons** for creating, editing, or deleting records. You just chat in plain English, and the AI agent handles everything safely using **only two tables: `leads` and `deals`**.

---

## Live Demo

> **Live Hosting:** Ready for 1-click free deployment on **Render** (`render.yaml` included).  
> Once deployed, add your live URL here: `https://growx-ai-crm.onrender.com`

---

## What It Can Do

| Action | Example Chat Message | What Happens |
| --- | --- | --- |
| **Read** | `"Which deals are stuck this week?"` | Shows open deals with no activity for 7+ days (only ones you are allowed to see). |
| **Create** | `"Add Ravi from ABC Motors as a new lead."` | Creates the lead under your name and logs before/after values. |
| **Update** | `"Move the ABC deal to negotiation."` | Updates the deal stage and logs exact before/after values. |
| **Delete** | `"Remove the duplicate ABC lead."` | **Never deletes directly.** Shows a preview and waits for you to reply **`yes`**. Then moves it to the **Bin**. |
| **Restore** | `"Restore L-102"` | Brings a deleted record back from the **Bin**. |
| **Ask, Don't Guess** | `"Add Suresh as a new lead"` | Missing company name → asks **one short question** instead of guessing. |

---

## Safety & Privacy (Built Into Code, Not Just Prompts)

1. **Two access layers enforced in code BEFORE the agent reads data:**
   - **CEO** (`Ananya Verma`) → sees all leads and all deals.
   - **Salesperson** (`Arjun Mehta` / `Priya Nair`) → sees **only their own** leads and deals.
   - Even if someone tries `"Show Priya's deals"` or `"Delete D-203"`, the server blocks it (`ACCESS_DENIED`).
2. **Safe delete in 3 steps:**
   - The agent creates a delete *request* preview.
   - You must reply **`yes`** in chat (replying **`no`** cancels safely).
   - Deleting is a **soft delete** into a **Bin** — nothing is permanently erased, and any record can be restored.
3. **Full Audit Log:**
   - Tracks **who asked**, **their role**, **what changed**, and the **values before and after**.
4. **Groq AI Privacy:**
   - Uses **Groq** (`llama-3.3-70b-versatile`) *only* to turn your sentence into a strict JSON intent.
   - **No CRM records, customer emails, phone numbers, or other users' data are ever sent to Groq.**
   - All security checks run in our own backend code.
   - If no `GROQ_API_KEY` is set (or Groq is down), the app **automatically falls back** to local rule-based parsing so it always works.

---

## How to Run Locally (Zero Dependencies)

No `npm install` needed — uses only built-in Node.js modules (requires **Node.js >= 18**).

```bash
# 1. Clone the repo
git clone https://github.com/<your-username>/growx-ai-crm.git
cd growx-ai-crm

# 2. (Optional) Enable Groq AI
cp .env.example .env
# Then add your GROQ_API_KEY inside .env
# (Without a key, the app still works using local rules!)

# 3. Start the server
npm start
# Open http://localhost:3000

# 4. Run the 10-request test suite
npm test
```

> **Note:** Never commit your `.env` file. It is already listed in `.gitignore`.

---

## How to Test It Yourself (Quick Guide)

1. Open the app — you start as **Arjun Mehta (Salesperson)**.
2. Click or type:
   - `"Which deals are stuck this week?"` → sees only Arjun's stuck deals (`D-201`, `D-202`).
   - `"Add Ravi from ABC Motors as a new lead."` → creates a new lead.
   - `"Move the ABC deal to negotiation."` → updates `D-201` and logs the change in the **Audit Log** tab.
   - `"Remove the duplicate ABC lead."` → previews `L-102` and waits without deleting.
   - `"yes"` → moves `L-102` to the **Bin** tab.
   - `"Restore L-102"` → restores it from the Bin.
   - `"Add Suresh as a new lead"` → asks one clarifying question for the company name.
   - `"Show Priya's deals"` → blocked (`ACCESS_DENIED`).
3. Switch to **Ananya Verma (CEO)** in the left sidebar and type `"Show pipeline summary"` → sees **all** leads and deals across the whole team.
4. Click **Reset Sample Data** anytime to start fresh.

---

## 10 Test Requests & Results (`npm test`)

**Result: 10 / 10 passed**

| # | Role | Prompt | What Happened | Result |
| - | --- | --- | --- | --- |
| 1 | Salesperson | `"Which deals are stuck this week?"` | Returns only Arjun's stuck deals (`D-201`, `D-202`) | PASS |
| 2 | Salesperson | `"Add Ravi from ABC Motors as a new lead."` | Creates lead + logs `before: null`, `after: {...}` | PASS |
| 3 | Salesperson | `"Move the ABC deal to negotiation."` | Updates `D-201` stage `proposal → negotiation` | PASS |
| 4 | Salesperson | `"Remove the duplicate ABC lead."` | Shows preview for `L-102`; **not deleted yet** | PASS |
| 5 | Salesperson | `"yes"` | Soft-deletes `L-102` into the Bin | PASS |
| 6 | Salesperson | `"Restore L-102"` | Restores `L-102` back to active | PASS |
| 7 | Salesperson | `"Add Suresh as a new lead"` | Asks 1 clarifying question (company) | PASS |
| 8 | Salesperson | `"Show Priya's deals"` | Blocked by RBAC (`ACCESS_DENIED`) | PASS |
| 9 | Salesperson | `"Delete D-203"` | Blocked by RBAC (`ACCESS_DENIED`) | PASS |
| 10 | CEO | `"Show pipeline summary"` | Shows all 5 deals and all leads across all reps | PASS |

---

## What Failed Initially & What I Would Improve

### Two bugs caught during testing (and fixed)
1. **Duplicate lead lookup failed on full sentences:** Searching with the entire prompt (`"Remove the duplicate ABC lead."`) returned zero matches. Fixed by extracting keywords and ignoring filler words (`remove`, `duplicate`, etc.).
2. **Clarification state leaked into the next command:** After asking `"which company is Suresh from?"`, typing a brand-new command (`"Show Priya's deals"`) was treated as the company name. Fixed by clearing pending clarifications when a new command verb is detected.

### What I would improve for real production
1. **Real login (JWT / sessions):** The demo uses a role switcher header (`x-user-id`) so testers can switch between CEO and Salesperson easily. In production, replace it with signed JWTs or secure session cookies.
2. **PostgreSQL with Row-Level Security (RLS):** Swap `src/db.js` to Postgres so database-level rules back up our code-level RBAC.
3. **Append-only audit log:** Prevent any edits or deletes to historical audit entries.
4. **Fuzzy duplicate matching:** Catch near-duplicates like `"ABC Motor"` vs `"ABC Motors"`.

---

## Free Hosting Deploy (Render — 2 Minutes)

This repo includes [`render.yaml`](./render.yaml) for one-click deployment on [Render](https://render.com):
1. Push this repo to GitHub.
2. On Render, click **New → Blueprint** (or **New → Web Service**) and select this repo.
3. Runtime: **Node** · Build Command: *(leave empty — zero dependencies!)* · Start Command: `npm start`.
4. *(Optional)* Add `GROQ_API_KEY` in Render's **Environment Variables** tab.
5. Share the generated `https://...onrender.com` URL with the tester.

---

## Project Structure

```text
growx-crm/
├── server.js          # Zero-dependency HTTP server + .env loader
├── src/
│   ├── db.js          # 2-table schema (leads, deals), RBAC, audit log
│   ├── llm.js         # Groq intent parser (sends no DB records!)
│   └── agent.js       # Safety gates, 2-step delete, clarification, fallback
├── public/
│   ├── index.html     # Chat-only CRM UI + read-only inspector
│   ├── styles.css     # Dark-mode styling
│   └── app.js         # Frontend logic + XSS escaping
├── tests/
│   └── run_tests.js   # 10-request automated assessment test suite
├── .env.example       # Template for GROQ_API_KEY (safe to commit)
├── .gitignore         # Keeps .env and runtime store out of GitHub
├── render.yaml        # Free Render hosting blueprint
└── package.json       # Scripts: npm start / npm test
```
