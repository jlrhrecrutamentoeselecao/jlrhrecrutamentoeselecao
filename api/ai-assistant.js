// Central de IA da JL RH — endpoint privado para uso administrativo.
const SUPABASE_URL = "https://fcuotrlpvvvktmmsknue.supabase.co";
const SUPABASE_KEY = "sb_publishable_CiJS1duH2KfASGLzZpAAbg_JmS6nHzP";
const DEFAULT_MODEL = "openai/gpt-4.1-mini";

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Método não permitido." });
  }

  // Bloqueia chamadas cross-origin; o painel e a API devem compartilhar a origem.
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
  const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);
  if (!tokenMatch) return res.status(401).json({ error: "Faça login novamente para utilizar a IA." });
  const accessToken = tokenMatch[1];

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
    // Valida a sessão diretamente no Supabase; não confia em flags enviadas pelo navegador.
    const authResponse = await fetch(SUPABASE_URL + "/auth/v1/user", {
      headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + accessToken }
    });
    if (!authResponse.ok) return res.status(401).json({ error: "Sessão inválida ou expirada. Entre novamente." });
    const authUser = await authResponse.json();

    // Confirma o papel administrativo usando a mesma política de acesso do painel.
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

    // Nas Vercel Functions, o OIDC chega pelo header da requisição.
    // A variável de ambiente permanece como fallback para build/local e a API key é opcional.
    const oidcHeader = req.headers["x-vercel-oidc-token"];
    const oidcToken = Array.isArray(oidcHeader) ? oidcHeader[0] : oidcHeader;
    const gatewayToken = process.env.AI_GATEWAY_API_KEY || oidcToken || process.env.VERCEL_OIDC_TOKEN;
    if (!gatewayToken) {
      console.error("AI Gateway sem credencial de runtime. Verifique o OIDC do projeto Vercel.");
      return res.status(503).json({ error: "A conexão segura com a IA ainda não está habilitada no projeto Vercel." });
    }

    const model = process.env.AI_GATEWAY_MODEL || DEFAULT_MODEL;
    const gatewayResponse = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + gatewayToken,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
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
      signal: AbortSignal.timeout(35000)
    });

    if (!gatewayResponse.ok) {
      const diagnostic = await gatewayResponse.text().catch(() => "");
      console.error("Falha no AI Gateway:", gatewayResponse.status, diagnostic.slice(0, 500));
      if (gatewayResponse.status === 403 && diagnostic.includes("customer_verification_required")) {
        return res.status(503).json({
          error: "O Vercel exige a verificação da conta com um cartão de crédito para liberar o AI Gateway. Acesse o painel do AI Gateway na Vercel e conclua a verificação. Confira as condições de cobrança antes de confirmar."
        });
      }
      return res.status(502).json({ error: "A IA não conseguiu responder agora. Tente novamente em instantes." });
    }

    const result = await gatewayResponse.json();
    const answer = result && result.choices && result.choices[0] &&
      result.choices[0].message && result.choices[0].message.content;
    if (typeof answer !== "string" || !answer.trim()) {
      console.error("Resposta vazia ou em formato inesperado do AI Gateway.");
      return res.status(502).json({ error: "A IA retornou uma resposta vazia. Tente novamente." });
    }

    return res.status(200).json({
      text: answer.trim(),
      model,
      usage: result.usage || null
    });
  } catch (error) {
    console.error("Erro na Central de IA:", error && error.message ? error.message : "erro desconhecido");
    return res.status(502).json({ error: "Não foi possível conectar à IA. Tente novamente em instantes." });
  }
};
