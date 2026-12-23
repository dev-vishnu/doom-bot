/**
 * Minimal, zero-dependency web interface for Doom Bot.
 * Designed with clean neutral surfaces, comfortable reading rhythm,
 * and zero marketing clutter.
 */
export function renderControlUi(botName = 'Doom Bot'): string {
  const safeName = botName.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] ?? c);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${safeName}</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #09090b;
      --surface: #111113;
      --surface-2: #18181b;
      --surface-hover: #202024;
      --border: #27272a;
      --border-strong: #3f3f46;
      --text: #f4f4f5;
      --text-2: #a1a1aa;
      --text-3: #71717a;
      --accent: #f4f4f5;
      --accent-ink: #09090b;
      --ok: #22c55e;
      --ok-soft: rgba(34, 197, 94, 0.12);
      --warn: #eab308;
      --bad: #ef4444;
      --bad-soft: rgba(239, 68, 68, 0.1);
      --radius: 10px;
      --radius-sm: 7px;
      --font: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    * { box-sizing: border-box; }
    html, body {
      height: 100%;
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--font);
      -webkit-font-smoothing: antialiased;
      font-size: 14px;
    }
    .app {
      display: grid;
      grid-template-rows: 52px 1fr;
      height: 100dvh;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 0 20px;
      border-bottom: 1px solid var(--border);
      background: var(--bg);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 9px;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.015em;
    }
    .status-dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: var(--ok);
    }
    .model-badge {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-2);
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      white-space: nowrap;
    }
    main {
      display: grid;
      grid-template-columns: 1fr 400px;
      min-height: 0;
      position: relative;
    }
    .header-right { display: flex; align-items: center; gap: 8px; }
    .mobile-toggle { display: none; }
    .drawer-head { display: none; }
    .drawer-backdrop { display: none; }
    @media (max-width: 900px) {
      header { padding: 0 12px; }
      .model-badge { max-width: 145px; overflow: hidden; text-overflow: ellipsis; }
      .mobile-toggle { display: inline-flex; }
      main { grid-template-columns: 1fr; }
      .sidebar {
        position: fixed;
        inset: 0;
        z-index: 40;
        border-left: none;
        transform: translateX(100%);
        transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
        padding-top: env(safe-area-inset-top);
        padding-bottom: env(safe-area-inset-bottom);
      }
      .sidebar.open { transform: translateX(0); }
      .drawer-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 14px;
        border-bottom: 1px solid var(--border);
        font-size: 14px;
        font-weight: 600;
      }
      .drawer-backdrop.open {
        display: block;
        position: fixed;
        inset: 0;
        z-index: 30;
        background: rgba(0, 0, 0, 0.55);
      }
      .composer-wrap { padding: 10px 12px calc(12px + env(safe-area-inset-bottom)); }
      .chat-bar { padding: 8px 12px; }
      .messages { padding: 16px 12px; }
      .btn { min-height: 40px; }
      .composer input, input.ctrl, select.ctrl, textarea.ctrl { font-size: 16px; }
    }
    /* Chat column */
    .chat-pane {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--bg);
    }
    .chat-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 20px;
      border-bottom: 1px solid var(--border);
      font-size: 12px;
      color: var(--text-3);
    }
    .session-wrap { display: flex; align-items: center; gap: 8px; }
    .session-input {
      width: 110px;
      padding: 4px 8px;
      font-family: var(--mono);
      font-size: 11px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 6px;
      color: var(--text);
    }
    .messages {
      flex: 1;
      overflow-y: auto;
      padding: 24px 20px 16px;
    }
    .messages-inner {
      max-width: 740px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .empty-state {
      margin: 18vh auto 0;
      text-align: center;
      max-width: 380px;
    }
    .empty-state h2 {
      margin: 0 0 6px;
      font-size: 18px;
      font-weight: 600;
      letter-spacing: -0.02em;
    }
    .empty-state p {
      margin: 0;
      color: var(--text-3);
      font-size: 13px;
      line-height: 1.5;
    }
    .msg {
      line-height: 1.6;
      font-size: 14px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .msg.user {
      align-self: flex-end;
      max-width: 78%;
      background: var(--surface-2);
      border: 1px solid var(--border);
      padding: 10px 14px;
      border-radius: 14px 14px 4px 14px;
    }
    .msg.assistant {
      align-self: flex-start;
      max-width: 92%;
      color: var(--text);
      padding: 2px 0;
    }
    .msg.assistant.is-error {
      background: var(--bad-soft);
      border: 1px solid rgba(239, 68, 68, 0.28);
      color: #fca5a5;
      padding: 10px 14px;
      border-radius: var(--radius);
      font-size: 13px;
    }
    .msg-meta {
      margin-top: 6px;
      font-family: var(--mono);
      font-size: 11px;
      color: var(--text-3);
    }
    .composer-wrap {
      padding: 12px 20px 18px;
      background: var(--bg);
    }
    .composer {
      max-width: 740px;
      margin: 0 auto;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 6px 6px 14px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      transition: border-color 120ms ease;
    }
    .composer:focus-within { border-color: var(--border-strong); }
    .composer input {
      flex: 1;
      background: transparent;
      border: none;
      padding: 6px 0;
      color: var(--text);
      font-size: 14px;
      outline: none;
    }
    .composer input::placeholder { color: var(--text-3); }

    /* Sidebar */
    .sidebar {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--surface);
      border-left: 1px solid var(--border);
    }
    .tabs {
      display: flex;
      gap: 2px;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      overflow-x: auto;
      scrollbar-width: none;
    }
    .tabs::-webkit-scrollbar { display: none; }
    .tab {
      background: transparent;
      border: none;
      color: var(--text-3);
      font-family: var(--font);
      font-size: 12px;
      font-weight: 500;
      padding: 6px 10px;
      border-radius: 6px;
      cursor: pointer;
      white-space: nowrap;
      transition: background 120ms ease, color 120ms ease;
    }
    .tab:hover { color: var(--text); background: var(--surface-2); }
    .tab.active { color: var(--text); background: var(--surface-2); }
    .panel {
      flex: 1;
      overflow-y: auto;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .section {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 14px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: var(--radius);
    }
    .section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      font-weight: 600;
      color: var(--text);
    }
    .hint {
      margin: 0;
      font-size: 12px;
      line-height: 1.45;
      color: var(--text-3);
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .field label {
      font-size: 11px;
      font-weight: 500;
      color: var(--text-2);
    }
    input.ctrl, select.ctrl, textarea.ctrl {
      width: 100%;
      background: var(--surface);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 8px 10px;
      font-family: inherit;
      font-size: 13px;
      outline: none;
      transition: border-color 120ms ease;
    }
    input.ctrl:focus, select.ctrl:focus, textarea.ctrl:focus {
      border-color: var(--border-strong);
    }
    textarea.ctrl {
      font-family: var(--mono);
      font-size: 12px;
      line-height: 1.55;
      resize: none;
      min-height: 300px;
      flex: 1;
    }
    .row { display: flex; gap: 8px; align-items: center; }
    .row > .grow { flex: 1; min-width: 0; }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      border-radius: var(--radius-sm);
      padding: 7px 12px;
      font-family: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      border: 1px solid transparent;
      transition: opacity 120ms ease, background 120ms ease, border-color 120ms ease;
    }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-primary { background: var(--accent); color: var(--accent-ink); }
    .btn-primary:hover:not(:disabled) { opacity: 0.9; }
    .btn-secondary { background: var(--surface-2); color: var(--text); border-color: var(--border); }
    .btn-secondary:hover:not(:disabled) { background: var(--surface-hover); border-color: var(--border-strong); }
    .btn-ghost { background: transparent; color: var(--text-2); padding: 5px 8px; }
    .btn-ghost:hover:not(:disabled) { color: var(--text); background: var(--surface-2); }
    .btn-danger { background: transparent; color: #f87171; border-color: rgba(239, 68, 68, 0.25); }
    .btn-danger:hover:not(:disabled) { background: var(--bad-soft); }
    .list { display: flex; flex-direction: column; gap: 8px; }
    .item {
      padding: 11px 12px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .item-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      font-weight: 600;
    }
    .mono { font-family: var(--mono); }
    .muted { color: var(--text-3); font-size: 12px; }
    .sub { color: var(--text-2); font-size: 12px; line-height: 1.45; white-space: pre-wrap; word-break: break-word; }
    .badge {
      font-family: var(--mono);
      font-size: 10px;
      font-weight: 500;
      padding: 2px 6px;
      border-radius: 999px;
      border: 1px solid var(--border);
      color: var(--text-2);
    }
    .badge-ok { background: var(--ok-soft); border-color: rgba(34, 197, 94, 0.3); color: #4ade80; }
    .msg-line { font-size: 12px; line-height: 1.4; min-height: 16px; }
    .msg-ok { color: #4ade80; }
    .msg-warn { color: #facc15; }
    .msg-bad { color: #f87171; }
    .group-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--text-3);
      text-transform: uppercase;
      letter-spacing: 0.05em;
      margin-top: 4px;
    }
    .check {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--text-2);
      cursor: pointer;
    }
    .check input { width: auto; accent-color: var(--text); }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="app">
    <header>
      <div class="brand">
        <span class="status-dot"></span>
        <span>${safeName}</span>
      </div>
      <div class="header-right">
        <span class="model-badge" id="modelBadge">Connecting…</span>
        <button class="btn btn-secondary mobile-toggle" id="openDrawerBtn" type="button" aria-label="Open panel">Panel</button>
      </div>
    </header>

    <main>
      <section class="chat-pane">
        <div class="chat-bar">
          <div class="session-wrap">
            <span>Session</span>
            <input class="session-input" id="sessionId" value="main" aria-label="Session ID" />
          </div>
          <button class="btn btn-ghost" id="clearBtn" type="button">Clear</button>
        </div>

        <div class="messages" id="messagesScroll">
          <div class="messages-inner" id="messages">
            <div class="empty-state" id="emptyState">
              <h2>${safeName}</h2>
              <p>Add an API key in Keys or send a message below to get started.</p>
            </div>
          </div>
        </div>

        <div class="composer-wrap">
          <form class="composer" id="chatForm">
            <input id="prompt" placeholder="Send a message…" autocomplete="off" />
            <button class="btn btn-primary" id="sendBtn" type="submit">Send</button>
          </form>
        </div>
      </section>

      <div class="drawer-backdrop" id="drawerBackdrop"></div>
      <aside class="sidebar" id="sidebar">
        <div class="drawer-head">
          <span>Workspace</span>
          <button class="btn btn-ghost" id="closeDrawerBtn" type="button" aria-label="Close panel">Done</button>
        </div>
        <nav class="tabs" aria-label="Workspace panels">
          <button class="tab active" data-tab="keys" type="button">Keys</button>
          <button class="tab" data-tab="agents" type="button">Agents</button>
          <button class="tab" data-tab="goals" type="button">Goals</button>
          <button class="tab" data-tab="memory" type="button">Memory</button>
          <button class="tab" data-tab="persona" type="button">Persona</button>
          <button class="tab" data-tab="logs" type="button">Logs</button>
          <button class="tab" data-tab="tools" type="button">Tools</button>
        </nav>

        <!-- Keys -->
        <div id="tab-keys" class="panel">
          <div class="section">
            <div class="section-head"><span>API Key</span></div>
            <p class="hint">Keys are encrypted server-side at rest and never returned to the browser.</p>
            <form id="keyForm" style="display:flex;flex-direction:column;gap:9px;">
              <div class="row">
                <div class="field grow">
                  <label for="keyProvider">Provider</label>
                  <select class="ctrl" id="keyProvider">
                    <option value="google">Google Gemini</option>
                    <option value="openai">OpenAI</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="openai-compatible">Custom (OpenAI-compatible)</option>
                  </select>
                </div>
                <div class="field grow">
                  <label for="keyModel">Model</label>
                  <input class="ctrl" id="keyModel" list="modelSuggestions" value="gemini-3.5-flash-lite" placeholder="Model ID" required />
                  <datalist id="modelSuggestions"></datalist>
                </div>
              </div>
              <div class="field">
                <label for="keySecret">Secret Key</label>
                <input class="ctrl" id="keySecret" type="password" placeholder="Paste API key" autocomplete="off" required />
              </div>
              <div class="field">
                <label for="keyLabel">Label (optional)</label>
                <input class="ctrl" id="keyLabel" placeholder="e.g. Personal" />
              </div>
              <div class="field hidden" id="baseUrlField">
                <label for="keyBaseUrl">Base URL</label>
                <input class="ctrl" id="keyBaseUrl" placeholder="https://api.example.com/v1" />
              </div>
              <div class="row">
                <button class="btn btn-secondary" id="loadModelsBtn" type="button">Models</button>
                <button class="btn btn-secondary" id="testKeyBtn" type="button">Test</button>
                <button class="btn btn-primary grow" type="submit">Save</button>
              </div>
              <div id="keyStatus" class="msg-line"></div>
            </form>
          </div>
          <div id="keysList" class="list"></div>
        </div>

        <!-- Agents -->
        <div id="tab-agents" class="panel hidden">
          <div class="section">
            <div class="section-head">
              <span>Spawn Agent</span>
              <span class="muted mono" id="saLimits"></span>
            </div>
            <form id="saForm" style="display:flex;flex-direction:column;gap:9px;">
              <div class="field">
                <label for="saRole">Role</label>
                <input class="ctrl" id="saRole" placeholder="e.g. Researcher" required />
              </div>
              <div class="field">
                <label for="saTask">Task</label>
                <input class="ctrl" id="saTask" placeholder="Describe the subtask" required />
              </div>
              <div class="row" style="justify-content:space-between;">
                <label class="check"><input id="saBg" type="checkbox" /> Background</label>
                <button class="btn btn-primary" type="submit">Run</button>
              </div>
            </form>
          </div>
          <div id="saList" class="list"></div>
        </div>

        <!-- Goals -->
        <div id="tab-goals" class="panel hidden">
          <div class="section">
            <div class="section-head"><span>New Goal</span></div>
            <form id="goalForm" style="display:flex;flex-direction:column;gap:9px;">
              <input class="ctrl" id="goalObj" placeholder="Describe an objective" required />
              <button class="btn btn-primary" type="submit">Run Goal</button>
            </form>
            <div id="goalStatus" class="msg-line muted"></div>
          </div>
          <div id="tasksList" class="list"></div>
        </div>

        <!-- Memory -->
        <div id="tab-memory" class="panel hidden">
          <div class="section">
            <div class="section-head"><span>Search Memory</span></div>
            <form id="memSearchForm" class="row">
              <input class="ctrl grow" id="memQuery" placeholder="Search…" />
              <button class="btn btn-secondary" type="submit">Find</button>
            </form>
            <form id="memAddForm" class="row">
              <input class="ctrl grow" id="memContent" placeholder="Add a memory…" required />
              <button class="btn btn-primary" type="submit">Add</button>
            </form>
          </div>
          <div id="memList" class="list"></div>
        </div>

        <!-- Persona -->
        <div id="tab-persona" class="panel hidden">
          <div class="row">
            <select class="ctrl grow" id="wsFile">
              <option>SOUL.md</option>
              <option>AGENTS.md</option>
              <option>USER.md</option>
              <option>MEMORY.md</option>
              <option>HEARTBEAT.md</option>
            </select>
            <button class="btn btn-primary" id="saveWsBtn" type="button">Save</button>
          </div>
          <div id="wsStatus" class="msg-line"></div>
          <textarea class="ctrl" id="editor" spellcheck="false"></textarea>
        </div>

        <!-- Logs -->
        <div id="tab-logs" class="panel hidden">
          <div id="logsList" class="list"></div>
        </div>

        <!-- Tools -->
        <div id="tab-tools" class="panel hidden">
          <div id="registryList" class="list"></div>
        </div>
      </aside>
    </main>
  </div>

  <script>
    const messagesEl = document.getElementById('messages');
    const messagesScroll = document.getElementById('messagesScroll');
    const emptyState = document.getElementById('emptyState');
    const logsList = document.getElementById('logsList');
    const registryList = document.getElementById('registryList');
    const promptEl = document.getElementById('prompt');
    const sessionEl = document.getElementById('sessionId');
    const sendBtn = document.getElementById('sendBtn');

    const ENVELOPE_KEY = 'doom_key_envelope';
    function getEnvelope() {
      try { return sessionStorage.getItem(ENVELOPE_KEY) || ''; } catch { return ''; }
    }
    function setEnvelope(val) {
      try {
        if (val) sessionStorage.setItem(ENVELOPE_KEY, val);
        else sessionStorage.removeItem(ENVELOPE_KEY);
      } catch {}
    }
    function authHeaders(extra = {}) {
      const h = { ...extra };
      const env = getEnvelope();
      if (env) h['X-Doom-Key-Envelope'] = env;
      return h;
    }

    function setMsg(el, text, kind = '') {
      el.textContent = text;
      el.className = 'msg-line' + (kind ? ' msg-' + kind : '');
    }

    function addMessage(role, text, meta = '') {
      if (emptyState) emptyState.classList.add('hidden');
      const wrap = document.createElement('div');
      wrap.className = 'msg ' + role;
      const body = document.createElement('div');
      body.textContent = text;
      wrap.appendChild(body);
      const metaEl = document.createElement('div');
      metaEl.className = 'msg-meta' + (meta ? '' : ' hidden');
      metaEl.textContent = meta;
      wrap.appendChild(metaEl);
      messagesEl.appendChild(wrap);
      messagesScroll.scrollTop = messagesScroll.scrollHeight;
      return { wrap, body, metaEl };
    }

    function appendLog(ev) {
      const item = document.createElement('div');
      item.className = 'item';
      const top = document.createElement('div');
      top.className = 'item-top';
      top.innerHTML = '<span class="mono"></span><span class="muted mono"></span>';
      top.firstChild.textContent = ev.type;
      top.lastChild.textContent = '#' + ev.id;
      const sub = document.createElement('div');
      sub.className = 'sub mono';
      const txt = JSON.stringify(ev.payload);
      sub.textContent = txt.length > 220 ? txt.slice(0, 220) + '…' : txt;
      item.append(top, sub);
      logsList.prepend(item);
      while (logsList.children.length > 60) logsList.removeChild(logsList.lastChild);
    }

    async function refreshHealth() {
      const h = await fetch('/api/health', { headers: authHeaders() }).then((r) => r.json());
      document.getElementById('modelBadge').textContent = h.provider + ' / ' + h.model;
    }

    async function loadKeys() {
      const data = await fetch('/api/keys', { headers: authHeaders() }).then((r) => r.json());
      const list = document.getElementById('keysList');
      list.innerHTML = '';
      if (!data.keys.length) {
        list.innerHTML = '<div class="muted" style="text-align:center;padding:8px;">No saved keys.</div>';
        return;
      }
      data.keys.forEach((k) => {
        const card = document.createElement('div');
        card.className = 'item';
        const top = document.createElement('div');
        top.className = 'item-top';
        const title = document.createElement('span');
        title.textContent = k.label;
        const badge = document.createElement('span');
        badge.className = 'badge' + (k.isActive ? ' badge-ok' : '');
        badge.textContent = k.isActive ? 'Active' : 'Saved';
        top.append(title, badge);

        const info = document.createElement('div');
        info.className = 'muted mono';
        info.textContent = k.provider + ' · ' + k.model + ' · ' + k.keyHint;

        const actions = document.createElement('div');
        actions.className = 'row';
        const testOut = document.createElement('div');
        testOut.className = 'msg-line';

        const testBtn = document.createElement('button');
        testBtn.className = 'btn btn-secondary';
        testBtn.textContent = 'Test';
        testBtn.onclick = async () => {
          setMsg(testOut, 'Testing…');
          const tr = await fetch('/api/keys/test', {
            method: 'POST',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ id: k.id }),
          }).then((r) => r.json());
          if (tr.ok) setMsg(testOut, 'Connected (' + tr.latencyMs + 'ms)', 'ok');
          else setMsg(testOut, tr.error || 'Failed', 'bad');
        };
        actions.appendChild(testBtn);

        if (!k.isActive) {
          const actBtn = document.createElement('button');
          actBtn.className = 'btn btn-secondary';
          actBtn.textContent = 'Use';
          actBtn.onclick = async () => {
            const ar = await fetch('/api/keys/' + encodeURIComponent(k.id) + '/activate', { method: 'POST' }).then((r) => r.json());
            if (ar.envelope) setEnvelope(ar.envelope);
            loadKeys(); refreshHealth();
          };
          actions.appendChild(actBtn);
        }

        const delBtn = document.createElement('button');
        delBtn.className = 'btn btn-danger';
        delBtn.textContent = 'Delete';
        delBtn.onclick = async () => {
          await fetch('/api/keys/' + encodeURIComponent(k.id), { method: 'DELETE' });
          if (k.isActive) setEnvelope('');
          loadKeys(); refreshHealth();
        };
        actions.appendChild(delBtn);

        card.append(top, info, actions, testOut);
        list.appendChild(card);
      });
    }

    document.getElementById('keyProvider').addEventListener('change', (e) => {
      const defaults = {
        google: 'gemini-3.5-flash-lite',
        openai: 'gpt-4.1-mini',
        anthropic: 'claude-sonnet-4-0',
        'openai-compatible': 'llama3.2',
      };
      document.getElementById('keyModel').value = defaults[e.target.value] || '';
      document.getElementById('modelSuggestions').innerHTML = '';
      document.getElementById('baseUrlField').classList.toggle('hidden', e.target.value !== 'openai-compatible');
    });

    document.getElementById('loadModelsBtn').addEventListener('click', async () => {
      const status = document.getElementById('keyStatus');
      const provider = document.getElementById('keyProvider').value;
      const apiKey = document.getElementById('keySecret').value.trim();
      const baseURL = document.getElementById('keyBaseUrl').value.trim() || undefined;
      if (!apiKey) return setMsg(status, 'Paste an API key first.', 'warn');
      setMsg(status, 'Loading models…');
      const res = await fetch('/api/keys/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, apiKey, baseURL }),
      });
      const data = await res.json();
      if (!res.ok) return setMsg(status, data.error || 'Could not load models.', 'bad');
      const dl = document.getElementById('modelSuggestions');
      dl.innerHTML = '';
      (data.models || []).forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m;
        dl.appendChild(opt);
      });
      setMsg(status, 'Loaded ' + (data.models || []).length + ' models.', 'ok');
    });

    document.getElementById('testKeyBtn').addEventListener('click', async () => {
      const status = document.getElementById('keyStatus');
      const payload = {
        provider: document.getElementById('keyProvider').value,
        model: document.getElementById('keyModel').value.trim(),
        baseURL: document.getElementById('keyBaseUrl').value.trim() || undefined,
        apiKey: document.getElementById('keySecret').value.trim(),
      };
      if (!payload.apiKey) return setMsg(status, 'Paste an API key first.', 'warn');
      setMsg(status, 'Testing…');
      const data = await fetch('/api/keys/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).then((r) => r.json());
      if (data.ok) setMsg(status, 'Connected (' + data.latencyMs + 'ms)', 'ok');
      else setMsg(status, data.error || 'Test failed.', 'bad');
    });

    document.getElementById('keyForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const status = document.getElementById('keyStatus');
      const payload = {
        provider: document.getElementById('keyProvider').value,
        model: document.getElementById('keyModel').value.trim(),
        label: document.getElementById('keyLabel').value.trim() || undefined,
        baseURL: document.getElementById('keyBaseUrl').value.trim() || undefined,
        apiKey: document.getElementById('keySecret').value.trim(),
      };
      const res = await fetch('/api/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      document.getElementById('keySecret').value = '';
      if (!res.ok) return setMsg(status, data.error || 'Save failed.', 'bad');
      if (data.envelope) setEnvelope(data.envelope);
      setMsg(status, 'Saved and activated (' + data.key.keyHint + ').', 'ok');
      loadKeys(); refreshHealth();
    });

    async function loadSubAgents() {
      const d = await fetch('/api/subagents', { headers: authHeaders() }).then((r) => r.json());
      document.getElementById('saLimits').textContent = d.limits.active + '/' + d.limits.maxConcurrent;
      const list = document.getElementById('saList');
      list.innerHTML = '';
      if (!d.subagents.length) {
        list.innerHTML = '<div class="muted" style="text-align:center;padding:8px;">No agents run yet.</div>';
        return;
      }
      d.subagents.forEach((sa) => {
        const c = document.createElement('div');
        c.className = 'item';
        const top = document.createElement('div');
        top.className = 'item-top';
        const title = document.createElement('span');
        title.textContent = sa.role;
        const badge = document.createElement('span');
        badge.className = 'badge' + (sa.status === 'done' ? ' badge-ok' : '');
        badge.textContent = sa.status;
        top.append(title, badge);
        const sub = document.createElement('div');
        sub.className = 'sub';
        sub.textContent = sa.text || sa.error || sa.task;
        c.append(top, sub);
        if (sa.status === 'running') {
          const kb = document.createElement('button');
          kb.className = 'btn btn-danger';
          kb.textContent = 'Stop';
          kb.onclick = async () => { await fetch('/api/subagents/' + encodeURIComponent(sa.id) + '/kill', { method: 'POST' }); loadSubAgents(); };
          c.appendChild(kb);
        }
        list.appendChild(c);
      });
    }

    document.getElementById('saForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      await fetch('/api/subagents/spawn', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          role: document.getElementById('saRole').value.trim(),
          task: document.getElementById('saTask').value.trim(),
          background: document.getElementById('saBg').checked,
          parentSessionId: sessionEl.value || 'main',
        }),
      });
      document.getElementById('saTask').value = '';
      loadSubAgents();
    });

    async function loadTasks() {
      const d = await fetch('/api/tasks', { headers: authHeaders() }).then((r) => r.json());
      const list = document.getElementById('tasksList');
      list.innerHTML = '';
      if (!d.tasks.length) {
        list.innerHTML = '<div class="muted" style="text-align:center;padding:8px;">No tasks yet.</div>';
        return;
      }
      d.tasks.slice().reverse().forEach((t) => {
        const c = document.createElement('div');
        c.className = 'item';
        const top = document.createElement('div');
        top.className = 'item-top';
        const title = document.createElement('span');
        title.textContent = t.title;
        const badge = document.createElement('span');
        badge.className = 'badge' + (t.status === 'done' ? ' badge-ok' : '');
        badge.textContent = t.status;
        top.append(title, badge);
        const sub = document.createElement('div');
        sub.className = 'sub';
        sub.textContent = t.verificationNote || t.description;
        c.append(top, sub);
        list.appendChild(c);
      });
    }

    document.getElementById('goalForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const s = document.getElementById('goalStatus');
      setMsg(s, 'Running…');
      const res = await fetch('/api/goals/run', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ objective: document.getElementById('goalObj').value.trim() }),
      }).then((r) => r.json());
      setMsg(s, res.completed + '/' + res.total + ' completed (' + res.durationMs + 'ms)', res.status === 'done' ? 'ok' : 'warn');
      document.getElementById('goalObj').value = '';
      loadTasks();
    });

    async function loadMemory(q = '') {
      const url = q ? '/api/memory?q=' + encodeURIComponent(q) : '/api/memory';
      const d = await fetch(url, { headers: authHeaders() }).then((r) => r.json());
      const list = document.getElementById('memList');
      list.innerHTML = '';
      const items = d.results ? d.results.map((r) => r.entry) : (d.entries || []);
      if (!items.length) {
        list.innerHTML = '<div class="muted" style="text-align:center;padding:8px;">No memories found.</div>';
        return;
      }
      items.forEach((m) => {
        const c = document.createElement('div');
        c.className = 'item';
        const top = document.createElement('div');
        top.className = 'item-top';
        top.innerHTML = '<span class="badge"></span><span class="muted mono"></span>';
        top.firstChild.textContent = m.tier;
        top.lastChild.textContent = m.source;
        const sub = document.createElement('div');
        sub.className = 'sub';
        sub.textContent = m.content;
        c.append(top, sub);
        list.appendChild(c);
      });
    }

    document.getElementById('memSearchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      loadMemory(document.getElementById('memQuery').value.trim());
    });
    document.getElementById('memAddForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      await fetch('/api/memory', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ content: document.getElementById('memContent').value.trim(), tier: 'long-term' }),
      });
      document.getElementById('memContent').value = '';
      loadMemory();
    });

    async function loadTools() {
      const [tools, skills, plugins] = await Promise.all([
        fetch('/api/tools').then((r) => r.json()),
        fetch('/api/skills').then((r) => r.json()),
        fetch('/api/plugins').then((r) => r.json()),
      ]);
      registryList.innerHTML = '';
      const renderGroup = (label, items) => {
        const h = document.createElement('div');
        h.className = 'group-label';
        h.textContent = label + ' (' + items.length + ')';
        registryList.appendChild(h);
        if (!items.length) {
          const empty = document.createElement('div');
          empty.className = 'muted';
          empty.textContent = 'None';
          registryList.appendChild(empty);
          return;
        }
        items.forEach((it) => {
          const c = document.createElement('div');
          c.className = 'item';
          const top = document.createElement('div');
          top.className = 'item-top';
          const title = document.createElement('span');
          title.className = 'mono';
          title.textContent = it.title;
          const badge = document.createElement('span');
          badge.className = 'badge';
          badge.textContent = it.badge;
          top.append(title, badge);
          const sub = document.createElement('div');
          sub.className = 'muted';
          sub.textContent = it.desc;
          c.append(top, sub);
          registryList.appendChild(c);
        });
      };
      renderGroup('Plugins', plugins.plugins.map((p) => ({ title: p.name, badge: p.version, desc: p.description || '' })));
      renderGroup('Skills', skills.skills.map((s) => ({ title: s.name, badge: s.plugin || 'local', desc: s.description })));
      renderGroup('Tools', tools.tools.map((t) => ({ title: t.name, badge: t.scope, desc: t.description })));
    }

    async function loadWsFile() {
      const file = document.getElementById('wsFile').value;
      const res = await fetch('/api/workspace/' + encodeURIComponent(file)).then((r) => r.json());
      document.getElementById('editor').value = res.content || '';
      setMsg(document.getElementById('wsStatus'), '');
    }
    document.getElementById('wsFile').addEventListener('change', loadWsFile);
    document.getElementById('saveWsBtn').addEventListener('click', async () => {
      const file = document.getElementById('wsFile').value;
      const content = document.getElementById('editor').value;
      await fetch('/api/workspace/' + encodeURIComponent(file), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      });
      setMsg(document.getElementById('wsStatus'), 'Saved.', 'ok');
    });

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        ['keys', 'agents', 'goals', 'memory', 'persona', 'logs', 'tools'].forEach((id) => {
          document.getElementById('tab-' + id).classList.toggle('hidden', id !== btn.dataset.tab);
        });
        if (btn.dataset.tab === 'keys') loadKeys();
        if (btn.dataset.tab === 'agents') loadSubAgents();
        if (btn.dataset.tab === 'goals') loadTasks();
        if (btn.dataset.tab === 'memory') loadMemory();
        if (btn.dataset.tab === 'persona') loadWsFile();
        if (btn.dataset.tab === 'tools') loadTools();
      });
    });

    document.getElementById('clearBtn').addEventListener('click', async () => {
      await fetch('/api/sessions/' + encodeURIComponent(sessionEl.value || 'main'), { method: 'DELETE' });
      messagesEl.innerHTML = '';
      messagesEl.appendChild(emptyState);
      emptyState.classList.remove('hidden');
    });

    document.getElementById('chatForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const prompt = promptEl.value.trim();
      if (!prompt) return;
      promptEl.value = '';
      sendBtn.disabled = true;
      addMessage('user', prompt);
      const botMsg = addMessage('assistant', '');

      try {
        const res = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ sessionId: sessionEl.value || 'main', prompt }),
        });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\\n\\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const evLine = frame.match(/^event: (.*)$/m);
            const dataLine = frame.match(/^data: (.*)$/m);
            if (!dataLine) continue;
            const data = JSON.parse(dataLine[1]);
            if (evLine && evLine[1] === 'delta') {
              botMsg.body.textContent += data.delta;
              messagesScroll.scrollTop = messagesScroll.scrollHeight;
            } else if (evLine && evLine[1] === 'done') {
              botMsg.metaEl.textContent = data.steps + ' step(s) · ' + data.durationMs + 'ms';
              botMsg.metaEl.classList.remove('hidden');
            } else if (evLine && evLine[1] === 'error') {
              botMsg.wrap.classList.add('is-error');
              botMsg.body.textContent = data.error;
            }
          }
        }
      } catch (err) {
        botMsg.wrap.classList.add('is-error');
        botMsg.body.textContent = err.message || 'Request failed';
      } finally {
        sendBtn.disabled = false;
        promptEl.focus();
      }
    });

    const sidebar = document.getElementById('sidebar');
    const drawerBackdrop = document.getElementById('drawerBackdrop');
    const setDrawer = (open) => {
      sidebar.classList.toggle('open', open);
      drawerBackdrop.classList.toggle('open', open);
    };
    document.getElementById('openDrawerBtn').addEventListener('click', () => setDrawer(true));
    document.getElementById('closeDrawerBtn').addEventListener('click', () => setDrawer(false));
    drawerBackdrop.addEventListener('click', () => setDrawer(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setDrawer(false); });

    refreshHealth();
    loadKeys();
    fetch('/api/traces?limit=25').then((r) => r.json()).then((d) => {
      (d.events || []).forEach(appendLog);
    });
    const es = new EventSource('/api/traces/stream');
    es.onmessage = (m) => { try { appendLog(JSON.parse(m.data)); } catch {} };
  </script>
</body>
</html>`;
}
