//! Real Control UI, Chrome and Crab gateway. No stubbed WebSocket or page state.
use anyhow::{ensure, Context, Result};
use crab_acceptance::{
    free_port,
    model::{with_model, Reply},
    repo, Crab, Service,
};
use serde_json::json;
use std::{env, process::Command, time::Duration};
use thirtyfour::prelude::*;

const SECRET: &str = "openclaw-login-gate #login-gate-credential[type=password]";
const CONNECT: &str = "openclaw-login-gate .login-gate__connect";
const URL: &str = "openclaw-connection-page input[inputmode=url]";
const SESSION: &str = ".connection-session-field input";

fn with_browser(
    crab: &Crab,
    phone: bool,
    scenario: impl AsyncFnOnce(&WebDriver, &Crab) -> Result<()>,
) -> Result<()> {
    ensure!(
        repo().join("dist/control-ui/index.html").is_file(),
        "Build the Control UI first with `pnpm ui:build`"
    );
    let _gateway = crab.start()?;
    let port = free_port()?;
    let driver_url = format!("http://127.0.0.1:{port}");
    let local = repo().join(".local/bin/chromedriver");
    let binary = env::var_os("CHROMEDRIVER").unwrap_or_else(|| {
        if local.is_file() {
            local.into_os_string()
        } else {
            "chromedriver".into()
        }
    });
    let mut command = Command::new(binary);
    command
        .arg(format!("--port={port}"))
        .env_clear()
        .env("HOME", crab.home())
        .env("USERPROFILE", crab.home())
        .current_dir(crab.home());
    for key in ["PATH", "SystemRoot", "TMPDIR", "TEMP"] {
        if let Some(value) = env::var_os(key) {
            command.env(key, value);
        }
    }
    let _driver = Service::start(
        &mut command,
        "ChromeDriver (set CHROMEDRIVER to its absolute path)",
        &format!("{driver_url}/status"),
    )?;
    let mut caps = DesiredCapabilities::chrome();
    for arg in [
        "--headless=new",
        "--window-size=1366,900",
        "--lang=en-US",
        "--no-first-run",
        "--no-proxy-server",
        "--disable-background-networking",
        "--disable-default-apps",
        "--disable-sync",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
    ] {
        caps.add_arg(arg)?;
    }
    if let Ok(binary) = env::var("CHROME_BIN") {
        caps.set_binary(&binary)?;
    }
    if phone {
        caps.add_experimental_option(
            "mobileEmulation",
            json!({
                "deviceMetrics":{"width":390, "height":844, "pixelRatio":2.0}
            }),
        )?;
    }

    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            let http = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(30))
                .build()?;
            let driver = WebDriver::builder(&driver_url, caps)
                .client(http)
                .connect()
                .await
                .context("Starting headless Chrome")?;
            let outcome = tokio::time::timeout(Duration::from_secs(90), async {
                driver
                    .goto(format!("{}/settings/connection", crab.url()))
                    .await?;
                scenario(&driver, crab).await
            })
            .await;
            let closed = driver.quit().await;
            outcome.context("Control UI scenario timed out")??;
            closed?;
            Ok(())
        })
}

async fn visible(driver: &WebDriver, selector: &'static str) -> Result<WebElement> {
    driver
        .query(By::Css(selector))
        .and_displayed()
        .wait(Duration::from_secs(20), Duration::from_millis(150))
        .first()
        .await
        .with_context(|| format!("Waiting for visible {selector}"))
}

async fn sign_in(driver: &WebDriver, crab: &Crab) -> Result<()> {
    visible(driver, SECRET)
        .await?
        .send_keys(crab.token())
        .await?;
    visible(driver, CONNECT).await?.click().await?;
    connected(driver, crab).await
}

async fn connected(driver: &WebDriver, crab: &Crab) -> Result<()> {
    let status = visible(
        driver,
        "openclaw-connection-page [role=status] .settings-status--ok",
    )
    .await?;
    ensure!(
        status.text().await? == "Connected",
        "Expected Connected gateway status"
    );
    let gateway = visible(driver, URL)
        .await?
        .value()
        .await?
        .context("Missing gateway URL")?;
    ensure!(
        gateway.trim_end_matches('/') == crab.url().replace("http:", "ws:"),
        "UI shows a different gateway"
    );
    ensure!(
        driver
            .find_all(By::Css("openclaw-login-gate"))
            .await?
            .is_empty(),
        "Login form still present"
    );
    ensure!(
        !driver.current_url().await?.as_str().contains(crab.token()),
        "Token in page URL"
    );
    Ok(())
}

#[test]
fn phone_login_rejects_wrong_secret_then_accepts_the_right_one() -> Result<()> {
    let crab = Crab::onboarded()?;
    with_browser(&crab, true, async |driver, crab| {
        let secret = visible(driver, SECRET).await?;
        secret.send_keys("incorrect-test-token").await?;
        let connect = visible(driver, CONNECT).await?;
        for control in [&secret, &connect] {
            let rect = control.rect().await?;
            ensure!(
                rect.x >= 0. && rect.x + rect.width <= 390.,
                "Phone login control overflows viewport"
            );
        }
        connect.click().await?;
        visible(
            driver,
            ".login-gate__failure[data-kind=auth-failed][role=status]",
        )
        .await?;
        ensure!(
            driver
                .find_all(By::Css("openclaw-app-shell"))
                .await?
                .is_empty(),
            "Unauthorized dashboard"
        );
        let secret = visible(driver, SECRET).await?;
        secret.clear().await?;
        secret.send_keys(crab.token()).await?;
        secret.send_keys(Key::Enter).await?;
        connected(driver, crab).await
    })
}

#[test]
fn desktop_saves_the_default_session_without_applying_a_gateway_draft() -> Result<()> {
    let crab = Crab::onboarded()?;
    with_browser(&crab, false, async |driver, crab| {
        sign_in(driver, crab).await?;

        let draft = "ws://127.0.0.1:1";
        let url = visible(driver, URL).await?;
        url.clear().await?;
        url.send_keys(draft).await?;
        let session = visible(driver, SESSION).await?;
        let saved = "agent:main:crab-acceptance";
        session.clear().await?;
        session.send_keys(saved).await?;
        visible(driver, ".connection-session-field__actions button.primary")
            .await?
            .click()
            .await?;
        visible(driver, ".connection-session-field__actions [role=status]")
            .await?
            .wait_until()
            .has_text("Saved")
            .await
            .context("Missing confirmation of session save")?;
        ensure!(
            url.value().await?.as_deref() == Some(draft),
            "Draft disappeared during session save"
        );
        driver.refresh().await?;
        connected(driver, crab).await?;
        ensure!(
            visible(driver, SESSION).await?.value().await?.as_deref() == Some(saved),
            "Session did not survive refresh"
        );
        Ok(())
    })
}

#[test]
fn browser_chat_survives_gateway_restart_in_a_fresh_browser() -> Result<()> {
    const PROMPT: &str = "Suggest a name for the coastal project.";
    const REPLY: &str = "Call it Tidal Basin.";
    async fn check_messages(driver: &WebDriver) -> Result<()> {
        for (selector, text) in [
            (".chat-group.user .chat-text p", PROMPT),
            (".chat-group.assistant .chat-text p", REPLY),
        ] {
            driver
                .query(By::Css(selector))
                .and_displayed()
                .with_text(text)
                .wait(Duration::from_secs(30), Duration::from_millis(150))
                .single()
                .await
                .with_context(|| format!("Expected one matching message at {selector}"))?;
        }
        Ok(())
    }

    let crab = Crab::onboarded()?;
    with_model(&crab, PROMPT, &[Reply::Text(REPLY)], || {
        with_browser(&crab, false, async |driver, crab| {
            sign_in(driver, crab).await?;
            driver.goto(format!("{}/chat", crab.url())).await?;
            let input = visible(
                driver,
                ".chat-pane-cache__pane--active textarea[aria-label='Chat composer']",
            )
            .await?;
            input.send_keys(PROMPT).await?;
            visible(
                driver,
                ".chat-pane-cache__pane--active .chat-send-btn--send",
            )
            .await?
            .click()
            .await?;
            check_messages(driver).await?;
            driver.refresh().await?;
            check_messages(driver)
                .await
                .context("Restoring conversation after refresh")
        })?;
        with_browser(&crab, false, async |driver, crab| {
            sign_in(driver, crab).await?;
            driver.goto(format!("{}/chat", crab.url())).await?;
            check_messages(driver)
                .await
                .context("Restoring conversation in a fresh browser")
        })
    })?;
    Ok(())
}
