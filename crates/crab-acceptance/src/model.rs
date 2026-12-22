use crate::Crab;
use anyhow::{anyhow, ensure, Context, Result};
use serde_json::{json, Value};
use std::thread;
use tiny_http::{Header, Method, Response, Server};

pub enum Reply {
    Text(&'static str),
    Batch {
        name: &'static str,
        arguments: Vec<Value>,
        tokens: u32,
    },
}

impl Reply {
    pub fn tool(name: &'static str, args: Value, tokens: u32) -> Self {
        Self::Batch {
            name,
            arguments: vec![args],
            tokens,
        }
    }

    // OpenAI chat completions, including the usage record on the final SSE chunk.
    fn stream(&self, index: usize) -> String {
        let (delta, finish, tokens) = match self {
            Self::Text(text) => (json!({"role": "assistant", "content": text}), "stop", 100),
            Self::Batch {
                name,
                arguments,
                tokens,
            } => {
                let calls: Vec<_> = arguments.iter().enumerate().map(|(position, args)| json!({
                    "index": position, "id": format!("call_{index}_{position}"), "type": "function",
                    "function": {"name": name, "arguments": args.to_string()}
                })).collect();
                (
                    json!({"role": "assistant", "tool_calls": calls}),
                    "tool_calls",
                    *tokens,
                )
            }
        };
        let mut chunk = json!({
            "id": format!("chatcmpl-{index}"), "object": "chat.completion.chunk",
            "created": 1_700_000_000, "model": "test-chat",
            "choices": [{"index": 0, "delta": delta, "finish_reason": null}]
        });
        let first = chunk.to_string();
        chunk["choices"][0] = json!({"index": 0, "delta": {}, "finish_reason": finish});
        chunk["usage"] =
            json!({"prompt_tokens": tokens - 4, "completion_tokens": 4, "total_tokens": tokens});
        format!("data: {first}\n\ndata: {chunk}\n\ndata: [DONE]\n\n")
    }
}

// Wake the provider on completion, including when an assertion panics.
struct Stop<'a>(&'a Server);
impl Drop for Stop<'_> {
    fn drop(&mut self) {
        self.0.unblock();
    }
}

/// Exercise a real client against a scripted local model, verifying the prompt
/// and the number of requests without logging message bodies.
pub fn with_model<T>(
    crab: &Crab,
    prompt: &str,
    script: &[Reply],
    action: impl FnOnce() -> Result<T>,
) -> Result<(T, Vec<Value>)> {
    ensure!(
        !script.is_empty(),
        "A model script requires at least one reply"
    );
    let server = Server::http("127.0.0.1:0").map_err(|e| anyhow!("{e}"))?;
    let mut config = crab.config()?;
    config["models"] = json!({"mode": "replace", "providers": {"fixture": {
        "baseUrl": format!("http://{}/v1", server.server_addr()),
        "api": "openai-completions",
        "apiKey": "local-fixture-only",
        "models": [{"id": "test-chat", "name": "Test Chat", "contextWindow": 200000, "maxTokens": 4096}]
    }}});
    config["agents"]["defaults"]["model"] = json!({"primary": "fixture/test-chat"});
    crab.write_config(&config)?;

    let mut requests = Vec::new();
    let output = thread::scope(|scope| {
        let provider = scope.spawn(|| -> Result<()> {
            for mut request in server.incoming_requests() {
                ensure!(
                    request.method() == &Method::Post && request.url() == "/v1/chat/completions",
                    "Unexpected provider endpoint"
                );
                let body: Value = serde_json::from_reader(request.as_reader())?;
                ensure!(
                    !body.to_string().contains(crab.token())
                        && !request
                            .headers()
                            .iter()
                            .any(|header| header.value.as_str().contains(crab.token())),
                    "Gateway token reached the model provider"
                );
                ensure!(
                    body["model"] == "test-chat" && body["stream"] == true,
                    "Expected streaming chat"
                );
                // Respond even to an extra call so runaway requests fail the count assertion promptly.
                let index = requests.len();
                let reply = script
                    .get(index)
                    .unwrap_or(&Reply::Text("Unexpected request"));
                let stream = reply.stream(index);
                requests.push(body);
                request.respond(Response::from_string(stream).with_header(
                    Header::from_bytes("Content-Type", "text/event-stream").unwrap(),
                ))?;
            }
            Ok(())
        });

        let stop = Stop(&server);
        let result = action();
        drop(stop);
        provider.join().expect("Provider thread failed")?;
        result
    })?;
    ensure!(
        requests.len() == script.len(),
        "Expected {} provider calls, received {}",
        script.len(),
        requests.len()
    );
    let messages = requests[0]["messages"]
        .as_array()
        .context("Missing messages")?;
    ensure!(
        messages
            .iter()
            .any(|m| m["role"] == "user" && m["content"].to_string().contains(prompt)),
        "User request did not reach the provider"
    );
    Ok((output, requests))
}
