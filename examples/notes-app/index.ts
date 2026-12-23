import { z } from 'zod';
import {
  createDoomBot,
  definePlugin,
  defineRoute,
  defineTool,
  type DoomPlugin,
} from '../../dist/index.js';

interface Note {
  id: number;
  title: string;
  body: string;
  createdAt: string;
}

/**
 * Reference example showing how ANY application can plug into Doom Bot
 * for free — adding domain tools, a workflow skill, and a REST route
 * in ~50 lines without modifying the harness itself.
 */
export function createNotesAppPlugin(): DoomPlugin {
  const notes: Note[] = [];
  let nextId = 1;

  return definePlugin({
    name: 'notes-app',
    version: '0.1.0',
    description: 'Example pluggable app providing note CRUD tools and REST endpoints.',
    tools: [
      defineTool({
        name: 'notes_add',
        description: 'Create a new note in the connected Notes app.',
        scope: 'external',
        risk: 'low',
        inputSchema: z.object({
          title: z.string().min(1),
          body: z.string().min(1),
        }),
        execute: ({ title, body }) => {
          const note: Note = { id: nextId++, title, body, createdAt: new Date().toISOString() };
          notes.push(note);
          return { ok: true, note };
        },
      }),
      defineTool({
        name: 'notes_list',
        description: 'List all notes stored in the connected Notes app.',
        scope: 'external',
        risk: 'low',
        inputSchema: z.object({}),
        execute: () => ({ ok: true, count: notes.length, notes }),
      }),
    ],
    skills: [
      {
        name: 'notes-workflow',
        description: 'Capture and review user notes using the Notes app plugin.',
        tags: ['notes', 'tasks', 'capture'],
        triggers: ['take a note', 'add note', 'list notes'],
        instructions: 'Use `notes_add` to save notes and `notes_list` to show saved notes.',
      },
    ],
    routes: [
      defineRoute({
        method: 'GET',
        path: '/plugins/notes',
        handler: (_req, res) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ notes }));
        },
      }),
    ],
  });
}

// Run standalone when invoked directly: `npm run demo:notes`
if (import.meta.url === `file://${process.argv[1]}`) {
  const bot = createDoomBot({ name: 'Doom Bot + Notes App' });
  await bot.use(createNotesAppPlugin());

  await bot.tools.executeDirect(
    'notes_add',
    { title: 'Welcome', body: 'Your app plugged straight into Doom Bot!' },
    { sessionId: 'demo', workspaceDir: bot.config.workspaceDir, callSource: 'plugin' },
  );

  const gw = await bot.startGateway();
  console.log(`Notes App plugged into Doom Bot! Open ${gw.url} or GET ${gw.url}/plugins/notes`);
}
