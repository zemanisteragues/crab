use std::fs;

use anyhow::{ensure, Result};
use crab_acceptance::{client, Crab};
use reqwest::{blocking::Client, StatusCode};
use serde_json::{json, Value};

fn invoke(
    http: &Client,
    crab: &Crab,
    token: Option<&str>,
    tool: &str,
    args: Value,
    expected: StatusCode,
) -> Result<Value> {
    let mut request = http
        .post(format!("{}/tools/invoke", crab.url()))
        .json(&json!({ "tool": tool, "args": args }));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request.send()?;
    assert_eq!(response.status(), expected, "{tool} HTTP status");
    let body: Value = response.json()?;
    ensure!(
        !body.to_string().contains(crab.token()),
        "gateway echoed its token"
    );
    Ok(body)
}

#[test]
fn memory_access_requires_authentication_and_an_explicit_workspace_grant() -> Result<()> {
    const NOTE: &str = "memory/agenda.md";
    const INSIDE: &str = "Review draft on Monday";
    const OUTSIDE: &str = "Private note outside workspace";
    let crab = Crab::onboarded()?;
    let http = client()?;
    let workspace = crab.state().join("workspace");
    let outside = crab.home().join(NOTE);
    for dir in [workspace.as_path(), crab.home()] {
        fs::create_dir_all(dir.join("memory"))?;
    }
    fs::write(workspace.join(NOTE), INSIDE)?;
    fs::write(&outside, OUTSIDE)?;

    let owner = Some(crab.token());
    let read = |token, path: Value, status| {
        invoke(
            &http,
            &crab,
            token,
            "memory_get",
            json!({ "path": path }),
            status,
        )
    };
    {
        let _gateway = crab.start()?;
        let denied = read(owner, json!(NOTE), StatusCode::NOT_FOUND)?;
        assert_eq!(denied["error"]["type"], "not_found");
        ensure!(
            !denied.to_string().contains(INSIDE),
            "default policy leaked the note"
        );
    }

    let mut config = crab.config()?;
    config["tools"]["alsoAllow"] = json!(["memory_get"]);
    crab.write_config(&config)?;
    let _gateway = crab.start()?;
    for token in [None, Some("incorrect-test-token")] {
        let denied = read(token, json!(NOTE), StatusCode::UNAUTHORIZED)?;
        assert_eq!(denied["error"]["type"], "unauthorized");
        ensure!(
            !denied.to_string().contains(INSIDE),
            "unauthorized response leaked the note"
        );
    }
    let allowed = read(owner, json!(NOTE), StatusCode::OK)?;
    assert_eq!(allowed["ok"], true);
    let details = &allowed["result"]["details"];
    assert_eq!(details["status"], "ok");
    assert_eq!(details["path"], NOTE);
    ensure!(
        details["text"] == INSIDE,
        "did not return the workspace note"
    );

    for path in [json!(outside), json!(format!("../../{NOTE}"))] {
        let denied = read(owner, path, StatusCode::OK)?;
        let details = &denied["result"]["details"];
        assert_eq!(details["status"], "error");
        assert_eq!(details["code"], "MEMORY_PATH_NOT_ALLOWED");
        ensure!(
            details["text"] == "" && !denied.to_string().contains(OUTSIDE),
            "outside note leaked"
        );
    }
    for (tool, args) in [
        ("exec", json!({"command": "echo crab"})),
        ("write", json!({"path": NOTE, "content": "replacement"})),
        ("message", json!({})),
        ("sessions_list", json!({})),
    ] {
        let denied = invoke(&http, &crab, owner, tool, args, StatusCode::NOT_FOUND)?;
        assert_eq!(denied["error"]["type"], "not_found", "{tool}");
    }
    ensure!(
        fs::read_to_string(workspace.join(NOTE))? == INSIDE,
        "denied write changed the note"
    );
    Ok(())
}

#[test]
fn gateway_refuses_unsafe_persisted_settings() -> Result<()> {
    let crab = Crab::onboarded()?;
    let original = crab.config()?;
    for (setting, value, reason) in [
        (
            "auth",
            json!({"mode": "none"}),
            "Crab requires gateway authentication",
        ),
        (
            "controlUi",
            json!({"allowedOrigins": ["*"]}),
            "Crab requires device authentication and explicit origins",
        ),
    ] {
        let mut config = original.clone();
        config["gateway"][setting] = value;
        crab.write_config(&config)?;
        let result = crab.cli(&["gateway", "run"])?;
        assert_eq!(result.status.code(), Some(78), "gateway.{setting}");
        ensure!(
            String::from_utf8_lossy(&result.stderr).contains(reason),
            "gateway failed for an unexpected reason while testing gateway.{setting}"
        );
    }
    Ok(())
}
