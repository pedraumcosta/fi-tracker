@AGENTS.md

## Claude Code

- Area rules load by themselves when you work under `src/`, `tests/e2e/` or `services/budgets/`
  (each has a `CLAUDE.md` that imports its `AGENTS.md`).
- Hooks in `.claude/settings.json` run the scripts in `scripts/agent-hooks/`: they refuse edits to
  generated files and a few commands that are always wrong here, and lint each file you edit.
  When a hook stops you, do what its message says; do not work around it.
- Before you report a change as done, have the `reviewer` subagent review the diff. Give it the
  scope and the intent only, not what you suspect.
