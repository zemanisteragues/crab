import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createCrab } from "./environment.mjs";
import { runTurn } from "./turn.mjs";

async function grant(crab, tool) {
  const config = JSON.parse(await readFile(crab.configPath, "utf8"));
  config.tools.alsoAllow = [tool];
  await writeFile(crab.configPath, JSON.stringify(config));
}

async function measureGateway({ runs, warmup, signal }, record) {
  const startup = [];
  for (let run = 0; run < runs; run++) {
    const crab = await createCrab({ signal, withModel: false });
    try {
      await grant(crab, "memory_get");
      const path = "memory/agenda.md";
      const note = "Restock the packing station on Monday.";
      await mkdir(join(crab.workspace, "memory"), { recursive: true });
      await writeFile(join(crab.workspace, path), note);
      const { startupMs } = await crab.start();
      startup.push(startupMs);
      if (run !== runs - 1) {
        continue;
      }
      record("gateway.start", startup);
      for (const tool of ["memory_get", "sessions_list"]) {
        const allowed = tool === "memory_get";
        const samples = [];
        const init = {
          method: "POST",
          headers: { Authorization: `Bearer ${crab.token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ tool, args: allowed ? { path } : {} }),
          redirect: "error",
        };
        for (let i = 0; i < runs + warmup; i++) {
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
          const before = performance.now();
          const response = await fetch(`${crab.url}/tools/invoke`, { ...init, signal: deadline });
          const body = await response.json();
          const elapsed = performance.now() - before;
          assert.equal(response.status, allowed ? 200 : 404);
          assert.equal(body.ok, allowed);
          if (allowed) {
            assert.equal(body.result.details.status, "ok");
            assert.ok(body.result.details.text === note, "Wrong agenda");
          } else {
            assert.equal(body.error.type, "not_found");
          }
          if (i >= warmup) {
            samples.push(elapsed);
          }
        }
        record(allowed ? "gateway.memoryRead" : "gateway.deniedTool", samples);
      }
    } finally {
      await crab.close();
    }
  }
}

const workflows = {
  chat: { modelCalls: 1, toolCalls: 0, reportedTokens: 100 },
  receipts: { modelCalls: 2, toolCalls: 32, reportedTokens: 200 },
  budgetStop: { modelCalls: 1, toolCalls: 1, reportedTokens: 100_000 },
};

async function measureBusiness({ runs, warmup, signal }, record) {
  const replies = [];
  const crab = await createCrab({ signal, replies });
  try {
    await grant(crab, "write");
    for (const [name, counts] of Object.entries(workflows)) {
      const samples = [];
      for (let i = 0; i < runs + warmup; i++) {
        const id = `${name}-${i}`;
        const answer = `Order ${i} is ready.`;
        const file = `${id}.txt`;
        const dir = join(crab.workspace, id);
        let prompt;
        if (name === "receipts") {
          await mkdir(dir);
          prompt = `Save all 32 receipts for order ${i}.`;
          const batch = Array.from({ length: 32 }, (_, j) => ({
            tool: "write",
            arguments: { path: `${id}/${j}.txt`, content: `Receipt ${i}-${j}` },
          }));
          replies.push({ batch }, answer);
        } else if (name === "budgetStop") {
          prompt = `Save a checkpoint for order ${i}.`;
          replies.push({
            tool: "write",
            arguments: { path: file, content: answer },
            tokens: 100_000,
          });
        } else {
          prompt = `Check order ${i}.`;
          replies.push(answer);
        }
        const start = performance.now();
        const { code, body } = await runTurn(crab, prompt, counts.modelCalls, { sessionId: id });
        const elapsed = performance.now() - start;
        assert.equal(body.meta.toolSummary?.calls ?? 0, counts.toolCalls);
        assert.equal(body.meta.toolSummary?.failures ?? 0, 0);
        assert.equal(body.meta.agentMeta.usage.total, counts.reportedTokens);
        if (name === "budgetStop") {
          assert.notEqual(code, 0);
          assert.equal(body.meta.error.code, "run_budget_exhausted");
          assert.ok(
            (await readFile(join(crab.workspace, file), "utf8")) === answer,
            "Lost checkpoint",
          );
        } else {
          assert.equal(code, 0);
          assert.ok(body.payloads[0].text === answer, "Unexpected order response");
        }
        if (name === "receipts") {
          assert.equal((await readdir(dir)).length, 32);
          for (let j = 0; j < 32; j++) {
            const saved = await readFile(join(dir, `${j}.txt`), "utf8");
            assert.ok(saved === `Receipt ${i}-${j}`, `Incorrect receipt ${j}`);
          }
        }
        if (i >= warmup) {
          samples.push(elapsed);
        }
      }
      record(`cli.${name}`, samples, counts);
    }
  } finally {
    await crab.close();
  }
}

async function measureUi(options, record) {
  const { measureChatUi } = await import("./benchmark-ui.mjs");
  const replies = [];
  const crab = await createCrab({ replies, signal: options.signal });
  try {
    await crab.start();
    const samples = await measureChatUi(crab, { ...options, replies });
    record("ui.chat", samples, { modelCalls: 1 });
  } finally {
    await crab.close();
  }
}

export const suites = { gateway: measureGateway, business: measureBusiness, ui: measureUi };
