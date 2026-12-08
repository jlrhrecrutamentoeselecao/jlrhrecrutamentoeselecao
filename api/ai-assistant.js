// Central de IA da JL RH — endpoint privado com resposta em streaming.
const SUPABASE_URL = "https://fcuotrlpvvvktmmsknue.supabase.co";
const SUPABASE_KEY = "sb_publishable_CiJS1duH2KfASGLzZpAAbg_JmS6nHzP";
const DEFAULT_MODEL = "openai/gpt-6.2-astra-fast";

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-transform");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Método não permitido." });
  }

  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== String(req.headers.host || "").toLowerCase()) {
        return res.status(403).json({ error: "Origem não autorizada." });
      }
    } catch (_) {
      return res.status(403).json({ error: "Origem inválida." });
    }
  }

  const authorization = String(req.headers.authorization || "");
  const tokenMatch = authorization.match(/^Bearer\\s+(.+)$/i);
  if (!tokenMatch) return res.status(401).json({ error: "Faça login novamente para utilizar a IA." });

  let payload;
  try {
    payload = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
  } catch (_) {
    return res.status(400).json({ error: "Solicitação inválida." });
  }

  const message = String(payload.message || "").trim();
  if (!message) return res.status(400).json({ error: "Digite uma solicitação para a IA." });
  if (message.length > 6000) return res.status(413).json({ error: "O texto deve ter no máximo 6.000 caracteres." });

  try {
    const accessToken = tokenMatch[1];
    const authResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + accessToken }
    });
    if (!authResponse.ok) return res.status(401).json({ error: "Sessão inválida ou expirada. Entre novamente." });
    const authUser = await authResponse.json();

    const roleUrl = SUPABASE_URL + "/rest/v1/admin_users?select=role&user_id=eq." +
      encodeURIComponent(authUser.id) + "&limit=1";
    const roleResponse = await fetch(roleUrl, {
      headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + accessToken }
    });
    if (!roleResponse.ok) return res.status(403).json({ error: "Não foi possível validar sua permissão administrativa." });
    const roleRows = await roleResponse.json();
    const role = Array.isArray(roleRows) && roleRows[0] ? roleRows[0].role : null;
    if (!["admin", "editor"].includes(role)) {
      return res.status(403).json({ error: "A Central de IA está disponível somente para a administração." });
    }

    const oidcHeader = req.headers["x-vercel-oidc-token"];
    const oidcToken = Array.isArray(oidcHeader) ? oidcHeader[0] : oidcHeader;
    const gatewayToken = process.env.AI_GATEWAY_API_KEY || oidcToken || process.env.VERCEL_OIDC_TOKEN;
    if (!gatewayToken) return res.status(503).json({ error: "A conexão segura com a IA ainda não está habilitada no projeto Vercel." });

    const model = process.env.AI_GATEWAY_MODEL || DEFAULT_MODEL;
    const gatewayResponse = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + gatewayToken,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        stream: true,
        stream_options: { include_usage: true },
        messages: [
          {
            role: "system",
            content: "Você é o assistente interno da JL RH Recrutamento e Seleção, no Brasil. Ajude a equipe administrativa com recrutamento, seleção, relacionamento com empresas, processos de RH e redação profissional. Responda sempre em português brasileiro, com clareza e objetividade. Não invente dados, valores, acordos ou informações sobre pessoas. Quando faltarem informações, sinalize o que precisa ser confirmado. Textos contratuais e orientações jurídicas são apenas rascunhos informativos e devem ser revisados por profissional habilitado antes do uso. Não solicite dados pessoais sensíveis desnecessários."
          },
          { role: "user", content: message }
        ],
        temperature: 0.35,
        max_tokens: 1200
      }),
      signal: AbortSignal.timeout(60000)
    });

    if (!gatewayResponse.ok) {
      const diagnostic = await gatewayResponse.text().catch(() => "");
      console.error("Falha no AI Gateway:", gatewayResponse.status, diagnostic.slice(0, 500));
      if (gatewayResponse.status === 403 && diagnostic.includes("customer_verification_required")) {
        return res.status(503).json({ error: "O Vercel exige a verificação da conta com um cartão de crédito para liberar o AI Gateway. Confira as condições de cobrança no painel da Vercel." });
      }
      return res.status(502).json({ error: "A IA não conseguiu responder agora. Tente novamente em instantes." });
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    res.write("event: meta\\ndata: " + JSON.stringify({ model }) + "\\n\\n");

    const reader = gatewayResponse.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let receivedText = false;
    let usage = null;

    const processLine = line => {
      if (!line.startsWith("data:")) return;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") return;
      try {
        const chunk = JSON.parse(raw);
        if (chunk.usage) usage = chunk.usage;
        const text = chunk.choices?.[0]?.delta?.content;
        if (typeof text === "string" && text) {
          receivedText = true;
          res.write("data: " + JSON.stringify({ text }) + "\\n\\n");
        }
      } catch (_) {}
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\\r?\\n/);
      buffer = lines.pop() || "";
      for (const line of lines) processLine(line);
    }
    buffer += decoder.decode();
    if (buffer.trim()) processLine(buffer.trim());
    if (!receivedText) {
      res.write("event: error\\ndata: " + JSON.stringify({ error: "A IA retornou uma resposta vazia. Tente novamente." }) + "\\n\\n");
    } else {
      res.write("event: done\\ndata: " + JSON.stringify({ usage }) + "\\n\\n");
    }
    return res.end();
  } catch (error) {
    console.error("Erro na Central de IA:", error && error.message ? error.message : "erro desconhecido");
    if (!res.headersSent) return res.status(502).json({ error: "Não foi possível conectar à IA. Tente novamente em instantes." });
    res.write("event: error\\ndata: " + JSON.stringify({ error: "A conexão com a IA foi interrompida. Tente novamente." }) + "\\n\\n");
    return res.end();
  }
};
