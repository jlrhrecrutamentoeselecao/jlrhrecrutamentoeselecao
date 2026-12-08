// Geração de artes para oportunidades JL RH usando Gemini Image.
const SUPABASE_URL = "https://fcuotrlpvvvktmmsknue.supabase.co";
const SUPABASE_KEY = "sb_publishable_CiJS1duH2KfASGLzZpAAbg_JmS6nHzP";

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({error:"Método não permitido."}); }
  const origin=req.headers.origin;
  if(origin){try{if(new URL(origin).host.toLowerCase()!==String(req.headers.host||"").toLowerCase())return res.status(403).json({error:"Origem não autorizada."});}catch(_){return res.status(403).json({error:"Origem inválida."});}}
  const match=String(req.headers.authorization||"").match(/^Bearer\s+(.+)$/i);
  if(!match)return res.status(401).json({error:"Faça login novamente."});
  let body;try{body=typeof req.body==="string"?JSON.parse(req.body):(req.body||{});}catch(_){return res.status(400).json({error:"Solicitação inválida."});}
  const title=String(body.title||"").trim(),description=String(body.description||"").trim(),extra=String(body.extra||"").trim();
  const style=String(body.style||"").slice(0,100),format=String(body.format||"").slice(0,30);
  if(!title)return res.status(400).json({error:"A oportunidade precisa ter um título."});
  if(description.length>10000||extra.length>3000)return res.status(413).json({error:"Descrição ou instruções adicionais muito longas."});
  const imageData=String(body.referenceImage||"");
  if(imageData && (!/^data:image\/(png|jpeg|webp);base64,/.test(imageData)||imageData.length>4*1024*1024))
    return res.status(400).json({error:"A imagem de exemplo deve ser JPG, PNG ou WebP de até 5 MB."});
  try{
    const auth=await fetch(SUPABASE_URL+"/auth/v1/user",{headers:{apikey:SUPABASE_KEY,Authorization:"Bearer "+match[1]}});
    if(!auth.ok)return res.status(401).json({error:"Sessão inválida ou expirada."});
    const user=await auth.json();
    const roleRes=await fetch(SUPABASE_URL+"/rest/v1/admin_users?select=role&user_id=eq."+encodeURIComponent(user.id)+"&limit=1",{headers:{apikey:SUPABASE_KEY,Authorization:"Bearer "+match[1]}});
    if(!roleRes.ok)return res.status(403).json({error:"Não foi possível validar a permissão."});
    const rows=await roleRes.json(),role=Array.isArray(rows)&&rows[0]?rows[0].role:null;
    if(!["admin","editor"].includes(role))return res.status(403).json({error:"Somente administradores e editores podem gerar imagens."});
    const key=process.env.GEMINI_API_KEY;
    if(!key)return res.status(503).json({error:"Falta configurar GEMINI_API_KEY na Vercel. A geração de imagens usa um serviço separado da Groq."});
    const prompt=[
      "Crie uma arte publicitária profissional para uma oportunidade de recrutamento da JL RH Recrutamento e Seleção, no Brasil.",
      "A imagem deve ser visualmente atraente, elegante, moderna, premium e legível, com estética corporativa de RH.",
      "Identidade visual: azul-marinho, azul institucional, branco e detalhes dourados discretos; composição limpa, alto contraste e aparência profissional.",
      "Não invente informações, salários, benefícios, locais, requisitos ou contatos. Não inclua textos longos nem textos ilegíveis. Preserve áreas de respiro para a marca.",
      "Não desenhe logotipos falsos nem marcas d'água. Não inclua endereço, telefone ou links que não foram fornecidos.",
      "Oportunidade: "+title,
      "Descrição e informações reais da oportunidade: "+(description||"Sem descrição adicional."),
      "Estilo solicitado: "+(style||"Fotografia corporativa realista e sofisticada."),
      "Formato: "+(format||"Quadrado 1:1 para cartão e redes sociais."),
      "Orientações adicionais: "+(extra||"Nenhuma."),
      imageData?"Use a imagem de referência anexada como orientação de linguagem visual e composição, sem copiar textos ou marcas de terceiros.": "Não há imagem de referência."
    ].join("\n\n");
    const parts=[{text:prompt}];\n    try{const logo=await fetch("https://i.imgur.com/xu12NVa.png",{signal:AbortSignal.timeout(8000)});if(logo.ok){const bytes=Buffer.from(await logo.arrayBuffer());parts.push({inlineData:{mimeType:logo.headers.get("content-type")||"image/png",data:bytes.toString("base64")}});parts[0].text+="\\n\\nUse a imagem anexada do logotipo oficial da JL RH como referência exata da marca; preserve seu desenho e proporções, sem recriá-lo.";}}catch(_){}
    if(imageData){const m=imageData.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);if(m)parts.push({inlineData:{mimeType:m[1],data:m[2]}});}
    const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent?key="+encodeURIComponent(key),{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({contents:[{role:"user",parts}],generationConfig:{responseModalities:["TEXT","IMAGE"],imageConfig:{aspectRatio:format==="Retrato 4:5"?"4:5":format==="Paisagem 16:9"?"16:9":"1:1"}}}),
      signal:AbortSignal.timeout(120000)
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok){console.error("Gemini image error",response.status,JSON.stringify(result).slice(0,700));return res.status(502).json({error:"O serviço de imagens não conseguiu gerar a arte. Verifique a chave e tente novamente."});}
    const partsOut=result.candidates?.[0]?.content?.parts||[];
    const image=partsOut.find(p=>p.inlineData?.data||p.inline_data?.data);
    if(!image)return res.status(502).json({error:"A IA não retornou uma imagem. Tente ajustar as orientações."});
    const data=image.inlineData||image.inline_data;
    return res.status(200).json({image:"data:"+(data.mimeType||data.mime_type||"image/png")+";base64,"+data.data,model:"gemini-3.1-flash-image"});
  }catch(error){console.error("Job image generation:",error.message);return res.status(502).json({error:"Não foi possível gerar a imagem agora. Tente novamente."});}
};
