export const issuer = "https://token.actions.githubusercontent.com";
export const githubApi = "https://api.github.com";
export const tokenPath = "/v1/token/";

export function brokerOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.href !== url.origin + "/") {
    throw new Error("The token broker must be configured as an HTTPS origin.");
  }
  return url.origin;
}

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected an object.");
  }
  return Object.fromEntries(Object.entries(value));
}

export function installationToken(value: unknown): string {
  const token = record(value).token;
  if (typeof token !== "string" || !/^ghs_[A-Za-z0-9._-]{20,8192}$/.test(token)) {
    throw new Error("Invalid GitHub App installation token response.");
  }
  return token;
}
