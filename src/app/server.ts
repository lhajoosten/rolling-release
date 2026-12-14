import { createPrivateKey } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute } from "node:path";
import { sha } from "../controller/remote.ts";
import { InstallationAuth } from "./authentication.ts";
import { Deliveries } from "./deliveries.ts";
import { runMerge } from "./runner.ts";
import { matchesSignature, mergedPull, positiveId } from "./webhook.ts";
import type { Merge } from "./webhook.ts";

const webhookPath = "/github/webhook";
const maxPayloadSize = 1024 * 1024;

interface WebhookOptions {
  secret: string;
  allow: ReadonlySet<number>;
  accept: (id: string, merge: Merge) => void;
}

export function acceptWebhook(
  payload: Buffer,
  headers: IncomingMessage["headers"],
  options: WebhookOptions,
): number {
  const signature = headers["x-hub-signature-256"];
  if (typeof signature !== "string" || !matchesSignature(payload, options.secret, signature)) {
    return 401;
  }
  if (headers["x-github-event"] !== "pull_request") return 204;

  const id = headers["x-github-delivery"];
  if (typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(id)) {
    return 400;
  }
  let merge: Merge | null;
  try {
    merge = mergedPull(JSON.parse(payload.toString("utf8")));
  } catch {
    return 400;
  }
  if (!merge || !options.allow.has(merge.repositoryId)) return 204;
  options.accept(id.toLowerCase(), merge);
  return 202;
}

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    const chunk: unknown = part;
    if (!Buffer.isBuffer(chunk)) throw new Error("Expected raw webhook bytes.");
    length += chunk.length;
    if (length > maxPayloadSize) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

async function serve(req: IncomingMessage, res: ServerResponse, options: WebhookOptions) {
  if (req.method !== "POST" || req.url !== webhookPath) {
    res.writeHead(404).end();
    return;
  }
  const payload = await body(req);
  if (!payload) {
    res.writeHead(413, { Connection: "close" }).end();
    return;
  }
  res.writeHead(acceptWebhook(payload, req.headers, options)).end();
}

function worker(deliveries: Deliveries, processMerge: (merge: Merge) => Promise<void>) {
  let active = false;
  async function drain() {
    try {
      for (let delivery = deliveries.next(); delivery; delivery = deliveries.next()) {
        try {
          await processMerge(delivery.merge);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Release operation failed.";
          console.error(JSON.stringify({ delivery: delivery.id, status: "failed", message }));
          deliveries.finish(delivery.id, "failed");
          continue;
        }
        deliveries.finish(delivery.id, "done");
        console.log(JSON.stringify({ delivery: delivery.id, status: "done" }));
      }
    } finally {
      active = false;
    }
  }
  return () => {
    if (active) return;
    active = true;
    setImmediate(
      () =>
        void drain().catch(() => {
          console.error("Could not process the persistent webhook queue.");
          process.exit(1);
        }),
    );
  };
}

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

function settings() {
  const secret = required("RELEASE_APP_WEBHOOK_SECRET");
  const appId = required("RELEASE_APP_ID");
  const key = createPrivateKey(required("RELEASE_APP_PRIVATE_KEY"));
  const bot = required("ROLLING_RELEASE_BOT");
  const producer = sha(required("RELEASE_APP_PRODUCER_SHA"));
  const catalog = required("RELEASE_APP_PRODUCERS");
  const db = required("RELEASE_APP_DB");
  const port = Number(process.env.PORT ?? "8080");
  if (!/^[1-9][0-9]*$/u.test(appId) || key.asymmetricKeyType !== "rsa") {
    throw new Error("An App ID and an RSA App private key are required.");
  }
  if (!/^[\w-]+\[bot\]$/u.test(bot) || !isAbsolute(catalog) || !isAbsolute(db)) {
    throw new Error("Configure an App bot login and absolute producer catalog and database paths.");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid webhook port.");
  const allow = new Set(
    required("RELEASE_APP_REPOSITORY_IDS")
      .split(",")
      .map((id) => positiveId(Number(id))),
  );
  return {
    secret,
    allow,
    db,
    port,
    runner: { auth: new InstallationAuth(appId, key), bot, producer, catalog },
  };
}

function main() {
  const { secret, allow, db, port, runner } = settings();
  const deliveries = new Deliveries(db);
  const wakeWorker = worker(deliveries, (merge) => {
    if (!allow.has(merge.repositoryId))
      throw new Error("Delivery repository is no longer enabled.");
    return runMerge(merge, runner);
  });
  const options = {
    secret,
    allow,
    accept(id: string, merge: Merge) {
      deliveries.save(id, merge);
      wakeWorker();
    },
  };
  createServer({ headersTimeout: 5_000, requestTimeout: 8_000 }, (req, res) => {
    void serve(req, res, options).catch(() => {
      console.error("Could not accept the webhook delivery.");
      res.writeHead(503).end();
    });
  }).listen(port);
  wakeWorker();
}

if (import.meta.main) main();
