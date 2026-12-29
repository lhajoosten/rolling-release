import { execFileSync } from "node:child_process";

const legacyDraftProducer = "ad5099e0f71f23de9371bf17f9ff12fc6487536a";
const legacyProducers = new Set([legacyDraftProducer, "5617b2937294fbc14115e480da5f0401fbe7cd4e"]);

export function isLegacyProducer(revision) {
  return legacyProducers.has(revision);
}

// Rebuild a previous review using the pin committed on its protected base.
// Never select or run a producer supplied by the proposal branch.
export function producerAt(root, source) {
  const show = (file) =>
    execFileSync("git", ["show", source + ":.source/workflows/" + file + ".ts"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  let workflow;
  try {
    workflow = show("rolling-release");
  } catch {
    if (!show("rolling-release-draft").includes("const producer = '" + legacyDraftProducer + "'"))
      throw Error("Unknown legacy release planner");
    return legacyDraftProducer;
  }
  const pin = /src:lhajoosten\/rolling-release@([a-f0-9]{40})\/\.source\/rolling-release\.ts/.exec(
    workflow,
  );
  if (!pin) throw Error("Missing Rolling Release workflow pin");
  return pin[1];
}
