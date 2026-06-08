/**
 * bdr-objection.js
 * ──────────────────────────────────────────────────────────────────────────────
 * Context-aware objection handler.
 *
 * What makes this better than a simple LLM call:
 *   1. Classifies the objection type first (separate fast call)
 *   2. Pulls a pattern-matched playbook for that objection class
 *   3. Uses the full prospect context (company, role, signals, what we sell)
 *      so the response is specific — not a generic "acknowledge and reframe"
 *   4. Returns structured JSON with response parts so the UI can render
 *      them differently (e.g. highlight the move-forward question)
 * ──────────────────────────────────────────────────────────────────────────────
 */

const Anthropic = require("@anthropic-ai/sdk");
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ─── Objection Playbooks ──────────────────────────────────────────────────────
const PLAYBOOKS = {
  timing: {
    root_causes: ["budget cycle mismatch", "other initiative in flight", "genuine priority gap", "soft no disguised as timing"],
    winning_moves: ["anchor to cost of waiting", "ask what changes in Q3/next quarter", "offer a low-commitment next step"],
    traps: ["accepting the timeline at face value", "saying 'I'll follow up then' and disappearing", "trying to create urgency with fake scarcity"],
  },
  competition: {
    root_causes: ["they don't see differentiated value", "vendor is entrenched", "switching cost fear", "genuine satisfaction with current solution"],
    winning_moves: ["explore what's working vs. not", "find the gap or pain the current solution doesn't solve", "ask what 'good' would look like if they were starting fresh"],
    traps: ["badmouthing the competitor", "pivoting to features immediately", "treating it as a blocker rather than an information signal"],
  },
  budget: {
    root_causes: ["budget isn't allocated", "price anchoring issue", "ROI not clear", "wrong champion — no budget owner in room"],
    winning_moves: ["quantify the cost of the problem", "explore ROI together", "find the budget owner", "right-size the engagement"],
    traps: ["discounting immediately", "assuming budget = no", "not checking if budget exists vs. not allocated vs. already spent"],
  },
  authority: {
    root_causes: ["genuine gatekeeper", "testing if you'll try to go around them", "needs to involve others", "checking your process"],
    winning_moves: ["understand the decision process and who else is involved", "get a multi-thread intro", "ask who else would need to be involved for this to move"],
    traps: ["trying to go around them", "treating them as a blocker not an ally", "not getting clarity on their actual role in the decision"],
  },
  interest: {
    root_causes: ["wrong ICP or timing", "messaging didn't land", "too early / not in pain yet", "polite brush-off"],
    winning_moves: ["probe for the underlying reason", "offer to disengage gracefully (reverse psychology)", "reframe with a different angle or use case"],
    traps: ["over-explaining the product", "pushing harder on the same angle", "not testing whether it's really a 'no' vs. a 'not how you pitched it'"],
  },
};

// ─── Classify Objection ───────────────────────────────────────────────────────
async function classifyObjection(objectionText) {
  const res = await client.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 50,
    messages: [
      {
        role: "user",
        content: `Classify this sales objection into exactly one category: timing, competition, budget, authority, interest.

Objection: "${objectionText}"

Reply with ONLY the category word.`,
      },
    ],
  });

  const category = res.content[0].text.trim().toLowerCase();
  return PLAYBOOKS[category] ? category : "interest";
}

// ─── Main Handler ──────────────────────────────────────────────────────────────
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
      objection, stage, product, company = "", role = "", name = "",
      signals = [], snapshot = "",
    } = body;

    if (!objection || !product) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing objection or product" }) };
    }

    // Step 1: Classify (fast, parallel with main call)
    const [category] = await Promise.all([classifyObjection(objection)]);
    const playbook = PLAYBOOKS[category];

    // Step 2: Generate full response with playbook context
    const system = `You are a senior B2B sales coach — not a script-writer. You help reps understand what's REALLY happening in a conversation and respond in a way that builds trust.

You have access to a proven playbook for this objection type (${category}):
- Root causes: ${playbook.root_causes.join(", ")}
- Winning moves: ${playbook.winning_moves.join(", ")}
- Traps to avoid: ${playbook.traps.join(", ")}

Full prospect context:
- Seller: ${product}
- Prospect: ${name ? name + ", " : ""}${role || "the prospect"} at ${company || "this company"}
- Stage: ${stage}
- Company signals: ${signals.slice(0,3).map(s => s.label).join(", ") || snapshot || "not provided"}

Use this context to give a SPECIFIC response — not generic advice. Reference their actual situation where you can.`;

    const user = `Objection received: "${objection}"
Stage: ${stage}
Objection type (pre-classified): ${category}

Return a JSON object with this exact shape:
{
  "objection_type": "${category}",
  "real_meaning": "What they're actually saying underneath this (1-2 sentences — be honest even if it's uncomfortable)",
  "response": "How to respond verbatim or near-verbatim (3-5 sentences). Acknowledge first. Then reframe. Specific to ${company || 'this company'} where possible.",
  "move_forward_question": "The single question that either surfaces the real blocker or advances the conversation",
  "dont_do": ["mistake 1 specific to this objection and stage", "mistake 2"],
  "if_they_push_back": "One-line contingency for a second objection",
  "confidence_signal": "One small thing you can do or offer that reduces their perceived risk"
}

Output ONLY the JSON object.`;

    const res = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 800,
      system,
      messages: [{ role: "user", content: user }],
    });

    const raw = res.content[0].text;
    let structured;
    try {
      const cleaned = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
      structured = JSON.parse(cleaned);
    } catch {
      const match = raw.match(/\{[\s\S]+\}/);
      if (match) {
        try { structured = JSON.parse(match[0]); }
        catch { structured = { response: raw, objection_type: category, parse_error: true }; }
      } else {
        structured = { response: raw, objection_type: category, parse_error: true };
      }
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ ...structured, _meta: { playbook_used: category } }),
    };
  } catch (e) {
    console.error("BDR Objection error:", e);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: e.message || "Objection handling failed" }),
    };
  }
};
