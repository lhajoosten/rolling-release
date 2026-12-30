import { readFileSync } from "node:fs";
import { pullRequestImpact } from "../src/domain/release/core.ts";

// Keep untrusted text out of annotations, workflow commands and Markdown.
const title = readFileSync(0, "utf8").replace(/\r?\n$/u, "");
const impact = pullRequestImpact(title);
if (impact === null) {
  console.error(
    "Expected type(scope): subject or type(scope)!: subject. Use a lowercase component and a nonempty single-line description.",
  );
  console.error("Examples: chore(ci): update workflow pins | fix(api): handle missing headers");
  process.exitCode = 1;
} else {
  console.log(`Release impact: ${impact}`);
}
