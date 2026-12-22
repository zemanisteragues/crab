import { once } from "node:events";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";

export const interactiveReply =
  "Crab received your message. This reply came from the local test model.";

function streamReply(res, reply, index) {
  if (reply.status) {
    res.writeHead(reply.status, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        error: { message: "Local provider rejected the request", type: "invalid_request_error" },
      }),
    );
    return;
  }
  const chunk = {
    id: `chatcmpl-fixture-${index}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "test-chat",
  };
  const send = (delta, finish_reason, usage) => {
    const choices = [{ index: 0, delta, finish_reason }];
    res.write(`data: ${JSON.stringify({ ...chunk, choices, usage })}\n\n`);
  };
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
  const isText = typeof reply === "string";
  if (isText) {
    send({ role: "assistant", content: reply }, null);
  } else {
    const calls = (reply.batch ?? [reply]).map((step, position) => ({
      index: position,
      id: `call_${index}_${position}`,
      type: "function",
      function: { name: step.tool, arguments: JSON.stringify(step.arguments) },
    }));
    send({ role: "assistant", tool_calls: calls }, null);
  }
  const tokens = reply.tokens ?? 100;
  send({}, isText ? "stop" : "tool_calls", {
    prompt_tokens: tokens - 4,
    prompt_tokens_details: reply.cached ? { cached_tokens: reply.cached } : undefined,
    completion_tokens: 4,
    total_tokens: tokens,
  });
  res.end("data: [DONE]\n\n");
}

export async function startModel({ token, replies } = {}) {
  const requests = [];
  let calls = 0;
  let failure;
  const server = createServer(async (req, res) => {
    const reject = (message) => {
      failure ??= new Error(message);
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message } }));
    };
    try {
      const raw = await text(req);
      if (token && [req.url, ...req.rawHeaders, raw].some((part) => part.includes(token))) {
        return reject("Gateway token reached the model provider");
      }
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "test-chat", object: "model" }] }));
        return;
      }
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        return reject("Unexpected model endpoint");
      }
      if (req.headers.authorization !== "Bearer local-fixture-only") {
        return reject("Expected local fixture authorization");
      }
      const body = JSON.parse(raw);
      if (token && JSON.stringify(body).includes(token)) {
        return reject("Gateway token reached the model provider");
      }
      if (body.model !== "test-chat" || body.stream !== true || !Array.isArray(body.messages)) {
        return reject("Expected a streaming test-chat request");
      }
      const index = calls++;
      if (replies) {
        requests.push(body);
        if (index >= replies.length) {
          return reject("Crab made more model requests than expected");
        }
      }
      const step = replies ? replies[index] : interactiveReply;
      let reply = step;
      if (typeof step === "function") {
        try {
          reply = await step(structuredClone(body), index);
        } catch {
          return reject(`Scripted reply ${index + 1} could not process the model request`);
        }
      }
      streamReply(res, reply, index);
    } catch {
      if (res.headersSent) {
        failure ??= new Error("Could not send the scripted response");
        res.destroy();
      } else {
        reject("Invalid local model request");
      }
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    async close() {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      if (failure) {
        throw failure;
      }
    },
  };
}
