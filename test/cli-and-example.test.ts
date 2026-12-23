import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createDoomBot } from '../dist/index.js';
import { renderControlUi } from '../dist/gateway/ui.js';
import { createNotesAppPlugin } from '../examples/notes-app/index.ts';

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve('dist/cli/main.js');

describe('cli & control-ui & example plugin', () => {
  it('runs init, doctor, and run commands via CLI', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-cli-'));

    const initOut = await execFileAsync('node', [CLI_PATH, 'init', '--workspace', dir]);
    assert.match(initOut.stdout, /Workspace ready/);
    assert.ok(fs.existsSync(path.join(dir, 'SOUL.md')));

    const docOut = await execFileAsync('node', [CLI_PATH, 'doctor', '--workspace', dir]);
    const report = JSON.parse(docOut.stdout) as { ok: boolean; tools: number };
    assert.equal(report.ok, true);
    assert.ok(report.tools >= 7);

    const runOut = await execFileAsync('node', [CLI_PATH, 'run', 'list files', '--workspace', dir]);
    assert.match(runOut.stdout, /SOUL\.md/);
  });

  it('serves embedded Control UI and mounts the example notes-app plugin', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doom-bot-ex-'));
    const bot = createDoomBot({
      workspaceDir: dir,
      gateway: { host: '127.0.0.1', port: 0, corsOrigin: '*' },
    });
    await bot.use(createNotesAppPlugin());

    const gw = await bot.startGateway({ renderControlUi: () => renderControlUi(bot.config.name) });
    try {
      const html = await fetch(`${gw.url}/`).then((r) => r.text());
      assert.match(html, /<title>Doom Bot<\/title>/);
      assert.doesNotMatch(html, /openclaw/i);
      assert.match(html, /\/api\/chat\/stream/);

      await bot.tools.executeDirect(
        'notes_add',
        { title: 'First', body: 'Hello plugin!' },
        { sessionId: 's1', workspaceDir: dir, callSource: 'plugin' },
      );
      const res = await fetch(`${gw.url}/plugins/notes`).then((r) => r.json() as Promise<any>);
      assert.equal(res.notes.length, 1);
      assert.equal(res.notes[0].title, 'First');
    } finally {
      await bot.close();
    }
  });
});
