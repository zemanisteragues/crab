use anyhow::{ensure, Context, Result};
pub use crab_acceptance::model::Reply;
use crab_acceptance::{model::with_model, Crab};
use serde_json::Value;
use std::process::ExitStatus;

pub struct Turn {
    pub status: ExitStatus,
    pub body: Value,
    pub requests: Vec<Value>,
}

impl Turn {
    pub fn expect_answer(&self, text: &str) -> Result<()> {
        ensure!(self.status.success(), "Agent exited with {}", self.status);
        ensure!(
            self.body["payloads"][0]["text"] == text,
            "Missing expected answer"
        );
        Ok(())
    }
}

pub fn run_turn(crab: &Crab, prompt: &str, script: &[Reply]) -> Result<Turn> {
    let (output, requests) = with_model(crab, prompt, script, || {
        crab.cli(&[
            "agent",
            "--local",
            "--agent",
            "main",
            "--message",
            prompt,
            "--timeout",
            "30",
            "--json",
        ])
    })?;
    Ok(Turn {
        status: output.status,
        body: serde_json::from_slice(&output.stdout).context("Invalid agent JSON")?,
        requests,
    })
}
