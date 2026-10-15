// Integration test: the client against a real Zeitify backend (built from ../backend with Go,
// or taken from $ZEITIFY_BIN). Skipped when neither is available.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, ZeitifyError } from "../src/lib/client";

// Temporary directories this test creates; removed in afterAll.
const tempDirs: string[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

function findBinary(): string | null {
  if (process.env.ZEITIFY_BIN) return process.env.ZEITIFY_BIN;
  try {
    const out = join(tempDir("zeitify-bin-"), "zeitify");
    execFileSync("go", ["build", "-o", out, "."], { cwd: resolve(__dirname, "../../backend"), stdio: "ignore" });
    return out;
  } catch {
    // No Go: the suite is skipped, so afterAll won't run; clean up here.
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    return null;
  }
}

const freePort = () =>
  new Promise<number>((res) => {
    const srv = createServer();
    srv.listen(0, () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => res(port));
    });
  });

const bin = findBinary();
let server: ChildProcess | undefined;
let baseUrl = "";

describe.skipIf(!bin)("client against a real backend", () => {
  beforeAll(async () => {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}/`; // trailing slash on purpose: the client normalizes it
    const db = join(tempDir("zeitify-db-"), "z.db");
    server = spawn(bin!, ["-addr", `127.0.0.1:${port}`, "-db", db, "-static", "/nonexistent"], { stdio: "ignore" });
    for (let i = 0; i < 100; i++) {
      try {
        await fetch(`${baseUrl}api/categories`);
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    throw new Error("backend did not start");
  }, 120_000);

  afterAll(() => {
    server?.kill("SIGTERM");
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips timer, notes, search and entries", async () => {
    const c = createClient({ baseUrl, timeZone: "Europe/Berlin", username: "u", password: "p" });
    expect(c.url("#projects?task=1")).toBe(`${baseUrl}#projects?task=1`);

    const cat = await (
      await fetch(`${baseUrl}api/categories`, { method: "POST", body: JSON.stringify({ name: "Clients" }) })
    ).json();
    const proj = await (
      await fetch(`${baseUrl}api/projects`, {
        method: "POST",
        body: JSON.stringify({ name: "Web", color: "#123456", category_id: cat.id }),
      })
    ).json();
    const design = await c.createTask(proj.id, "Design");
    expect(design.name).toBe("Design");

    expect((await c.timer()).running).toBe(false);
    const started = await c.startTimer(design.id, "Größenänderung");
    expect(started.running && started.note === "Größenänderung").toBe(true);
    expect((await c.setTimerNote("Größenänderung der Übersicht")).note).toBe("Größenänderung der Übersicht");
    const { entry } = await c.stopTimer();
    expect(entry?.note).toBe("Größenänderung der Übersicht");
    expect((await c.stopTimer()).entry).toBeNull();

    // Note search (server side): substring in a compound word, diacritics folded.
    const notes = await c.searchNotes("anderung UBERSICHT");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ task_id: design.id, count: 1, entry_ids: [entry!.id] });
    // A task-name query finds no entries.
    expect(await c.searchNotes("Design")).toHaveLength(0);

    // Entries: create, read, update, delete.
    const created = await c.createEntry({ task_id: design.id, start: 1000, end: 4600, duration: 60, note: "x" });
    expect((await c.entry(created.id)).note).toBe("x");
    expect((await c.updateEntry(created.id, { ...created, note: "y" })).note).toBe("y");
    await c.deleteEntry(created.id);
    await expect(c.entry(created.id)).rejects.toMatchObject({ status: 404 });

    // Archive through the client (PUT sends the whole object).
    const [cats, projects, tasks] = await Promise.all([c.categories(), c.projects(), c.tasks()]);
    expect(cats[0].name).toBe("Clients");
    const archived = await c.updateProject(projects[0], { archived: true });
    expect(archived.archived && archived.name === "Web").toBe(true);
    expect((await c.tasks()).every((t) => t.effectively_archived)).toBe(true);
    await expect(c.startTimer(tasks[0].id)).rejects.toThrow(/archived/);
  });

  it("reports an unreachable server", async () => {
    const c = createClient({ baseUrl: "http://127.0.0.1:1" });
    const err = await c.timer().catch((e) => e);
    expect(err).toBeInstanceOf(ZeitifyError);
    expect(err.unreachable).toBe(true);
    expect(err.message).toMatch(/Can't reach Zeitify at http:\/\/127\.0\.0\.1:1/);
  });
});
