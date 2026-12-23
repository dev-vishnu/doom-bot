/**
 * Zero-dependency embedded Control UI for Doom Bot.
 * Includes: live SSE streaming chat, real-time trace feed, AES-256-GCM
 * encrypted API Key Vault, Sub-Agent spawner/monitor, Autonomous Goals & Tasks,
 * SQLite FTS5 hybrid memory search, Markdown personality hot-editor, and plugin inspector.
 */
export function renderControlUi(botName = 'Doom Bot'): string {
  const safeName = botName.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] ?? c);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — Autonomous Agent Harness</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #090c12;
      --panel: #101521;
      --panel-2: #161d2e;
      --border: #243047;
      --text: #e8edf7;
      --muted: #8c98b3;
      --accent: #ff5c35;
      --accent-soft: rgba(255, 92, 53, 0.14);
      --ok: #34d399;
      --warn: #fbbf24;
      --bad: #f87171;
      --font: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; background: var(--bg); color: var(--text); font-family: var(--font); }
    .app { display: grid; grid-template-rows: 56px 1fr; height: 100%; }
    header {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 0 18px; border-bottom: 1px solid var(--border); background: var(--panel);
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: -0.02em; }
    .dot { width: 10px; height: 10px; border-radius: 999px; background: var(--ok); box-shadow: 0 0 10px var(--ok); }
    .pill {
      font-family: var(--mono); font-size: 11px; padding: 3px 9px; border-radius: 999px;
      border: 1px solid var(--border); color: var(--muted); background: var(--panel-2); white-space: nowrap;
    }
    .meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    main { display: grid; grid-template-columns: 1.2fr 1fr; min-height: 0; }
    @media (max-width: 960px) { main { grid-template-columns: 1fr; } }
    .pane { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--border); }
    .pane:last-child { border-right: none; }
    .pane-head {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 9px 12px; border-bottom: 1px solid var(--border); background: var(--panel);
      font-size: 12px; color: var(--muted); overflow-x: auto;
    }
    .tabs { display: flex; gap: 4px; flex-wrap: nowrap; }
    .tab {
      background: transparent; color: var(--muted); border: 1px solid transparent;
      padding: 5px 9px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 500; white-space: nowrap;
    }
    .tab.active { background: var(--accent-soft); color: #ffb3a1; border-color: rgba(255,92,53,0.35); }
    #messages { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
    .msg { max-width: 88%; padding: 10px 13px; border-radius: 10px; line-height: 1.5; font-size: 14px; white-space: pre-wrap; word-break: break-word; }
    .msg.user { align-self: flex-end; background: var(--accent-soft); border: 1px solid rgba(255,92,53,0.3); }
    .msg.assistant { align-self: flex-start; background: var(--panel-2); border: 1px solid var(--border); }
    .msg-meta { font-family: var(--mono); font-size: 10px; color: var(--muted); margin-top: 6px; }
    form.composer {
      display: flex; gap: 8px; padding: 12px; border-top: 1px solid var(--border); background: var(--panel);
    }
    input, textarea, select {
      background: var(--bg); color: var(--text); border: 1px solid var(--border);
      border-radius: 8px; padding: 8px 10px; font-family: inherit; font-size: 13px; width: 100%;
    }
    input:focus, textarea:focus, select:focus { outline: 2px solid var(--accent); outline-offset: 0; border-color: transparent; }
    button.primary {
      background: var(--accent); color: #fff; border: none; border-radius: 8px;
      padding: 8px 14px; font-weight: 600; font-size: 12px; cursor: pointer; white-space: nowrap;
    }
    button.primary:disabled { opacity: 0.55; cursor: not-allowed; }
    button.ghost {
      background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
      border-radius: 6px; padding: 5px 9px; font-size: 11px; cursor: pointer; white-space: nowrap;
    }
    button.danger {
      background: rgba(248,113,113,0.12); color: var(--bad); border: 1px solid rgba(248,113,113,0.35);
      border-radius: 6px; padding: 4px 8px; font-size: 11px; cursor: pointer;
    }
    .side-body { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
    .card {
      background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px;
      padding: 10px 12px; font-size: 12px;
    }
    .card-title { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-family: var(--mono); font-weight: 600; margin-bottom: 5px; }
    .trace-payload { font-family: var(--mono); font-size: 11px; color: var(--muted); white-space: pre-wrap; word-break: break-word; margin: 0; }
    .form-grid { display: grid; gap: 8px; }
    .row { display: flex; gap: 8px; align-items: center; }
    .row > * { flex: 1; }
    .row > button { flex: 0 0 auto; }
    #editor { flex: 1; min-height: 280px; font-family: var(--mono); font-size: 12px; line-height: 1.5; resize: none; }
    .hidden { display: none !important; }
    .status-ok { color: var(--ok); }
    .status-warn { color: var(--warn); }
    .muted { color: var(--muted); font-size: 11px; }
    .vault-badge { font-family: var(--mono); font-size: 10px; padding: 2px 6px; border-radius: 4px; background: rgba(52,211,153,0.14); color: var(--ok); border: 1px solid rgba(52,211,153,0.3); }
  </style>
</head>
<body>
  <div class="app">
    <header>
      <div class="brand"><span class="dot"></span><span>${safeName}</span><span class="pill">OpenClaw · AI SDK v7 · SQLite FTS5</span></div>
      <div class="meta">
        <span class="pill" id="modelPill">loading...</span>
        <span class="pill" id="statsPill">...</span>
      </div>
    </header>
    <main>
      <section class="pane">
        <div class="pane-head">
          <span>STREAMING AGENT CONSOLE</span>
          <div style="display:flex;gap:6px;align-items:center;">
            <label for="sessionId" class="muted">session:</label>
            <input id="sessionId" value="main" style="width:92px;padding:4px 8px;font-family:var(--mono);font-size:11px;" />
            <button class="ghost" id="clearBtn" type="button">Clear</button>
          </div>
        </div>
        <div id="messages"></div>
        <form class="composer" id="chatForm">
          <input id="prompt" placeholder="Ask anything — try: list files, remember: fact, recall fact" autocomplete="off" />
          <button class="primary" id="sendBtn" type="submit">Send</button>
        </form>
      </section>
      <section class="pane">
        <div class="pane-head">
          <div class="tabs">
            <button class="tab active" data-tab="vault" type="button">API Vault</button>
            <button class="tab" data-tab="agents" type="button">Sub-Agents</button>
            <button class="tab" data-tab="goals" type="button">Goals</button>
            <button class="tab" data-tab="memory" type="button">Memory</button>
            <button class="tab" data-tab="workspace" type="button">Soul/MD</button>
            <button class="tab" data-tab="traces" type="button">Traces</button>
            <button class="tab" data-tab="registry" type="button">Plugins</button>
          </div>
        </div>

        <!-- Encrypted API Key Vault -->
        <div id="tab-vault" class="side-body">
          <div class="card">
            <div class="card-title"><span>AES-256-GCM API Key Vault</span><span class="vault-badge">ENCRYPTED AT REST</span></div>
            <p class="muted" style="margin:0 0 10px;">
              Keys are encrypted server-side with AES-256-GCM + random 96-bit IV and saved in SQLite. Plaintext keys are never returned to the browser.
            </p>
            <form id="keyForm" class="form-grid">
              <div class="row">
                <select id="keyProvider">
                  <option value="openai">OpenAI</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="google">Google Gemini</option>
                  <option value="openai-compatible">OpenAI-Compatible (Ollama/OpenRouter)</option>
                </select>
                <input id="keyModel" placeholder="Model (e.g. gpt-4.1-mini)" value="gpt-4.1-mini" required />
              </div>
              <input id="keyLabel" placeholder="Label (optional, e.g. Work Key)" />
              <input id="keyBaseUrl" placeholder="Base URL (optional, for Ollama/vLLM/OpenRouter)" />
              <div class="row">
                <input id="keySecret" type="password" placeholder="Paste API key (encrypted immediately)" autocomplete="off" required />
                <button class="primary" type="submit">Encrypt &amp; Save</button>
              </div>
              <div id="keyStatus" class="muted"></div>
            </form>
          </div>
          <div id="keysList" class="form-grid"></div>
        </div>

        <!-- Sub-Agents -->
        <div id="tab-agents" class="side-body hidden">
          <div class="card">
            <div class="card-title"><span>Spawn Specialist Sub-Agent</span><span class="muted" id="saLimits"></span></div>
            <form id="saForm" class="form-grid">
              <input id="saRole" placeholder="Role (e.g. Security Reviewer)" required />
              <input id="saTask" placeholder="Task (e.g. list files and summarize risks)" required />
              <div class="row">
                <label class="muted" style="display:flex;align-items:center;gap:6px;">
                  <input id="saBg" type="checkbox" style="width:auto;" /> Run in background
                </label>
                <button class="primary" type="submit">Spawn Worker</button>
              </div>
            </form>
          </div>
          <div id="saList" class="form-grid"></div>
        </div>

        <!-- Autonomous Goals & Task DAG -->
        <div id="tab-goals" class="side-body hidden">
          <div class="card">
            <div class="card-title"><span>Autonomous Goal Loop</span><span class="muted">DAG · Verify · Retry</span></div>
            <form id="goalForm" class="form-grid">
              <input id="goalObj" placeholder="Objective (e.g. Audit workspace and document next steps)" required />
              <button class="primary" type="submit">Run Autonomous Goal</button>
            </form>
            <div id="goalStatus" class="muted" style="margin-top:6px;"></div>
          </div>
          <div id="tasksList" class="form-grid"></div>
        </div>

        <!-- Hybrid SQLite FTS5 Memory -->
        <div id="tab-memory" class="side-body hidden">
          <div class="card">
            <div class="card-title"><span>SQLite FTS5 Hybrid Memory</span><span class="muted">BM25 + Markdown</span></div>
            <form id="memSearchForm" class="row" style="margin-bottom:8px;">
              <input id="memQuery" placeholder="Search long-term & daily memories..." />
              <button class="ghost" type="submit">Search</button>
            </form>
            <form id="memAddForm" class="row">
              <input id="memContent" placeholder="Save durable memory fact..." required />
              <button class="primary" type="submit">Remember</button>
            </form>
          </div>
          <div id="memList" class="form-grid"></div>
        </div>

        <!-- Markdown Identity Editor -->
        <div id="tab-workspace" class="side-body hidden">
          <div class="row">
            <select id="wsFile" style="max-width:160px;">
              <option>SOUL.md</option>
              <option>AGENTS.md</option>
              <option>USER.md</option>
              <option>MEMORY.md</option>
              <option>HEARTBEAT.md</option>
            </select>
            <button class="primary" id="saveWsBtn" type="button">Save &amp; Hot-Reload</button>
            <span id="wsStatus" class="status-ok muted"></span>
          </div>
          <textarea id="editor" spellcheck="false"></textarea>
        </div>

        <!-- Live Trace Feed -->
        <div id="tab-traces" class="side-body hidden"></div>

        <!-- Plugins, Skills & Tools -->
        <div id="tab-registry" class="side-body hidden"></div>
      </section>
    </main>
  </div>
  <script>
    const messagesEl = document.getElementById('messages');
    const tracesEl = document.getElementById('tab-traces');
    const registryEl = document.getElementById('tab-registry');
    const promptEl = document.getElementById('prompt');
    const sessionEl = document.getElementById('sessionId');
    const sendBtn = document.getElementById('sendBtn');

    function addMessage(role, text, meta = '') {
      const wrap = document.createElement('div');
      wrap.className = 'msg ' + role;
      const body = document.createElement('div');
      body.textContent = text;
      wrap.appendChild(body);
      const metaEl = document.createElement('div');
      metaEl.className = 'msg-meta';
      metaEl.textContent = meta;
      if (!meta) metaEl.classList.add('hidden');
      wrap.appendChild(metaEl);
      messagesEl.appendChild(wrap);
      messagesEl.scrollTop = messagesEl.scrollHeight;
      return { body, metaEl };
    }

    function appendTrace(ev) {
      const card = document.createElement('div');
      card.className = 'card';
      const title = document.createElement('div');
      title.className = 'card-title';
      title.innerHTML = '<span></span><span class="muted">#' + ev.id + '</span>';
      title.firstChild.textContent = ev.type;
      const pre = document.createElement('pre');
      pre.className = 'trace-payload';
      const summary = JSON.stringify(ev.payload);
      pre.textContent = summary.length > 260 ? summary.slice(0, 260) + '…' : summary;
      card.append(title, pre);
      tracesEl.prepend(card);
      while (tracesEl.children.length > 60) tracesEl.removeChild(tracesEl.lastChild);
    }

    async function refreshHealth() {
      const h = await fetch('/api/health').then((r) => r.json());
      const src = h.providerSource === 'vault' ? ' [vault]' : '';
      document.getElementById('modelPill').textContent = h.provider + ' / ' + h.model + src;
      document.getElementById('statsPill').textContent =
        h.tools + ' tools · ' + h.skills + ' skills · ' + h.plugins + ' plugins · ' + h.storedKeys + ' keys';
    }

    async function loadKeys() {
      const data = await fetch('/api/keys').then((r) => r.json());
      const list = document.getElementById('keysList');
      list.innerHTML = '';
      if (!data.keys.length) {
        list.innerHTML = '<div class="card muted">No encrypted API keys saved yet. Running on env/mock model.</div>';
        return;
      }
      data.keys.forEach((k) => {
        const card = document.createElement('div');
        card.className = 'card';
        const badge = k.isActive ? '<span class="vault-badge">ACTIVE</span>' : '<span class="muted">stored</span>';
        card.innerHTML =
          '<div class="card-title"><span></span>' + badge + '</div>' +
          '<div class="muted" style="margin-bottom:6px;font-family:var(--mono);"></div>' +
          '<div class="row"></div>';
        card.querySelector('.card-title span').textContent = k.label;
        card.children[1].textContent = k.provider + ' · ' + k.model + ' · key ' + k.keyHint;
        const actions = card.children[2];
        if (!k.isActive) {
          const actBtn = document.createElement('button');
          actBtn.className = 'ghost';
          actBtn.textContent = 'Activate';
          actBtn.onclick = async () => {
            await fetch('/api/keys/' + encodeURIComponent(k.id) + '/activate', { method: 'POST' });
            loadKeys(); refreshHealth();
          };
          actions.appendChild(actBtn);
        }
        const delBtn = document.createElement('button');
        delBtn.className = 'danger';
        delBtn.textContent = 'Delete';
        delBtn.onclick = async () => {
          await fetch('/api/keys/' + encodeURIComponent(k.id), { method: 'DELETE' });
          loadKeys(); refreshHealth();
        };
        actions.appendChild(delBtn);
        list.appendChild(card);
      });
    }

    document.getElementById('keyProvider').addEventListener('change', (e) => {
      const defaults = {
        openai: 'gpt-4.1-mini',
        anthropic: 'claude-sonnet-4-0',
        google: 'gemini-2.5-flash',
        'openai-compatible': 'llama3.2',
      };
      document.getElementById('keyModel').value = defaults[e.target.value] || '';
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
      if (!res.ok) {
        status.textContent = 'Error: ' + data.error;
        return;
      }
      status.textContent = 'Encrypted & activated (' + data.key.keyHint + '). Live model switched ✓';
      loadKeys(); refreshHealth();
    });

    async function loadSubAgents() {
      const d = await fetch('/api/subagents').then((r) => r.json());
      document.getElementById('saLimits').textContent = 'active ' + d.limits.active + '/' + d.limits.maxConcurrent + ' · depth≤' + d.limits.maxDepth;
      const list = document.getElementById('saList');
      list.innerHTML = '';
      if (!d.subagents.length) {
        list.innerHTML = '<div class="card muted">No sub-agents spawned yet.</div>';
        return;
      }
      d.subagents.forEach((sa) => {
        const c = document.createElement('div');
        c.className = 'card';
        c.innerHTML = '<div class="card-title"><span></span><span class="muted"></span></div><div class="trace-payload"></div>';
        c.querySelector('.card-title span:first-child').textContent = sa.role + ' (d' + sa.depth + ')';
        c.querySelector('.card-title span:last-child').textContent = sa.status + (sa.durationMs ? ' · ' + sa.durationMs + 'ms' : '');
        c.children[1].textContent = sa.text || sa.error || sa.task;
        if (sa.status === 'running') {
          const kb = document.createElement('button');
          kb.className = 'danger';
          kb.style.marginTop = '6px';
          kb.textContent = 'Kill';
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
        headers: { 'Content-Type': 'application/json' },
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
      const d = await fetch('/api/tasks').then((r) => r.json());
      const list = document.getElementById('tasksList');
      list.innerHTML = '';
      if (!d.tasks.length) {
        list.innerHTML = '<div class="card muted">No autonomous tasks yet.</div>';
        return;
      }
      d.tasks.slice().reverse().forEach((t) => {
        const c = document.createElement('div');
        c.className = 'card';
        c.innerHTML = '<div class="card-title"><span></span><span class="status-ok"></span></div><div class="muted"></div>';
        c.querySelector('.card-title span:first-child').textContent = t.title;
        c.querySelector('.card-title span:last-child').textContent = t.status + ' (#' + t.attempts + ')';
        c.children[1].textContent = t.verificationNote || t.description;
        list.appendChild(c);
      });
    }

    document.getElementById('goalForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const s = document.getElementById('goalStatus');
      s.textContent = 'Running autonomous goal...';
      const res = await fetch('/api/goals/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ objective: document.getElementById('goalObj').value.trim() }),
      }).then((r) => r.json());
      s.textContent = 'Finished (' + res.status + '): ' + res.completed + '/' + res.total + ' in ' + res.durationMs + 'ms';
      document.getElementById('goalObj').value = '';
      loadTasks();
    });

    async function loadMemory(q = '') {
      const url = q ? '/api/memory?q=' + encodeURIComponent(q) : '/api/memory';
      const d = await fetch(url).then((r) => r.json());
      const list = document.getElementById('memList');
      list.innerHTML = '';
      const items = d.results ? d.results.map((r) => r.entry) : (d.entries || []);
      if (!items.length) {
        list.innerHTML = '<div class="card muted">No matching memories.</div>';
        return;
      }
      items.forEach((m) => {
        const c = document.createElement('div');
        c.className = 'card';
        c.innerHTML = '<div class="card-title"><span></span><span class="muted"></span></div><div></div>';
        c.querySelector('.card-title span:first-child').textContent = m.tier;
        c.querySelector('.card-title span:last-child').textContent = m.source;
        c.children[1].textContent = m.content;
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: document.getElementById('memContent').value.trim(), tier: 'long-term' }),
      });
      document.getElementById('memContent').value = '';
      loadMemory();
    });

    async function loadRegistry() {
      const [tools, skills, plugins] = await Promise.all([
        fetch('/api/tools').then((r) => r.json()),
        fetch('/api/skills').then((r) => r.json()),
        fetch('/api/plugins').then((r) => r.json()),
      ]);
      registryEl.innerHTML = '';
      const addSection = (heading, items) => {
        const h = document.createElement('div');
        h.style.cssText = 'font-size:11px;font-weight:700;color:var(--muted);margin-top:4px;letter-spacing:0.04em;';
        h.textContent = heading;
        registryEl.appendChild(h);
        if (!items.length) {
          const empty = document.createElement('div');
          empty.className = 'card muted';
          empty.textContent = 'None registered.';
          registryEl.appendChild(empty);
        }
        items.forEach((item) => {
          const c = document.createElement('div');
          c.className = 'card';
          c.innerHTML = '<div class="card-title"><span></span><span class="status-ok"></span></div><div class="muted"></div>';
          c.querySelector('.card-title span:first-child').textContent = item.title;
          c.querySelector('.card-title span:last-child').textContent = item.badge;
          c.children[1].textContent = item.desc;
          registryEl.appendChild(c);
        });
      };
      addSection('PLUGINS (' + plugins.plugins.length + ')', plugins.plugins.map((p) => ({
        title: p.name + '@' + p.version, badge: p.tools.length + 't/' + p.skills.length + 's/' + p.routes.length + 'r', desc: p.description || 'Connected app',
      })));
      addSection('SKILLS (' + skills.skills.length + ')', skills.skills.map((s) => ({
        title: s.name, badge: s.plugin || 'workspace', desc: s.description,
      })));
      addSection('TOOLS (' + tools.tools.length + ')', tools.tools.map((t) => ({
        title: t.name, badge: t.scope + ':' + t.policyAction, desc: t.description,
      })));
    }

    async function loadWsFile() {
      const file = document.getElementById('wsFile').value;
      const res = await fetch('/api/workspace/' + encodeURIComponent(file)).then((r) => r.json());
      document.getElementById('editor').value = res.content || '';
      document.getElementById('wsStatus').textContent = '';
    }
    document.getElementById('wsFile').addEventListener('change', loadWsFile);
    document.getElementById('saveWsBtn').addEventListener('click', async () => {
      const file = document.getElementById('wsFile').value;
      const content = document.getElementById('editor').value;
      await fetch('/api/workspace/' + encodeURIComponent(file), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }),
      });
      document.getElementById('wsStatus').textContent = 'Synced ✓';
    });

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        ['vault', 'agents', 'goals', 'memory', 'workspace', 'traces', 'registry'].forEach((id) => {
          document.getElementById('tab-' + id).classList.toggle('hidden', id !== btn.dataset.tab);
        });
        if (btn.dataset.tab === 'vault') loadKeys();
        if (btn.dataset.tab === 'agents') loadSubAgents();
        if (btn.dataset.tab === 'goals') loadTasks();
        if (btn.dataset.tab === 'memory') loadMemory();
        if (btn.dataset.tab === 'workspace') loadWsFile();
        if (btn.dataset.tab === 'registry') loadRegistry();
      });
    });

    document.getElementById('clearBtn').addEventListener('click', async () => {
      await fetch('/api/sessions/' + encodeURIComponent(sessionEl.value || 'main'), { method: 'DELETE' });
      messagesEl.innerHTML = '';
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
          headers: { 'Content-Type': 'application/json' },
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
              messagesEl.scrollTop = messagesEl.scrollHeight;
            } else if (evLine && evLine[1] === 'done') {
              botMsg.metaEl.textContent = data.steps + ' step(s) · ' + data.durationMs + 'ms · ' + data.finishReason;
              botMsg.metaEl.classList.remove('hidden');
            } else if (evLine && evLine[1] === 'error') {
              botMsg.body.textContent = 'Error: ' + data.error;
            }
          }
        }
      } finally {
        sendBtn.disabled = false;
        promptEl.focus();
      }
    });

    refreshHealth();
    loadKeys();
    fetch('/api/traces?limit=25').then((r) => r.json()).then((d) => {
      (d.events || []).forEach(appendTrace);
    });
    const es = new EventSource('/api/traces/stream');
    es.onmessage = (m) => { try { appendTrace(JSON.parse(m.data)); } catch {} };
  </script>
</body>
</html>`;
}
