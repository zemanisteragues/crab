# Crab 🦀

Crab is a local-first fork of [OpenClaw](https://github.com/openclaw/openclaw/tree/74d19216dfcd19ee0db46604ce0c00db88a77da7). Start with conversation. Grant the assistant more access only when a task needs it.

**Development build.** Use a separate OS account or a disposable VM with test credentials while evaluating it. A profile separates application state. It cannot isolate processes running as the same OS user.

## Run from source

Use Node 24.24.0 from `.nvmrc` and pnpm 12.15.0. From the repository root, build the runtime and run the isolated smoke test.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build:runtime
pnpm test:crab
pnpm crab --help
```

This build skips dependency lifecycle scripts. Optional native integrations that need install-time setup may require additional review and configuration.

The smoke test uses a temporary home, a random gateway token and a local port. It skips provider, channel and service setup, checks the generated config and audit, starts a gateway, verifies access decisions, then stops it.

For a local session on macOS or Linux, supply a dedicated token in the environment. This example creates a temporary token for the current shell. Use a secret manager to supply the same value across restarts when you need persistent access. Supply provider keys through their supported environment variables or an external secret provider.

```sh
export OPENCLAW_GATEWAY_TOKEN="$(openssl rand -hex 32)"
pnpm crab onboard --no-install-daemon --skip-channels --skip-skills
pnpm crab security audit
pnpm crab secrets audit --check
pnpm crab gateway run
```

Choose the environment reference when prompted for the gateway token. Use the address printed at startup. The default Crab profile uses port 43203. Run `pnpm crab help` for the inherited command list. In this checkout `node crab.mjs` and `pnpm start` also invoke Crab.

Crab uses `~/.openclaw-crab/openclaw.json` and a workspace under that directory. The launcher ignores inherited state, config, workspace and port overrides and rejects profile switching. It still inherits provider credentials and other environment variables. Use a clean shell. Leave an existing OpenClaw installation and its credentials in their own profile.

## Test locally with Node.js

After `pnpm build:runtime`, use the commands below from the repository root. Browser runs use Playwright and Chrome or Chromium. Set `CHROME_BIN` to the browser executable if automatic detection fails. The Node suite runs independently of Cargo and ChromeDriver.

| Command                                  | What it does                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------- |
| `pnpm crab:lab`                          | Opens the testing dashboard with suite controls, charts and run history.    |
| `pnpm test:crab:lab`                     | Checks the dashboard, its HTTP API and the local test runner.               |
| `pnpm crab:test-env`                     | Opens a separate browser window signed in to a disposable Crab gateway.     |
| `pnpm crab:test-env --check`             | Sends one chat message in headless Chrome, checks the reply and exits.      |
| `pnpm test:crab:node`                    | Runs the smoke, integration, business and UI tests with Node's test runner. |
| `pnpm test:crab:business`                | Runs the business workflows without a browser.                              |
| `pnpm test:crab:openclaw --maxWorkers=1` | Runs a selection of the inherited Vitest suites against Crab.               |

You can also launch the interactive environment directly with `node scripts/crab-test-env.mjs`. Type a message to test the chat UI. The local model always sends a fixed acknowledgment. Close the test tab or press Ctrl+C to stop the gateway and delete its temporary profile. Use synthetic data only.

For a single area, run `node --test test/crab/business/workspace.mjs` or `node --test test/crab/ui.mjs`. To run a single scenario, use a name filter such as `node --test --test-name-pattern="32 receipts" test/crab/business/limits.mjs`.

The [Node fixture](test/crab/environment.mjs) creates a fresh workspace, loopback ports and a random token. It starts Crab with a limited environment and skips provider login, channels and daemon installation. The [business tests](test/crab/business) check conversation history, file contents, permission changes, rejected credentials and spending limits. A scripted local model can use real tool results to construct the next reply. The tests verify Crab's behavior without paid calls and do not measure live model quality.

The [OpenClaw test selection](scripts/crab-openclaw-tests.mjs) includes the agent core unit tests and focused suites for the gateway, permissions, workspace operations, skills, audits and retries. Some fixtures explicitly grant the access required by the original scenario under Crab's stricter defaults. The repository's Vitest runner may download its pinned runtime or refresh build outputs on the first run. Run it separately from the Node tests. To check another inherited file, use a command such as `pnpm test src/gateway/auth.test.ts --maxWorkers=1`.

## Crab Test Lab

After the runtime build, run `pnpm crab:lab` to open the dashboard in a temporary Chromium window. To use your own browser, run `pnpm crab:lab --no-open` and open the private link printed in the terminal. Anyone with the link on this machine can launch the listed jobs. Keep it private. The dashboard listens on loopback and runs independently of the chat gateway.

- **Test suites** runs individual checks or the 23-test Crab suite. Benchmark checks and the selected OpenClaw regression tests have their own Run buttons. A dashboard runs one job at a time. Open its details to see progress, cancel or rerun it.
- **Benchmarks** offers 1, 5 or 20 samples per workload. Choose a workload to chart individual samples. Reports with at least five samples are compared with the previous matching report. A 20% increase in median or p95 latency gets a regression label.
- **Run history** lets you filter failures and regressions, reopen a chart or inspect up to 120 recent diagnostic lines. **Save JSON** exports to `.artifacts/crab/lab/exports/` in the launcher window. When using your own browser, downloads use that browser's settings.

The dashboard keeps up to 30 entries. At launch it reads `.artifacts/crab/lab/history.json` and imports compatible benchmark JSON files directly under `.artifacts/crab/`. The **Imported** label distinguishes saved reports from jobs launched in the dashboard. To stop the dashboard and its current job, close the launcher tab or press Ctrl+C. With `--no-open`, use Ctrl+C.

## Benchmark Crab

Build the current checkout with `pnpm build:runtime`. Run benchmarks on an idle host, separately from builds and tests. The default suite uses Chrome or Chromium for chat. Select `--suite gateway`, `--suite business` or `--suite ui` for a shorter run.

```sh
pnpm bench:crab --output .artifacts/crab/baseline.json
pnpm bench:crab --baseline .artifacts/crab/baseline.json --output .artifacts/crab/candidate.json
pnpm test:crab:bench
```

Each run uses disposable profiles, loopback connections and a scripted model. Five samples per workload are measured serially. Gateway startup times a fresh process and profile from launch until the readiness probe succeeds, excluding onboarding. Other workloads discard one initial round. The gateway handles an authorized memory read and a denied tool request over HTTP. Each local CLI turn starts a new process and session. The browser measures a message through its visible reply in an already connected chat.

Each workflow must produce its expected result. In particular, the receipt batch must write all 32 files in two model requests, and the 100,000-token stop must save its checkpoint without an extra request. The report includes raw milliseconds, work counts, build information and host load. Use `--json` for machine-readable output. The timings include local processing and exclude commercial provider latency.

Use the same machine, suite, Node version, runs and warmups for comparisons. A median increase of 20% or more fails the comparison. With `--runs 20` or more, the same rule applies to p95. Alternate baseline and candidate runs before attributing a change to code. For the inherited component benchmarks, use `pnpm perf:redaction` and `pnpm perf:write-diff`.

### Initial local baseline

The default run on an Apple M4 with macOS and Node 24.24.0 measured the runtime built from `88748409b`. Each row covers five samples. Startup includes a readiness poll every 250 ms. These numbers are machine-specific.

| Workflow                                       | Median (ms) |  Range (ms) |
| ---------------------------------------------- | ----------: | ----------: |
| Start a fresh gateway                          |       5,074 | 5,069–5,104 |
| Read an authorized memory note                 |          23 |       16–24 |
| Reject an ungranted tool                       |          23 |       14–84 |
| Answer a local CLI request                     |       4,287 | 4,268–4,308 |
| Save 32 receipts via the CLI                   |       4,744 | 4,735–4,777 |
| Save a checkpoint and stop at the token budget |       4,350 | 4,335–4,385 |
| Display a reply in browser chat                |         250 |     246–283 |

Two separate runs of `pnpm bench:crab --suite ui --runs 20` on the same build measured browser chat p95 of 299 ms and 287 ms.

## Run the Rust acceptance tests

Build the current checkout with `pnpm build:runtime` before testing. The [Rust suite](crates/crab-acceptance) runs the built Crab application through its CLI, HTTP gateway and browser UI. It requires Rust 1.93 or later. For the UI tests, install Chrome or Chromium and a matching ChromeDriver on `PATH`. You can also set `CHROMEDRIVER` and `CHROME_BIN` to absolute executable paths.

```sh
cargo test --manifest-path crates/Cargo.toml -p crab-acceptance --locked -- --test-threads=1
```

To run one suite, insert `--test integration`, `--test business` or `--test ui` before the standalone `--`. Only the UI suite starts a browser.

- **Integration** checks gateway authentication, tool grants across restarts, workspace boundaries and rejection of unsafe settings.
- **Business** checks the assistant's actual requests and file effects, including credential masking, skill approval, denied writes and the model, token, repeat and batch limits.
- **UI** checks login recovery at phone width, saving settings on desktop and sending a chat message through the gateway. It verifies the conversation after refresh and in a new browser after a gateway restart.

Each test uses a temporary home and a fresh gateway token. A local HTTP server streams scripted model replies and counts requests. The suite needs no provider account and does not evaluate live model quality or delivery to external channels.

## What changes

| Area                      | Crab behavior                                                                                                                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Assistant tools           | The default `minimal` profile allows only `ask_user` when the host supports it. Shell, file access, browser control, message tools and delegation require a grant.                                                                                        |
| Files and elevated access | Filesystem tools default to workspace-only access. Elevated execution requires explicit enablement and the upstream sender checks. Shell access can bypass filesystem tool restrictions.                                                                  |
| Gateway                   | Loopback is the default even in containers. Startup and reload reject disabled authentication, wildcard browser origins, Host-header origin fallback and disabled device authentication. Explicit network binds still require appropriate authentication. |
| Background activity       | Local setup defaults browser control, scheduled jobs, mDNS discovery and update checks to off. The Crab launcher also disables automatic updates and host execution for scheduled jobs.                                                                   |
| Credentials               | CLI onboarding defaults to SecretRefs. Recognized secrets are masked before bootstrap files such as `MEMORY.md` and `SOUL.md` are trimmed and cached for prompts. Source files stay unchanged.                                                            |
| Memory                    | Session excerpts on reset and automatic memory writes before compaction require opt-in. Ordinary chat history may still be stored locally.                                                                                                                |
| Extensions                | Automatically discovered workspace plugins are blocked. Other external plugins and skills require explicit approval. Configured skill environment overrides require approval too.                                                                         |
| Execution                 | The built-in runtime is the default. It enforces run limits even when tool arguments change. Explicitly configured runtimes can have their own behavior.                                                                                                  |

## Limits and recovery

The built-in agent permits **12 model requests** and **32 tool calls** per run. It rejects an entire batch if it would exceed the remaining calls. The repeat guard stops the sixth consecutive identical eligible tool call. Recovery allows four counted attempts and twelve total attempts including progress continuations.

When cumulative provider-reported usage reaches **100,000 tokens**, including cache tokens, the loop declines another request. A single response can exceed that threshold. Missing usage, fresh runs, subagents, native runtimes and provider-internal retries can incur additional cost. Set an independent account spending limit where your provider supports one.

When a run stops with `run_budget_exhausted` or `tool_repeat_limit`, inspect its completed actions before restarting. A stop preserves previous side effects. See [loop limits](docs/tools/loop-detection.md) and [retry behavior](docs/concepts/retry.md).

## Grant access deliberately

To add workspace reads while retaining the minimal profile, merge the following into the profile config. Review existing per-agent settings and run the security audit after changes.

```json
{
  "tools": {
    "profile": "minimal",
    "alsoAllow": ["read"],
    "fs": { "workspaceOnly": true }
  }
}
```

- Explicit profiles and allowlists can expand access. Granting shell or plugin access can let code run with your OS permissions. Normal replies on connected channels and operator-issued CLI commands are separate from assistant tool permissions.
- Review third-party code before installation. Enable a trusted external plugin by ID in `plugins.allow` or `plugins.entries.<id>.enabled`. An existing allowlist still applies. For a reviewed local plugin, configure its path under `plugins.load.paths` as well. Workspace auto-discovery alone never grants access.
- For an external skill, set `skills.entries.<name>.enabled` to `true`. If its declared key differs, approve that key too. Approvals trust names. Keep approved directories under your control and review updates. Bundled skill names take precedence over external copies.
- To re-enable session excerpts, use `hooks.internal.entries.session-memory.enabled`. Pre-compaction memory writes require `agents.defaults.compaction.memoryFlush.enabled`. Workspace and managed hooks need explicit approval. Treat any untrusted text as a possible prompt-injection source.
- `cron.enabled` controls scheduled jobs. Check existing jobs and destinations before enabling them. Keep the gateway on loopback unless you have reviewed your network, proxy and authentication settings.

## Security boundaries and upstream changes

This fork has no independent security certification. The changes reduce exposure. They cannot eliminate prompt injection, guarantee model behavior or remediate every upstream advisory. The built-in SQLite secret store is **unencrypted at rest**. A store reference keeps the value out of JSON while the database still contains it. Prefer external references for sensitive deployments. Existing keys, logs, transcripts and memory files are not migrated or scrubbed.

The internal package name, protocol, environment variable names and many UI labels still use OpenClaw for compatibility. Follow this README for Crab defaults. The [original README](UPSTREAM-README.md) and many inherited docs describe upstream. Upstream installers and self-updates can replace this fork. Review upstream fixes and rebuild from source. Review inherited CI and release workflows before enabling them in a hosted repository.

Based on OpenClaw 2026.12.16 at `74d19216dfcd19ee0db46604ce0c00db88a77da7`. The [MIT license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md) are retained.
