---
summary: "How the tool repeat guard stops identical tool-call loops"
title: "Tool-loop detection"
read_when:
  - A user reports agents getting stuck repeating tool calls
  - You need to control repetitive-call protection
  - You are editing agent tool/runtime policies
  - You see a `tool_repeat_limit` stop
---

Crab limits how much work the built-in agent can do in one run. A separate
repeat guard catches identical tool calls earlier and is on by default.

## Run limits

- The built-in loop allows 12 model requests and 32 tool calls. It blocks an
  entire batch before execution if the batch would exceed the remaining calls.
  Varying arguments, repeatable tools and disabling the repeat guard leave these
  limits in place.
- Once providers report at least 100,000 cumulative tokens, including cache
  tokens, the loop declines another model request. The last request can cross
  that threshold. If usage is missing, the request and tool limits still apply.
- A `run_budget_exhausted` error ends the loop. Review completed actions before
  starting a new run. [Retry limits](/concepts/retry#model-providers) also apply.

Separate runs, subagents, native runtimes and provider-internal retries can
incur additional costs. Set spending limits with your provider where available.

<a id="repeated-tool-errors" />

## How it works

The guard compares each tool call with the call before it. It matches the tool
name and the arguments the model supplied, ignoring key order. It doesn't compare
results, so repeated calls count the same whether they succeed or fail.

For the embedded agent's built-in shell `exec` tool, changing only the display
`title` or an otherwise unused `description` string doesn't reset the count.
This also applies to the shell arguments in a standard nested Tool Search call;
the dispatcher's own arguments still count. If a before-tool hook, session
extension, or trusted policy can use either label to decide what runs, the guard
compares all arguments. This exception doesn't change what `exec` runs or how the
guard compares other tools.

- On the **third consecutive identical call**, the tool runs. Crab adds a note
  to its result that names the tool and tells the model to change its approach.
- On the **sixth consecutive identical call**, Crab blocks matching calls in
  the batch. If all are blocked, the turn ends with `tool_repeat_limit`. Review
  the prior results before sending a new message to continue.

A different call resets the count. New user input also resets it.

A call to an unavailable tool counts by name only, so a model that keeps trying
a missing tool with changing arguments still reaches the note and the stop.

### Tools that repeat by design

Some tools poll or wait, so identical calls are expected. These tools declare
`repeatable` and the guard skips them:

- `wait` (Code Mode)
- `process` with `poll`, `log` or `list`
- `agents_wait` and `subagents` with `list`
- `computer` with `screenshot` or `wait`

`sessions_yield` is **not** exempt. Its calls count by name and arguments,
regardless of the result. Repeated calls returning `nothing_pending` or
`already_pending` therefore reach the same limit. A normal child-completion
yield ends the current attempt; the resumed attempt starts with a fresh guard.
Within one attempt, different calls reset the streak as described above.

A plugin tool can declare `repeatable: true`, or `repeatable: { actions: [...] }`
to skip only calls whose `action` argument is listed.

Worker turns (cloud and node workers) run the same guard over all their tools and
follow the same `tools.loopDetection.enabled` setting.

## Configuration

Global setting:

```json5
{
  tools: {
    loopDetection: {
      enabled: false, // turn the repeat guard off (default: on)
    },
  },
}
```

Per-agent override (optional, at `agents.entries.*.tools.loopDetection`):

```json5
{
  agents: {
    entries: {
      "safe-runner": {
        tools: {
          loopDetection: {
            enabled: true,
          },
        },
      },
    },
  },
}
```

The per-agent setting overrides the global setting.

| Field     | Default | Effect                                         |
| --------- | ------- | ---------------------------------------------- |
| `enabled` | `true`  | Set `false` to turn the tool repeat guard off. |

Older loop-detection keys (`warningThreshold`, `criticalThreshold`,
`detectors`, `postCompactionGuard` and similar) are retired; `openclaw doctor --fix`
removes them.

## Logs

Each note and each stop writes a `tool loop:` diagnostic line and a `tool.loop`
diagnostic event with `detector=tool_repeat`. A note uses `action=warn`; a stop
uses `action=block`.

## Related

<CardGroup cols={2}>
  <Card title="Exec approvals" href="/tools/exec-approvals" icon="shield">
    Allow/deny policy for shell execution.
  </Card>
  <Card title="Thinking levels" href="/tools/thinking" icon="brain">
    Reasoning effort levels and provider-policy interaction.
  </Card>
  <Card title="Sub-agents" href="/tools/subagents" icon="users">
    Spawning isolated agents to bound runaway behavior.
  </Card>
  <Card title="Configuration reference" href="/gateway/config-tools#tools-loopdetection" icon="gear">
    Full `tools.loopDetection` schema and merging semantics.
  </Card>
</CardGroup>
