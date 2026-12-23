---
name: workspace-digest
description: Summarize the current workspace structure, memory highlights, and active skills.
tags: [workspace, summary, status]
triggers:
  - digest
  - workspace status
  - what is in my workspace
  - summarize workspace
---
# Workspace Digest Skill

When asked for a workspace digest or status:
1. Call `fs_list` on `.` to inspect top-level files.
2. Call `memory_recall` with query `project` or the user's topic to surface relevant context.
3. Return a crisp summary with: Files, Recent Memory, and Active Capabilities.
