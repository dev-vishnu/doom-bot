#!/usr/bin/env node
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createDoomBot } from '../harness.js';
import { renderControlUi } from '../gateway/ui.js';
import { bootstrapWorkspace } from '../workspace/bootstrap.js';

function parseFlags(args: string[]): { flags: Record<string, string | boolean>; positional: string[] } {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

function printHelp(): void {
  console.log(`Doom Bot — snappy, pluggable OpenClaw-inspired agent harness (Vercel AI SDK v7)

Usage:
  doom-bot init [--workspace ./workspace]        Seed SOUL.md, AGENTS.md, USER.md, MEMORY.md, HEARTBEAT.md, skills/
  doom-bot doctor [--workspace ./workspace]      Inspect workspace health, model provider, tools, skills, memory
  doom-bot run "<prompt>" [--session main]       Run a single streaming turn and print the result
  doom-bot chat [--session main]                 Interactive streaming terminal chat
  doom-bot serve [--port 4242] [--heartbeat]     Start the HTTP/SSE Gateway + embedded Control UI
  doom-bot skills                                List discovered workspace & plugin skills
  doom-bot tools                                 List registered tools and their policy actions
  doom-bot memory [query]                        List or search Markdown + SQLite FTS5 memory
  doom-bot goal "<objective>"                    Run an autonomous goal loop with verification
  doom-bot tasks                                 List tasks in the persistent task DAG
  doom-bot keys                                  List masked API keys stored in the encrypted vault
  doom-bot help                                  Show this help message

Environment:
  DOOM_PROVIDER=mock|openai|anthropic|google|openai-compatible
  DOOM_MODEL=<model-id>
  DOOM_BASE_URL=<custom-endpoint>
  DOOM_WORKSPACE=./workspace
  DOOM_PORT=4242
  DOOM_GATEWAY_TOKEN=<optional-bearer-token>
`);
}

async function main(): Promise<void> {
  const [command = 'help', ...rest] = process.argv.slice(2);
  const { flags, positional } = parseFlags(rest);
  const workspaceDir = typeof flags.workspace === 'string' ? flags.workspace : undefined;
  const sessionId = typeof flags.session === 'string' ? flags.session : 'main';
  const port = typeof flags.port === 'string' ? Number(flags.port) : undefined;

  switch (command) {
    case 'help':
    case '--help':
    case '-h':
      printHelp();
      return;

    case 'init': {
      const target = workspaceDir ?? process.env.DOOM_WORKSPACE ?? './workspace';
      const result = bootstrapWorkspace(target);
      console.log(`Workspace ready: ${result.workspaceDir}`);
      if (result.created.length) console.log(`  Created:  ${result.created.join(', ')}`);
      if (result.existing.length) console.log(`  Existing: ${result.existing.join(', ')}`);
      return;
    }

    case 'doctor': {
      const bot = createDoomBot({ workspaceDir });
      console.log(JSON.stringify(bot.doctor(), null, 2));
      await bot.close();
      return;
    }

    case 'run': {
      const prompt = positional.join(' ').trim();
      if (!prompt) {
        console.error('Error: missing prompt. Example: doom-bot run "list files"');
        process.exitCode = 1;
        return;
      }
      const bot = createDoomBot({ workspaceDir });
      const res = await bot.run({
        sessionId,
        prompt,
        source: 'cli',
        onDelta: (delta) => process.stdout.write(delta),
      });
      process.stdout.write('\n');
      if (flags.verbose) {
        console.error(`[${res.steps} step(s) · ${res.durationMs}ms · ${res.finishReason}]`);
      }
      await bot.close();
      return;
    }

    case 'chat': {
      const bot = createDoomBot({ workspaceDir });
      const rl = readline.createInterface({ input, output });
      console.log(`Doom Bot (${bot.config.model.provider}/${bot.config.model.model}) — session "${sessionId}". Type /exit to quit.`);
      try {
        while (true) {
          const line = (await rl.question('\nyou> ')).trim();
          if (!line) continue;
          if (line === '/exit' || line === '/quit') break;
          if (line === '/clear') {
            bot.sessions.clear(sessionId);
            console.log('Session cleared.');
            continue;
          }
          process.stdout.write('bot> ');
          const res = await bot.run({
            sessionId,
            prompt: line,
            source: 'cli',
            onDelta: (delta) => process.stdout.write(delta),
          });
          process.stdout.write(`\n     [${res.steps}s · ${res.durationMs}ms]\n`);
        }
      } finally {
        rl.close();
        await bot.close();
      }
      return;
    }

    case 'serve': {
      const bot = createDoomBot({
        workspaceDir,
        gateway: port !== undefined ? { host: '127.0.0.1', port, corsOrigin: '*' } : undefined,
        heartbeat: flags.heartbeat ? { enabled: true, intervalMs: 60_000 } : undefined,
      });
      if (flags.heartbeat) bot.startHeartbeat();
      const gw = await bot.startGateway({ renderControlUi: () => renderControlUi(bot.config.name) });
      console.log(`Doom Bot Gateway listening at ${gw.url}`);
      console.log(`Provider: ${bot.config.model.provider}/${bot.config.model.model}`);
      console.log(`Workspace: ${bot.config.workspaceDir}`);
      const shutdown = async () => {
        await bot.close();
        process.exit(0);
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
      return;
    }

    case 'skills': {
      const bot = createDoomBot({ workspaceDir });
      for (const s of bot.skills.list()) {
        console.log(`- ${s.name}: ${s.description} (${s.plugin ?? 'workspace'})`);
      }
      await bot.close();
      return;
    }

    case 'tools': {
      const bot = createDoomBot({ workspaceDir });
      for (const t of bot.tools.list()) {
        console.log(`- ${t.name} [${t.scope}/${t.risk}] -> ${t.policyAction}: ${t.description}`);
      }
      await bot.close();
      return;
    }

    case 'memory': {
      const bot = createDoomBot({ workspaceDir });
      const query = positional.join(' ').trim();
      if (query) {
        for (const r of bot.memory.search(query, 10)) {
          console.log(`- (${r.score}) [${r.entry.tier}] ${r.entry.content}`);
        }
      } else {
        const stats = bot.memory.stats();
        console.log(`Memory stats: ${stats.total} total (${stats.longTerm} long-term, ${stats.daily} daily)`);
        for (const e of bot.memory.list().slice(-20)) {
          console.log(`- [${e.tier}] ${e.content}`);
        }
      }
      await bot.close();
      return;
    }

    case 'goal': {
      const objective = positional.join(' ').trim();
      if (!objective) {
        console.error('Error: missing objective. Example: doom-bot goal "Summarize workspace risks"');
        process.exitCode = 1;
        return;
      }
      const bot = createDoomBot({ workspaceDir });
      const res = await bot.goals.runGoal({ objective, sessionId });
      console.log(JSON.stringify(res, null, 2));
      await bot.close();
      return;
    }

    case 'tasks': {
      const bot = createDoomBot({ workspaceDir });
      for (const t of bot.tasks.list()) {
        console.log(`- [${t.status}] ${t.id} ${t.title} (attempts: ${t.attempts})`);
      }
      await bot.close();
      return;
    }

    case 'keys': {
      const bot = createDoomBot({ workspaceDir });
      const keys = bot.db.listApiKeys();
      if (!keys.length) {
        console.log('No encrypted API keys stored. Add one via Control UI Vault (doom-bot serve).');
      } else {
        for (const k of keys) {
          console.log(`- ${k.isActive ? '[ACTIVE] ' : ''}${k.label} (${k.provider}/${k.model}) ${k.keyHint}`);
        }
      }
      await bot.close();
      return;
    }

    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
