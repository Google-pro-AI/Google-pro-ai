// Fake OpenAI-compatible AI server for testing (no real API needed).
// Run: npm run mock   → then add an API in /admin with base URL http://localhost:4000/v1
// The model name controls behaviour: "ok" (works), "slow" (works, 2s delay),
// "fail" (HTTP 500), "ratelimit" (HTTP 429), "hang" (never answers → timeout).
const http = require("http");
const PORT = process.env.MOCK_PORT || 4000;

http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    const auth = req.headers.authorization || "";
    if (auth.includes("badkey")) { res.writeHead(401); return res.end('{"error":{"message":"Incorrect API key provided"}}'); }
    if (req.url.endsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ data: (auth.includes("thinker") ? ["gemini-3.8-flash-think"] : ["whisper-large-v3", "llama-3.1-8b-instant", "llama-3.3-70b-versatile", "meta-llama/llama-guard-4-12b"]).map((id) => ({ id })) }));
    }
    if (!req.url.endsWith("/chat/completions")) { res.writeHead(404); return res.end(); }
    const j = JSON.parse(body || "{}");
    const model = String(j.model || "ok");
    if (model.includes("fail")) { res.writeHead(500); return res.end('{"error":"mock failure"}'); }
    if (model.includes("ratelimit")) { res.writeHead(429); return res.end('{"error":"rate limited"}'); }
    if (model.includes("hang")) return; // never answers
    if (model.includes("slow")) await new Promise((r) => setTimeout(r, 2000));
    const last = j.messages?.[j.messages.length - 1]?.content || "";
    const text = `Test answer from mock model "${model}". You said: ${last.slice(0, 120)}`;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (model.includes("think")) { // a "thinking" model: reasons first, answers only if it has tokens left
      for (let k = 0; k < 5; k++) res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning: "thinking… " } }] })}\n\n`);
      if ((j.max_tokens || j.max_completion_tokens || 9999) < 100) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\n`);
        return res.end("data: [DONE]\n\n");
      }
    }
    for (const w of text.split(/(\s+)/)) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, 5));
    }
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 40 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
}).listen(PORT, () => console.log(`Mock AI provider on http://localhost:${PORT}/v1`));
