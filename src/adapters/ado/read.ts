export function azureRead(token: string): RequestInit {
  return {
    method: "GET",
    headers: { authorization: "Bearer " + token, accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  };
}
