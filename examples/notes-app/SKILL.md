---
name: notes-workflow
description: Capture and review user notes using the plugged-in Notes application.
tags: [notes, tasks, capture]
triggers:
  - take a note
  - add note
  - list notes
---
# Notes Workflow Skill

When the user asks to save or inspect notes:
1. Call `notes_add` with a concise `title` and `body`.
2. Call `notes_list` to verify or summarize current notes.
3. Confirm the saved note ID clearly.
