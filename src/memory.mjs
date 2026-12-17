import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Bm25MemoryBackend } from "@future-agi/omega-memory";

/**
 * Persistent BM25 memory store backed by @future-agi/omega-memory and saved to disk
 * so lessons learned across Night Shift runs survive process restarts.
 */
export class PersistentNightShiftMemory {
  constructor(stateDir) {
    this.stateDir = stateDir;
    this.filePath = join(stateDir, "memory.json");
    this.backend = new Bm25MemoryBackend();
    this.records = [];
    this.hydrated = false;
  }

  async ready() {
    if (this.hydrated) return;
    this.hydrated = true;
    if (!existsSync(this.filePath)) return;
    const raw = readFileSync(this.filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (item?.content) {
        this.records.push(item);
        await this.backend.store(item);
      }
    }
  }

  #flush() {
    mkdirSync(this.stateDir, { recursive: true });
    const tempPath = `${this.filePath}.tmp`;
    writeFileSync(tempPath, JSON.stringify(this.records, null, 2), "utf8");
    renameSync(tempPath, this.filePath);
  }

  async remember({ id, content, tags = [], importance = 0.7, metadata = {} }) {
    await this.ready();
    const entry = {
      id: id || `mem-${Date.now()}-${this.records.length + 1}`,
      content,
      tags,
      importance,
      createdAt: new Date().toISOString(),
      metadata
    };
    this.records.push(entry);
    await this.backend.store(entry);
    this.#flush();
    return entry;
  }

  async recall(query, limit = 5) {
    await this.ready();
    if (this.records.length === 0) return [];
    return this.backend.retrieve(query, limit);
  }

  count() {
    return this.records.length;
  }
}
