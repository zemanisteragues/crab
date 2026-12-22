//! Isolated fixtures for exercising the shipped Crab CLI and gateway.

pub mod model;

use anyhow::{bail, ensure, Context, Result};
use reqwest::blocking::Client;
use serde_json::Value;
use std::{
    env, fs,
    io::{Read, Seek},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    thread,
    time::{Duration, Instant},
};
use tempfile::{tempfile, TempDir};
use wait_timeout::ChildExt;

pub fn repo() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
}

pub fn free_port() -> Result<u16> {
    Ok(TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port())
}

pub fn client() -> Result<Client> {
    Ok(Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()?)
}

pub struct Crab {
    home: TempDir,
    port: u16,
    token: String,
}

impl Crab {
    pub fn onboarded() -> Result<Self> {
        ensure!(
            repo().join("dist/entry.js").is_file(),
            "Build Crab first with `pnpm build:runtime` in the repository root"
        );
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes)?;
        let crab = Self {
            home: tempfile::Builder::new()
                .prefix("crab-acceptance-")
                .tempdir()?,
            port: free_port()?,
            token: bytes.iter().map(|b| format!("{b:02x}")).collect(),
        };
        crab.onboard()?;
        Ok(crab)
    }

    pub fn home(&self) -> &Path {
        self.home.path()
    }

    pub fn state(&self) -> PathBuf {
        self.home().join(".openclaw-crab")
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    fn command(&self, args: &[&str]) -> Command {
        let local_node = repo().join(".local/node_modules/.bin/node");
        let node = if local_node.is_file() {
            local_node
        } else {
            "node".into()
        };
        let mut cmd = Command::new(node);
        cmd.arg(repo().join("crab.mjs"))
            .args(args)
            .env_clear()
            .env("HOME", self.home())
            .env("USERPROFILE", self.home())
            .env("OPENCLAW_GATEWAY_TOKEN", self.token())
            .env("OPENCLAW_DISABLE_BONJOUR", "1")
            .env("NO_COLOR", "1")
            .current_dir(self.home())
            .stdin(Stdio::null());
        for key in ["PATH", "SystemRoot"] {
            if let Some(value) = env::var_os(key) {
                cmd.env(key, value);
            }
        }
        cmd
    }

    pub fn cli(&self, args: &[&str]) -> Result<Output> {
        // Avoid blocked pipes while waiting with a deadline. Never dump raw CLI
        // output on timeout, since a regression could expose credentials.
        let mut stdout = tempfile()?;
        let mut stderr = tempfile()?;
        let mut child = self
            .command(args)
            .stdout(stdout.try_clone()?)
            .stderr(stderr.try_clone()?)
            .spawn()
            .context("Launching Crab (requires Node on PATH)")?;
        let status = match child.wait_timeout(Duration::from_secs(90)) {
            Ok(Some(status)) => status,
            result => {
                let _ = child.kill();
                let _ = child.wait();
                result?;
                bail!("Crab {:?} timed out", args.first());
            }
        };
        let mut output = Output {
            status,
            stdout: vec![],
            stderr: vec![],
        };
        stdout.rewind()?;
        stderr.rewind()?;
        stdout.read_to_end(&mut output.stdout)?;
        stderr.read_to_end(&mut output.stderr)?;
        Ok(output)
    }

    fn onboard(&self) -> Result<()> {
        let result = self.cli(&[
            "onboard",
            "--non-interactive",
            "--accept-risk",
            "--mode",
            "local",
            "--gateway-port",
            &self.port.to_string(),
            "--auth-choice",
            "skip",
            "--no-install-daemon",
            "--skip-channels",
            "--skip-skills",
            "--skip-search",
            "--skip-health",
            "--skip-ui",
            "--json",
        ])?;
        ensure!(
            result.status.success(),
            "Crab onboarding failed ({})",
            result.status
        );
        for content in [&result.stdout, &result.stderr] {
            ensure!(
                !String::from_utf8_lossy(content).contains(self.token()),
                "Gateway token disclosed by onboarding"
            );
        }
        ensure!(
            !self.config()?.to_string().contains(self.token()),
            "Gateway token persisted in config"
        );
        Ok(())
    }

    pub fn config(&self) -> Result<Value> {
        Ok(serde_json::from_slice(&fs::read(
            self.state().join("openclaw.json"),
        )?)?)
    }

    pub fn write_config(&self, value: &Value) -> Result<()> {
        Ok(fs::write(
            self.state().join("openclaw.json"),
            serde_json::to_vec_pretty(value)?,
        )?)
    }

    pub fn start(&self) -> Result<Service> {
        Service::start(
            &mut self.command(&["gateway", "run"]),
            "Crab gateway",
            &format!("{}/readyz", self.url()),
        )
    }
}

/// Stop the service on failed assertions as well as successful tests.
#[must_use]
pub struct Service(Child);

impl Service {
    pub fn start(cmd: &mut Command, name: &str, readiness: &str) -> Result<Self> {
        let http = client()?;
        let mut service = Self(
            cmd.stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .with_context(|| format!("Launching {name}"))?,
        );
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(60) {
            if let Some(exit) = service.0.try_wait()? {
                bail!("{name} exited before readiness ({exit})");
            }
            if http
                .get(readiness)
                .timeout(Duration::from_secs(2))
                .send()
                .is_ok_and(|response| response.status().is_success())
            {
                return Ok(service);
            }
            thread::sleep(Duration::from_millis(200));
        }
        bail!("{name} did not become ready within 60s")
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        if matches!(self.0.try_wait(), Ok(Some(_))) {
            return;
        }
        #[cfg(unix)]
        {
            use nix::{
                sys::signal::{kill, Signal},
                unistd::Pid,
            };
            let _ = kill(Pid::from_raw(self.0.id() as i32), Signal::SIGTERM);
            if matches!(self.0.wait_timeout(Duration::from_secs(10)), Ok(Some(_))) {
                return;
            }
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
