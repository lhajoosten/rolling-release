import { parseReleaseConfig, type ReleaseConfig } from "../../domain/config/release-config.ts";
import type { BlockerCode } from "../../domain/doctor/model.ts";
import type { WorkspacePort } from "../../ports/doctor.ts";

export interface ConfigCollection {
  readonly config: ReleaseConfig;
  readonly blockers: readonly BlockerCode[];
}

export async function collectConfig(workspace: WorkspacePort): Promise<ConfigCollection> {
  const contents = await workspace.readConfig();
  try {
    return { config: parseReleaseConfig(contents), blockers: [] };
  } catch {
    return { config: { autoCorrectPrTitle: true }, blockers: ["CONFIG_INVALID"] };
  }
}
