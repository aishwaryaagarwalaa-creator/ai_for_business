/**
 * bdr-generate.js
 * ──────────────────────────────────────────────────────────────────────────────
 * Outreach generation pipeline using enriched research signals.
 *
 * Unlike a single LLM call, this function:
 *   1. Takes structured signals from bdr-research.js (real data)
 *   2. Selects the strongest 2-3 signals as personalization anchors
 *   3. Runs three focused generation calls (email, LinkedIn, call) in parallel
 *      using model-specific system prompts tuned for each channel
 *   4. Runs a quality-check pass on the email (score + rewrite if < 70)
 *   5. Returns all three assets with a personalization score
 * ──────────────────────────────────────────────────────────────────────────────
 */

const Anthropic = require("@anthropic-ai/sdk");
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ─── Quality scorer ───────────────────────────────────────────────────────────
async function scoreEmail(emailText, company, role, product) {
  const scorePrompt = `Score this cold email on a scale of 0-100 for B2B outbound quality.

Email:
---
${emailText}
---

Score on these dimensions (20 points each):
1. Specificity (does it reference real, specific details about ${company} or ${role}?)
2. Pain-first (does it lead with pain, not product?)
3. Brevity (under 100 words? No filler sentences?)
4. CTA quality (single, low-friction ask?)
5. Human voice (sounds like a person, not a robot?)

Return ONLY a JSON object: { "score": number, "weakest_dimension": "name", "fix": "one specific improvement" }`;

  const res = await client.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 200,
    messages: [{ role: "user", content: scorePrompt }],
  });

  try {
    const text = res.content[0].text;
    const cleaned = text.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
    return JSON.parse(cleaned);
  } catch {
    return { score: 70, weakest_dimension: "unknown", fix: "" };
  }
}

// ─── Email Generator ──────────────────────────────────────────────────────────
async function generateEmail(params) {
  const { company, role, name, product, persona, signals, snapshot, pain_points, tone, cta, hook } = params;

  // Pick strongest 2 signals for personalization
  const topSignals = (signals || [])
    .filter((s) => ["hiring", "funding", "news", "product"].includes(s.type))
    .slice(0, 2);

  const signalContext = topSignals.length
    ? `\n\nReal signals you MUST weave in naturally:\n${topSignals.map((s) => `- ${s.label}: ${s.detail} (relevance: ${s.relevance})`).join("\n")}`
    : "";

  const system = `You are an elite B2B cold email copywriter. You write emails that get replies, not just opens.

Laws you never break:
- Never open with "I hope this email finds you well" or any variant
- Never start with "My name is" — lead with THEIR world, not yours
- Max 90 words in the body. Every word earns its place.
- One CTA only. Make it frictionless.
- If you have real signals, anchor to them — vague emails get ignored
- Pain before product. Always.
- Sound like a sharp peer who did 20 minutes of homework, not a sales robot${signalContext}`;

  const user = `Write ONE cold email. Do not ask clarifying questions. Just write it.

Prospect: ${name ? name + ", " : ""}${role} at ${company}
What we sell: ${product}
Why they specifically: ${(pain_points || []).slice(0, 2).join("; ") || persona}
Personalization hook: ${hook || topSignals[0]?.detail || "Use strongest ICP pain"}
Tone: ${tone}
CTA: ${cta}
Company context: ${snapshot || "B2B company"}

Format:
Subject: [subject line under 8 words — specific not clever]

[email body — 70-90 words]`;

  const res = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 500,
    system,
    messages: [{ role: "user", content: user }],
  });

  return res.content[0].text;
}

// ─── LinkedIn Generator ───────────────────────────────────────────────────────
async function generateLinkedIn(params) {
  const { company, role, name, product, signals, snapshot, tone } = params;

  const topSignal = (signals || []).find((s) => s.type !== "tech") || null;

  const system = `You write LinkedIn connection requests that get accepted and lead to conversations.
Hard rules:
- 300 characters MAXIMUM (not a suggestion)
- Never "I'd love to connect" or "I came across your profile"
- Reference something SPECIFIC about them or their company
- Make them feel like you're reaching out to THEM specifically, not blasting a list
- End with something that earns a reply — not just "looking forward to connecting"`;

  const user = `Write a LinkedIn connection note. 300 chars max. No intro needed.

Person: ${name ? name + " (" : ""}${role}${name ? ")" : ""} at ${company}
What we sell: ${product}
Best signal to reference: ${topSignal ? `${topSignal.label} — ${topSignal.detail}` : snapshot || company}
Tone: ${tone}

Output ONLY the message text. Nothing else.`;

  const res = await client.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 150,
    system,
    messages: [{ role: "user", content: user }],
  });

  return res.content[0].text.trim();
}

// ─── Cold Call Script Generator ───────────────────────────────────────────────
async function generateCallScript(params) {
  const { company, role, name, product, signals, pain_points, snapshot, openers, tone } = params;

  const topSignal = (signals || [])[0];
  const bestPain = (pain_points || [])[0] || "";

  const system = `You write cold call scripts for elite BDR/SDR teams. Your scripts sound like real conversations, not scripted pitches.

Rules:
- The opener must get to the point in under 15 seconds
- Acknowledge interruption immediately ("I know this is out of the blue")
- Tie reason for calling to THEIR specific situation (not a generic pitch)
- The discovery question should surface the real pain in one question
- No "synergies", no "leverage", no "reach out"
- Transition line bridges the permission to the first discovery question naturally`;

  const user = `Write a cold call script for this rep.

Calling: ${name ? name + ", " : ""}${role} at ${company}
Selling: ${product}
Key signal to use: ${topSignal ? `${topSignal.label} — ${topSignal.detail}` : snapshot}
Core pain point: ${bestPain}
Tone: ${tone}

Output these four sections:

## Opener (first 20 seconds)
[Verbatim — what to say in the first ~20 seconds. Include your name, company, one-line reason tied to THEIR signal, soft permission ask. 40-55 words.]

## Transition (if they say go ahead)
[The bridge sentence from permission to discovery. 1-2 sentences.]

## Discovery Question
[The single best opening question for this prospect specifically. Not "tell me about your business."]

## Voicemail (if no answer)
[15-second voicemail that earns a call back. Specific. No filler.]`;

  const res = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 600,
    system,
    messages: [{ role: "user", content: user }],
  });

  return res.content[0].text;
}

// ─── Lambda Handler ───────────────────────────────────────────────────────────
exports.handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") return { statusCode: 200, headers, body: "" };
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const {
      company, role, name = "", product, persona,
      signals = [], snapshot = "", pain_points = [],
      openers = [], tone = "direct and conversational",
      cta = "15-minute call this week", hook = "",
    } = body;

    if (!company || !role || !product) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "Missing required fields" }),
      };
    }

    const params = { company, role, name, product, persona, signals, snapshot, pain_points, openers, tone, cta, hook };

    // Generate all three channels in parallel
    const [emailRaw, linkedin, callScript] = await Promise.all([
      generateEmail(params),
      generateLinkedIn(params),
      generateCallScript(params),
    ]);

    // Quality check the email (async, doesn't block)
    const scoreResult = await scoreEmail(emailRaw, company, role, product);

    let finalEmail = emailRaw;
    // If quality score is low, regenerate with the specific fix
    if (scoreResult.score < 65 && scoreResult.fix) {
      const fixedParams = { ...params, hook: scoreResult.fix + " " + (hook || "") };
      finalEmail = await generateEmail(fixedParams);
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        email: finalEmail,
        linkedin,
        call_script: callScript,
        quality: scoreResult,
        signals_used: signals.filter((s) => ["hiring", "funding", "news", "product"].includes(s.type)).slice(0, 2),
        _meta: { rewritten: scoreResult.score < 65 },
      }),
    };
  } catch (e) {
    console.error("BDR Generate error:", e);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: e.message || "Generation failed" }),
    };
  }
};
