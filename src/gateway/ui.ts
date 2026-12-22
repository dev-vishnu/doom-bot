/**
 * Zero-dependency embedded Control UI for the Doom Bot Gateway.
 * Opens instantly with live SSE chat streaming, real-time trace feed,
 * hot-reloading SOUL/AGENTS/USER/MEMORY/HEARTBEAT editor, and plugin inspector.
 */
export function renderControlUi(botName = 'Doom Bot'): string {
  const safeName = botName.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] ?? c);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — Control UI</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0e14;
      --panel: #121722;
      --panel-2: #171d2b;
      --border: #252f42;
      --text: #e6ebf5;
      --muted: #8b96ad;
      --accent: #ff5c35;
      --accent-soft: rgba(255, 92, 53, 0.14);
      --ok: #34d399;
      --warn: #fbbf24;
      --font: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; background: var(--bg); color: var(--text); font-family: var(--font); }
    .app { display: grid; grid-template-rows: 54px 1fr; height: 100%; }
    header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 0 18px; border-bottom: 1px solid var(--border); background: var(--panel);
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: -0.02em; }
    .dot { width: 10px; height: 10px; border-radius: 999px; background: var(--ok); box-shadow: 0 0 10px var(--ok); }
    .pill {
      font-family: var(--mono); font-size: 11px; padding: 3px 8px; border-radius: 999px;
      border: 1px solid var(--border); color: var(--muted); background: var(--panel-2);
    }
    .meta { display: flex; align-items: center; gap: 8px; }
    main { display: grid; grid-template-columns: 1.35fr 1fr; min-height: 0; }
    @media (max-width: 900px) { main { grid-template-columns: 1fr; } }
    .pane { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--border); }
    .pane:last-child { border-right: none; }
    .pane-head {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 10px 14px; border-bottom: 1px solid var(--border); background: var(--panel);
      font-size: 12px; color: var(--muted);
    }
    .tabs { display: flex; gap: 6px; }
    .tab {
      background: transparent; color: var(--muted); border: 1px solid transparent;
      padding: 5px 10px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 500;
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
      border-radius: 8px; padding: 9px 11px; font-family: inherit; font-size: 13px;
    }
    input:focus, textarea:focus, select:focus { outline: 2px solid var(--accent); outline-offset: 0; border-color: transparent; }
    #prompt { flex: 1; }
    button.primary {
      background: var(--accent); color: #fff; border: none; border-radius: 8px;
      padding: 9px 16px; font-weight: 600; font-size: 13px; cursor: pointer;
    }
    button.primary:disabled { opacity: 0.55; cursor: not-allowed; }
    button.ghost {
      background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
      border-radius: 6px; padding: 5px 10px; font-size: 12px; cursor: pointer;
    }
    .side-body { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
    .card {
      background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px;
      padding: 9px 11px; font-size: 12px;
    }
    .card-title { display: flex; justify-content: space-between; font-family: var(--mono); font-weight: 600; margin-bottom: 4px; }
    .trace-payload { font-family: var(--mono); font-size: 11px; color: var(--muted); white-space: pre-wrap; word-break: break-word; margin: 0; }
    #editor { flex: 1; width: 100%; font-family: var(--mono); font-size: 12px; line-height: 1.5; resize: none; }
    .hidden { display: none !important; }
    .status-ok { color: var(--ok); }
    .status-warn { color: var(--warn); }
  </style>
</head>
<body>
  <div class="app">
    <header>
      <div class="brand"><span class="dot"></span><span>${safeName}</span><span class="pill">OpenClaw Harness · AI SDK v7</span></div>
      <div class="meta">
        <span class="pill" id="modelPill">loading...</span>
        <span class="pill" id="statsPill">...</span>
      </div>
    </header>
    <main>
      <section class="pane">
        <div class="pane-head">
          <span>LIVE STREAMING SESSION</span>
          <div style="display:flex;gap:6px;align-items:center;">
            <label for="sessionId" style="font-size:11px;">session:</label>
            <input id="sessionId" value="main" style="width:100px;padding:4px 8px;font-family:var(--mono);font-size:11px;" />
            <button class="ghost" id="clearBtn" type="button">Clear</button>
          </div>
        </div>
        <div id="messages"></div>
        <form class="composer" id="chatForm">
          <input id="prompt" placeholder="Ask anything — try: list files, remember: I love TypeScript, recall TypeScript" autocomplete="off" />
          <button class="primary" id="sendBtn" type="submit">Send</button>
        </form>
      </section>
      <section class="pane">
        <div class="pane-head">
          <div class="tabs">
            <button class="tab active" data-tab="traces" type="button">Traces</button>
            <button class="tab" data-tab="workspace" type="button">Markdown</button>
            <button class="tab" data-tab="registry" type="button">Plugins &amp; Tools</button>
          </div>
        </div>
        <div id="tab-traces" class="side-body"></div>
        <div id="tab-workspace" class="side-body hidden">
          <div style="display:flex;gap:8px;align-items:center;">
            <select id="wsFile">
              <option>SOUL.md</option>
              <option>AGENTS.md</option>
              <option>USER.md</option>
              <option>MEMORY.md</option>
              <option>HEARTBEAT.md</option>
            </select>
            <button class="primary" id="saveWsBtn" type="button" style="padding:6px 12px;">Save &amp; Hot-Reload</button>
            <span id="wsStatus" style="font-size:11px;color:var(--ok);"></span>
          </div>
          <textarea id="editor" spellcheck="false"></textarea>
        </div>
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
      title.innerHTML = '<span>' + ev.type + '</span><span style="color:var(--muted)">#' + ev.id + '</span>';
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
      document.getElementById('modelPill').textContent = h.provider + ' / ' + h.model;
      document.getElementById('statsPill').textContent =
        h.tools + ' tools · ' + h.skills + ' skills · ' + h.plugins + ' plugins';
    }

    async function loadRegistry() {
      const [tools, skills, plugins] = await Promise.all([
        fetch('/api/tools').then((r) => r.json()),
        fetch('/api/skills').then((r) => r.json()),
        fetch('/api/plugins').then((r) => r.json()),
      ]);
      registryEl.innerHTML = '';
      const addSection = (heading, items) => {
        const h = document.createElement('div');
        h.style.cssText = 'font-size:11px;font-weight:700;color:var(--muted);margin-top:6px;letter-spacing:0.04em;';
        h.textContent = heading;
        registryEl.appendChild(h);
        if (!items.length) {
          const empty = document.createElement('div');
          empty.className = 'card';
          empty.textContent = 'None registered.';
          registryEl.appendChild(empty);
        }
        items.forEach((item) => {
          const c = document.createElement('div');
          c.className = 'card';
          c.innerHTML = '<div class="card-title"><span></span><span class="status-ok"></span></div><div style="color:var(--muted)"></div>';
          c.querySelector('.card-title span:first-child').textContent = item.title;
          c.querySelector('.card-title span:last-child').textContent = item.badge;
          c.children[1].textContent = item.desc;
          registryEl.appendChild(c);
        });
      };
      addSection('PLUGINS (' + plugins.plugins.length + ')', plugins.plugins.map((p) => ({
        title: p.name + '@' + p.version,
        badge: p.tools.length + 't / ' + p.skills.length + 's / ' + p.routes.length + 'r',
        desc: p.description || 'Connected app plugin',
      })));
      addSection('SKILLS (' + skills.skills.length + ')', skills.skills.map((s) => ({
        title: s.name,
        badge: s.plugin || 'workspace',
        desc: s.description,
      })));
      addSection('TOOLS (' + tools.tools.length + ')', tools.tools.map((t) => ({
        title: t.name,
        badge: t.scope + ':' + t.policyAction,
        desc: t.description,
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
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      });
      document.getElementById('wsStatus').textContent = 'Reloaded ✓';
    });

    document.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        ['traces', 'workspace', 'registry'].forEach((id) => {
          document.getElementById('tab-' + id).classList.toggle('hidden', id !== btn.dataset.tab);
        });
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
    fetch('/api/traces?limit=25').then((r) => r.json()).then((d) => {
      (d.events || []).forEach(appendTrace);
    });
    const es = new EventSource('/api/traces/stream');
    es.onmessage = (m) => {
      try { appendTrace(JSON.parse(m.data)); } catch {}
    };
  </script>
</body>
</html>`;
}
