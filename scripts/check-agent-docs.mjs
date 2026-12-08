//
// CLAUDE.md and AGENTS.md are the same guidance for different agents and
// must stay identical. Part of `pnpm run check`.

import { readFileSync } from "node:fs";

if (readFileSync("CLAUDE.md", "utf8") !== readFileSync("AGENTS.md", "utf8")) {
  console.error(
    "\n✖ CLAUDE.md and AGENTS.md differ. Make the same change in both " +
      "(see the diff with: diff CLAUDE.md AGENTS.md).\n",
  );
  process.exit(1);
}
