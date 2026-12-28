// Holds UI state: demo users list, currently selected user ID, and chat history per user
const state = {
  users: [],
  activeUserId: 'u_sp1',
  messagesByUser: {}
};

// Caches references to key HTML elements on the page
const els = {
  userList: document.getElementById('userList'),
  scopeBadge: document.getElementById('scopeBadge'),
  chatTitle: document.getElementById('chatTitle'),
  chatSubtitle: document.getElementById('chatSubtitle'),
  metricLeads: document.getElementById('metricLeads'),
  metricDeals: document.getElementById('metricDeals'),
  metricBin: document.getElementById('metricBin'),
  binBadge: document.getElementById('binBadge'),
  messages: document.getElementById('messages'),
  chatForm: document.getElementById('chatForm'),
  chatInput: document.getElementById('chatInput'),
  auditList: document.getElementById('auditList'),
  scopedData: document.getElementById('scopedData'),
  binList: document.getElementById('binList'),
  resetBtn: document.getElementById('resetBtn'),
  suggestions: document.getElementById('suggestions')
};

// Security helper: escapes <, >, &, " to prevent XSS injection when rendering text in the browser
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Safely formats **bold**, *italic*, and `code` in chat bubbles after escaping HTML
function renderMarkdownLite(text) {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return html;
}

// Formats numbers in Indian Rupees (e.g. ₹4,50,000) and timestamps for the UI
function formatINR(val) {
  return '₹' + Number(val || 0).toLocaleString('en-IN');
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

// Returns the active user object and initializes their welcome chat message if empty
function activeUser() {
  return state.users.find(u => u.id === state.activeUserId);
}

function getMessages() {
  if (!state.messagesByUser[state.activeUserId]) {
    const u = activeUser();
    state.messagesByUser[state.activeUserId] = [
      {
        sender: 'assistant',
        intent: 'SYSTEM_READY',
        text: u
          ? `Signed in as **${u.name}** (\`${u.role}\`).\n\nI can **read**, **create**, **update**, and safely **request delete** on your \`leads\` and \`deals\` tables. Access is enforced in server code before I read any record.`
          : 'Welcome to GrowX Mini AI-native CRM.'
      }
    ];
  }
  return state.messagesByUser[state.activeUserId];
}

// Renders the left-sidebar role switcher buttons (CEO & Salespeople)
function renderUsers() {
  els.userList.innerHTML = '';
  for (const u of state.users) {
    const btn = document.createElement('button');
    btn.className = 'user-btn' + (u.id === state.activeUserId ? ' active' : '');
    btn.innerHTML = `
      <div class="avatar">${escapeHtml(u.avatar)}</div>
      <div class="u-meta">
        <span class="u-name">${escapeHtml(u.name)}</span>
        <span class="u-role">${escapeHtml(u.role)} · ${u.role === 'CEO' ? 'All Records' : 'Own Only'}</span>
      </div>
    `;
    btn.addEventListener('click', () => {
      state.activeUserId = u.id;
      renderUsers();
      renderMessages();
      refreshState();
    });
    els.userList.appendChild(btn);
  }
}

// Renders all chat bubbles in the center panel with color-coded intent badges
function renderMessages() {
  const list = getMessages();
  els.messages.innerHTML = '';
  for (const m of list) {
    const div = document.createElement('div');
    let extraClass = '';
    let tagClass = '';
    if (m.intent === 'DELETE_CONFIRMATION_REQUIRED' || m.intent === 'DELETE_AWAITING_CONFIRMATION') {
      extraClass = 'pending-delete';
      tagClass = 'warn';
    } else if (m.intent === 'ACCESS_DENIED' || m.intent === 'DELETE_DENIED') {
      extraClass = 'denied';
      tagClass = 'danger';
    } else if (['CREATE_LEAD', 'CREATE_DEAL', 'UPDATE_DEAL', 'UPDATE_LEAD', 'RESTORE_CONFIRMED'].includes(m.intent)) {
      tagClass = 'ok';
    }

    div.className = `msg ${m.sender} ${extraClass}`;
    const metaHtml = m.sender === 'assistant'
      ? `<div class="msg-meta"><span>GrowX Agent</span>${m.intent ? `<span class="intent-tag ${tagClass}">${escapeHtml(m.intent)}</span>` : ''}</div>`
      : `<div class="msg-meta"><span>${escapeHtml(activeUser()?.name || 'You')}</span></div>`;

    div.innerHTML = `${metaHtml}<div class="bubble">${renderMarkdownLite(m.text)}</div>`;
    els.messages.appendChild(div);
  }
  els.messages.scrollTop = els.messages.scrollHeight;
}

// Updates the scope badge, header metrics, Groq/Local pill, and read-only Audit/Data/Bin tabs
function renderInspector(data) {
  const isCeo = data.user.role === 'CEO';
  els.scopeBadge.className = 'scope-badge ' + (isCeo ? 'ceo' : 'sales');
  els.scopeBadge.textContent = isCeo
    ? `SCOPE: ALL_RECORDS (${data.counts.leads} leads, ${data.counts.deals} deals)`
    : `SCOPE: OWNER == "${data.user.name}"`;

  els.chatTitle.textContent = `AI CRM · ${data.user.name}`;
  els.chatSubtitle.textContent = isCeo
    ? 'CEO layer — full visibility across all leads and deals.'
    : 'Salesperson layer — strictly scoped to your own leads and deals.';

  els.metricLeads.textContent = data.counts.leads;
  els.metricDeals.textContent = data.counts.deals;
  els.metricBin.textContent = data.counts.bin;
  els.binBadge.textContent = data.counts.bin;

  if (data.aiEngine) {
    let pill = document.getElementById('aiEnginePill');
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'aiEnginePill';
      pill.className = 'metric-chip';
      els.metricBin.parentElement.parentElement.prepend(pill);
    }
    pill.innerHTML = data.aiEngine.provider === 'groq'
      ? `<span class="dot green"></span><span class="m-label">Groq</span><strong>${escapeHtml(data.aiEngine.model)}</strong>`
      : `<span class="dot amber"></span><span class="m-label">AI</span><strong>Local Rules</strong>`;
  }

  // Audit Log
  if (!data.auditLog.length) {
    els.auditList.innerHTML = '<div class="empty-state">No audit events yet.</div>';
  } else {
    els.auditList.innerHTML = data.auditLog.map(entry => {
      const diffParts = [];
      if (entry.before && entry.after && entry.action === 'UPDATE') {
        if (entry.before.stage !== entry.after.stage) diffParts.push(`stage: ${entry.before.stage} → ${entry.after.stage}`);
        if (entry.before.status !== entry.after.status) diffParts.push(`status: ${entry.before.status} → ${entry.after.status}`);
        if (entry.before.value !== entry.after.value) diffParts.push(`value: ${formatINR(entry.before.value)} → ${formatINR(entry.after.value)}`);
      } else if (entry.action === 'CREATE' && entry.after) {
        diffParts.push(`created: ${JSON.stringify({ id: entry.after.id, company: entry.after.company })}`);
      } else if (entry.action === 'SOFT_DELETE') {
        diffParts.push(`deleted_at: null → ${entry.after?.deleted_at}`);
      } else if (entry.action === 'RESTORE') {
        diffParts.push(`deleted_at: ${entry.before?.deleted_at} → null`);
      } else if (entry.action === 'ACCESS_DENIED' || entry.action === 'ACCESS_DENIED_OR_MISSING') {
        diffParts.push(`blocked target: ${entry.record_id}`);
      }

      return `
        <div class="audit-card">
          <div class="audit-top">
            <span class="audit-action ${escapeHtml(entry.action)}">${escapeHtml(entry.action)}</span>
            <span class="audit-time">${formatTime(entry.timestamp)}</span>
          </div>
          <div class="audit-actor"><strong>${escapeHtml(entry.actor)}</strong> (${escapeHtml(entry.role)}) · <code>${escapeHtml(entry.table)}:${escapeHtml(entry.record_id)}</code></div>
          ${diffParts.length ? `<div class="audit-diff">${escapeHtml(diffParts.join('\n'))}</div>` : ''}
        </div>
      `;
    }).join('');
  }

  // Scoped Data (strictly read-only — NO buttons, NO forms!)
  const leadsHtml = data.leads.length
    ? data.leads.map(l => `
        <div class="ro-card">
          <div class="ro-card-top"><span>${escapeHtml(l.name)}</span><span class="ro-id">${escapeHtml(l.id)}</span></div>
          <div class="ro-sub">${escapeHtml(l.company)} · <code>${escapeHtml(l.status)}</code> · ${escapeHtml(l.owner)}</div>
        </div>
      `).join('')
    : '<div class="empty-state">No leads in scope.</div>';

  const dealsHtml = data.deals.length
    ? data.deals.map(d => `
        <div class="ro-card">
          <div class="ro-card-top"><span>${escapeHtml(d.company)}</span><span class="ro-id">${escapeHtml(d.id)}</span></div>
          <div class="ro-sub">${formatINR(d.value)} · <code>${escapeHtml(d.stage)}</code> · ${escapeHtml(d.owner)}</div>
        </div>
      `).join('')
    : '<div class="empty-state">No deals in scope.</div>';

  els.scopedData.innerHTML = `
    <div class="group-title">leads (${data.leads.length})</div>
    ${leadsHtml}
    <div class="group-title">deals (${data.deals.length})</div>
    ${dealsHtml}
  `;

  // Bin (soft-deleted records)
  els.binList.innerHTML = data.bin.length
    ? data.bin.map(r => `
        <div class="ro-card">
          <div class="ro-card-top">
            <span>${escapeHtml(r._table === 'leads' ? r.name : r.title)}</span>
            <span class="ro-id">${escapeHtml(r.id)}</span>
          </div>
          <div class="ro-sub">[${escapeHtml(r._table)}] deleted by ${escapeHtml(r.deleted_by || 'unknown')} · type <code>restore ${escapeHtml(r.id)}</code></div>
        </div>
      `).join('')
    : '<div class="empty-state">Bin is empty.</div>';
}

// Fetches the latest RBAC-filtered state from the server to refresh the right-side inspector
async function refreshState() {
  const res = await fetch('/api/state', {
    headers: { 'x-user-id': state.activeUserId }
  });
  const data = await res.json();
  renderInspector(data);
}

// Sends a user chat message to POST /api/chat, shows the AI reply, and refreshes the inspector
async function sendMessage(text) {
  const trimmed = text.trim();
  if (!trimmed) return;

  getMessages().push({ sender: 'user', text: trimmed });
  renderMessages();
  els.chatInput.value = '';
  els.chatInput.focus();

  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-user-id': state.activeUserId
    },
    body: JSON.stringify({ message: trimmed })
  });
  const data = await res.json();

  getMessages().push({
    sender: 'assistant',
    intent: data.intent,
    text: data.reply
  });
  renderMessages();
  refreshState();
}

// Event listeners
els.chatForm.addEventListener('submit', e => {
  e.preventDefault();
  sendMessage(els.chatInput.value);
});

els.suggestions.addEventListener('click', e => {
  const btn = e.target.closest('.suggestion-chip');
  if (btn) sendMessage(btn.dataset.prompt);
});

// Sends active user ID so only the CEO is allowed to reset demo data
els.resetBtn.addEventListener('click', async () => {
  const res = await fetch('/api/reset', {
    method: 'POST',
    headers: { 'x-user-id': state.activeUserId }
  });
  if (!res.ok) {
    alert('Only the CEO can reset demo data.');
    return;
  }
  state.messagesByUser = {};
  renderMessages();
  refreshState();
});

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

// Loads demo users from /api/users when the page first opens and renders the initial screen
async function init() {
  const res = await fetch('/api/users');
  const data = await res.json();
  state.users = data.users;
  renderUsers();
  renderMessages();
  refreshState();
}

init();
