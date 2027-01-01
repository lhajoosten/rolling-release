const zeroObjectId = "0".repeat(40);
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const tagPattern = /^refs[/]tags[/]v(?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)$/u;
export interface AzureRefClaimInput {
  readonly organization: string;
  readonly projectId: string;
  readonly repositoryId: string;
  readonly expectedPrincipalId: string;
  readonly authenticatedPrincipalId: string;
  readonly ref: string;
  readonly targetObjectId: string;
}

export interface AzureRefScope {
  readonly url: string;
  readonly ref: string;
}

export interface AzureRefUpdateRequest extends AzureRefScope {
  readonly body: readonly {
    readonly name: string;
    readonly oldObjectId: string;
    readonly newObjectId: string;
  }[];
}

export interface AzureRefClaimPort {
  observe(request: AzureRefScope): Promise<string | null>;
  update(request: AzureRefUpdateRequest): Promise<"succeeded" | "stale" | "denied">;
}

export type AzureRefClaimResult =
  | { readonly status: "created" }
  | { readonly status: "existing" }
  | { readonly status: "conflict" }
  | { readonly status: "denied" }
  | { readonly status: "unverified" };

function request(input: AzureRefClaimInput): AzureRefUpdateRequest {
  if (
    !/^[a-z0-9][a-z0-9-]*$/u.test(input.organization) ||
    !uuidPattern.test(input.projectId) ||
    !uuidPattern.test(input.repositoryId) ||
    !uuidPattern.test(input.expectedPrincipalId) ||
    !uuidPattern.test(input.authenticatedPrincipalId) ||
    !tagPattern.test(input.ref) ||
    !/^[a-f0-9]{40}$/u.test(input.targetObjectId) ||
    input.targetObjectId === zeroObjectId
  )
    throw new Error("Invalid Azure tag claim scope");

  const url =
    "https://dev.azure.com/" +
    input.organization +
    "/" +
    input.projectId +
    "/_apis/git/repositories/" +
    input.repositoryId +
    "/refs?api-version=7.1";
  return {
    url,
    ref: input.ref,
    body: [{ name: input.ref, oldObjectId: zeroObjectId, newObjectId: input.targetObjectId }],
  };
}

/** Test harness for Azure's create-only ref claim; never retries a write. */
export async function claimAzureTag(
  input: AzureRefClaimInput,
  port: AzureRefClaimPort,
): Promise<AzureRefClaimResult> {
  let update: AzureRefUpdateRequest;
  try {
    update = request(input);
  } catch {
    return { status: "denied" };
  }
  if (input.authenticatedPrincipalId !== input.expectedPrincipalId) return { status: "denied" };

  const scope: AzureRefScope = { url: update.url, ref: update.ref };
  let current: string | null;
  try {
    current = await port.observe(scope);
  } catch {
    return { status: "unverified" };
  }
  if (current === input.targetObjectId) return { status: "existing" };
  if (current !== null) return { status: "conflict" };

  let result: "succeeded" | "stale" | "denied" | "lost";
  try {
    result = await port.update(update);
  } catch {
    result = "lost";
  }

  try {
    current = await port.observe(scope);
  } catch {
    return { status: "unverified" };
  }
  if (current === input.targetObjectId)
    return { status: result === "succeeded" ? "created" : "existing" };
  if (current !== null) return { status: "conflict" };
  if (result === "denied") return { status: "denied" };
  return result === "stale" ? { status: "conflict" } : { status: "unverified" };
}
