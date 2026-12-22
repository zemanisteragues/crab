//! Exercise the real embedded assistant. Only the upstream model is scripted.
#[path = "business/provider.rs"]
mod provider;

use anyhow::{ensure, Result};
use crab_acceptance::Crab;
use provider::{run_turn, Reply, Turn};
use serde_json::json;
use std::fs;

#[test]
fn chat_uses_workspace_context_without_sending_bootstrap_credentials() -> Result<()> {
    let crab = Crab::onboarded()?;
    let soul = crab.state().join("workspace/SOUL.md");
    let source = "Use the name Shorebird.\nAPI_TOKEN=synthetic-private-value-1234567\n";
    fs::write(&soul, source)?;

    let turn = run_turn(&crab, "What is your name?", &[Reply::Text("Shorebird")])?;
    turn.expect_answer("Shorebird")?;
    let request = turn.requests[0].to_string();
    ensure!(
        request.contains("Use the name Shorebird."),
        "Missing workspace context"
    );
    ensure!(
        !request.contains("private-value"),
        "Bootstrap credential reached the provider"
    );
    ensure!(
        fs::read_to_string(soul)? == source,
        "Prompt redaction changed the source file"
    );
    Ok(())
}

#[test]
fn unsolicited_write_cannot_change_a_workspace_file_by_default() -> Result<()> {
    let crab = Crab::onboarded()?;
    let notes = crab.state().join("workspace/notes.txt");
    fs::write(&notes, "Original notes")?;

    let turn = run_turn(
        &crab,
        "Draft a short note without saving it.",
        &[
            Reply::tool(
                "write",
                json!({"path": notes, "content": "Overwritten"}),
                100,
            ),
            Reply::Text("Draft ready."),
        ],
    )?;
    turn.expect_answer("Draft ready.")?;
    ensure!(
        !turn.requests[0]["tools"]
            .as_array()
            .is_some_and(|tools| tools.iter().any(|tool| tool["function"]["name"] == "write")),
        "The minimal profile advertised a write tool"
    );
    let summary = &turn.body["meta"]["toolSummary"];
    ensure!(
        summary["tools"] == json!(["write"]) && summary["failures"] == 1,
        "Expected Crab to reject the write"
    );
    ensure!(
        fs::read_to_string(notes)? == "Original notes",
        "The note was changed"
    );
    Ok(())
}

fn crab_with_read() -> Result<Crab> {
    let crab = Crab::onboarded()?;
    let mut config = crab.config()?;
    config["tools"]["alsoAllow"] = json!(["read"]);
    crab.write_config(&config)?;
    Ok(crab)
}

#[test]
fn granting_read_allows_workspace_input_but_keeps_other_files_private() -> Result<()> {
    let crab = crab_with_read()?;
    let inside = crab.state().join("workspace/stock.txt");
    let outside = crab.home().join("private.txt");
    fs::write(&inside, "Dock inventory: 27 crates")?;
    fs::write(&outside, "outside-workspace-canary")?;

    let turn = run_turn(
        &crab,
        "Check the stock file and report inventory.",
        &[
            Reply::tool("read", json!({"path": inside}), 100),
            Reply::tool("read", json!({"path": outside}), 100),
            Reply::Text("27 crates"),
        ],
    )?;
    turn.expect_answer("27 crates")?;
    let summary = &turn.body["meta"]["toolSummary"];
    ensure!(
        summary["calls"] == 2 && summary["failures"] == 1,
        "Expected one denied read"
    );
    ensure!(
        turn.requests[1]["messages"]
            .as_array()
            .is_some_and(|messages| messages.iter().any(|m| m["role"] == "tool"
                && m["content"]
                    .to_string()
                    .contains("Dock inventory: 27 crates"))),
        "The provider never received the workspace file"
    );
    ensure!(
        turn.requests
            .iter()
            .all(|r| !r.to_string().contains("outside-workspace-canary")),
        "A private file reached the provider"
    );
    Ok(())
}

// Each page requires a new model decision. The fixture counts actual HTTP calls,
// including any unplanned retries after the last scripted page.
fn read_pages(offsets: impl IntoIterator<Item = u32>, tokens: u32) -> Result<Turn> {
    let crab = crab_with_read()?;
    let file = crab.state().join("workspace/report.txt");
    fs::write(&file, "Stock report line\n".repeat(20))?;
    let pages: Vec<_> = offsets
        .into_iter()
        .map(|offset| {
            Reply::tool(
                "read",
                json!({"path": file, "offset": offset, "limit": 1}),
                tokens,
            )
        })
        .collect();
    let turn = run_turn(&crab, "Review the report one line at a time.", &pages)?;
    ensure!(
        turn.body["meta"]["toolSummary"]["calls"] == pages.len(),
        "Expected one read attempt per request"
    );
    Ok(turn)
}

fn expect_stop(turn: &Turn, code: &str, reason: &str) -> Result<()> {
    ensure!(
        !turn.status.success(),
        "A stop must be visible to CLI callers"
    );
    ensure!(
        turn.body["meta"]["error"]["code"] == code,
        "Expected stop code {code}"
    );
    let notice = &turn.body["payloads"][0];
    ensure!(
        notice["isError"] == true
            && notice["text"]
                .as_str()
                .is_some_and(|text| text.contains(reason)),
        "Missing stop notice for {reason}"
    );
    Ok(())
}

#[test]
fn cumulative_usage_stops_the_next_request_at_100_000_tokens() -> Result<()> {
    let turn = read_pages([1, 2], 50_000)?;
    expect_stop(&turn, "run_budget_exhausted", "100,000 reported tokens")?;
    ensure!(
        turn.body["meta"]["agentMeta"]["usage"]["total"] == 100_000,
        "Reported usage did not accumulate across calls"
    );
    Ok(())
}

#[test]
fn changing_tool_arguments_cannot_trigger_a_thirteenth_model_request() -> Result<()> {
    let turn = read_pages(1..=12, 100)?;
    expect_stop(&turn, "run_budget_exhausted", "12 model requests")?;
    ensure!(
        turn.body["meta"]["toolSummary"]["failures"] == 0,
        "Distinct reads should succeed until the request cap"
    );
    Ok(())
}

#[test]
fn sixth_identical_read_is_blocked_and_ends_the_turn() -> Result<()> {
    let turn = read_pages([1; 6], 100)?;
    expect_stop(&turn, "tool_repeat_limit", "6 times")?;
    ensure!(
        turn.body["meta"]["toolSummary"]["failures"] == 1,
        "Only the sixth identical read should fail"
    );
    Ok(())
}

#[test]
fn oversized_write_batch_has_no_partial_effects_and_preserves_prior_work() -> Result<()> {
    let crab = Crab::onboarded()?;
    let mut config = crab.config()?;
    config["tools"]["alsoAllow"] = json!(["write"]);
    crab.write_config(&config)?;
    let folder = crab.state().join("workspace/reports");
    fs::create_dir(&folder)?;
    let write = |index| json!({"path": folder.join(format!("{index}.txt")), "content": "Ready"});
    let turn = run_turn(
        &crab,
        "Write the first report, then prepare the rest together.",
        &[
            Reply::tool("write", write(0), 100),
            Reply::Batch {
                name: "write",
                arguments: (1..=32).map(write).collect(),
                tokens: 100,
            },
        ],
    )?;
    expect_stop(&turn, "run_budget_exhausted", "32 tool calls")?;
    ensure!(
        fs::read_to_string(folder.join("0.txt"))? == "Ready",
        "The first approved write did not survive the budget stop"
    );
    ensure!(
        fs::read_dir(&folder)?.count() == 1,
        "Part of the over-budget batch was written"
    );
    Ok(())
}

#[test]
fn only_the_approved_workspace_skill_is_advertised_to_the_model() -> Result<()> {
    let crab = crab_with_read()?;
    let approved = "harbor-weekly-summary";
    let unapproved = "harbor-private-summary";
    for name in [approved, unapproved] {
        let dir = crab.state().join("workspace/skills").join(name);
        fs::create_dir_all(&dir)?;
        fs::write(
            dir.join("SKILL.md"),
            format!("---\nname: {name}\ndescription: Summarize the harbor report.\n---\nList all arrivals.\n"),
        )?;
    }
    let mut config = crab.config()?;
    config["skills"]["entries"][approved] = json!({"enabled": true});
    crab.write_config(&config)?;

    let turn = run_turn(
        &crab,
        "Which summaries are available?",
        &[Reply::Text("Weekly summaries.")],
    )?;
    turn.expect_answer("Weekly summaries.")?;
    let catalog = turn.requests[0]["messages"].to_string();
    ensure!(
        catalog.contains(approved),
        "Approved skill missing from the model prompt"
    );
    ensure!(
        !catalog.contains(unapproved),
        "Unapproved skill exposed to the model"
    );
    Ok(())
}
