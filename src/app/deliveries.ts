import { DatabaseSync } from "node:sqlite";
import { object, repoName, sha } from "../controller/remote.ts";
import { positiveId, type Merge } from "./webhook.ts";

export class Deliveries {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK (state IN ('pending', 'failed', 'done'))
      ) STRICT;
    `);
  }

  save(id: string, merge: Merge) {
    this.#db
      .prepare(`
      INSERT INTO deliveries (id, payload, state) VALUES (?, ?, 'pending')
      ON CONFLICT(payload) DO UPDATE SET state = 'pending'
      WHERE deliveries.state = 'failed' AND deliveries.id = excluded.id
    `)
      .run(id, JSON.stringify(merge));
  }

  next() {
    const row = this.#db
      .prepare("SELECT id, payload FROM deliveries WHERE state = 'pending' ORDER BY rowid LIMIT 1")
      .get();
    if (!row) return null;
    if (typeof row.id !== "string" || typeof row.payload !== "string") {
      throw new Error("Invalid stored webhook delivery.");
    }
    const data = object(JSON.parse(row.payload));
    const merge: Merge = {
      repository: repoName(data.repository),
      repositoryId: positiveId(data.repositoryId),
      installationId: positiveId(data.installationId),
      pullNumber: positiveId(data.pullNumber),
      landing: sha(data.landing),
    };
    return { id: row.id, merge };
  }

  finish(id: string, state: "failed" | "done") {
    this.#db.prepare("UPDATE deliveries SET state = ? WHERE id = ?").run(state, id);
  }

  close() {
    this.#db.close();
  }
}
