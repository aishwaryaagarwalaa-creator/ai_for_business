/**
 * bdr-research.js
 * ──────────────────────────────────────────────────────────────────────────────
 * Agentic BDR research pipeline using Claude tool_use + live web data.
 *
 * What this does that a simple LLM call cannot:
 *   1. Fetches REAL recent news about the company (Google News RSS)
 *   2. Scrapes the company's public homepage for signals
 *   3. Searches for job postings to infer pain points and hiring intent
 *   4. Runs a Claude tool_use loop (up to 5 turns) so the model actively
 *      decides what to look up — not just pattern-matching on a prompt
 *   5. Returns structured JSON: signals[], news[], intel brief, score
 * ──────────────────────────────────────────────────────────────────────────────
 */

const Anthropic = require("@anthropic-ai/sdk");

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ─── Tool Definitions for Claude ──────────────────────────────────────────────
const TOOLS = [
  {
    name: "get_company_news",
    description:
      "Fetch recent news headlines about a company from Google News RSS. " +
      "Use this to find funding announcements, product launches, exec changes, layoffs, expansions.",
    input_schema: {
      type: "object",
      properties: {
        company_name: { type: "string", description: "Company name to search" },
        topic: {
          type: "string",
          description: "Optional topic filter e.g. 'funding', 'expansion', 'hiring'",
        },
      },
      required: ["company_name"],
    },
  },
  {
    name: "fetch_company_homepage",
    description:
      "Fetch and parse a company's public homepage to extract their tagline, " +
      "product description, tech keywords, and any signals about their business.",
    input_schema: {
      type: "object",
      properties: {
        domain: {
          type: "string",
          description: "Company domain e.g. 'rippling.com', 'hubspot.com'",
        },
      },
      required: ["domain"],
    },
  },
  {
    name: "search_jobs",
    description:
      "Search for recent job postings at a company to infer what teams they're " +
      "building, what tech stack they use, and what business problems they're solving.",
    input_schema: {
      type: "object",
      properties: {
        company_name: { type: "string" },
        department: {
          type: "string",
          description: "e.g. 'sales', 'revenue operations', 'marketing', 'engineering'",
        },
      },
      required: ["company_name", "department"],
    },
  },
  {
    name: "web_search",
    description:
      "Search the web for specific information about a company — funding rounds, " +
      "leadership changes, strategy, partnerships, or any custom query.",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Specific search query e.g. 'Rippling Series D 2024 expansion'",
        },
      },
      required: ["query"],
    },
  },
];

// ─── Tool Implementations ──────────────────────────────────────────────────────

async function getCompanyNews(companyName, topic = "") {
  const query = encodeURIComponent(`${companyName} ${topic}`.trim());
  const url = `https://news.google.com/rss/search?q=${query}&hl=en-US&gl=US&ceid=US:en`;

  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; BDR-Research/1.0)" },
    });
    const xml = await res.text();

    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/g;
    let match;

    while ((match = itemRegex.exec(xml)) !== null && items.length < 8) {
      const item = match[1];
      const title =
        item.match(/<title><!\[CDATA\[(.*?)\]\]>/)?.[1] ||
        item.match(/<title>(.*?)<\/title>/)?.[1]?.replace(/<[^>]*>/g, "") ||
        "";
      const pubDate = item.match(/<pubDate>(.*?)<\/pubDate>/)?.[1] || "";
      const source =
        item.match(/<source[^>]*>(.*?)<\/source>/)?.[1] ||
        item.match(/dn="([^"]+)"/)?.[1] ||
        "";

      if (title && title.length > 10) {
        items.push({
          title: title.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"),
          pubDate: pubDate ? new Date(pubDate).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "",
          source,
        });
      }
    }

    if (items.length === 0) return `No recent news found for "${companyName}".`;

    return JSON.stringify({ news_count: items.length, items });
  } catch (e) {
    return `Could not fetch news: ${e.message}`;
  }
}

async function fetchCompanyHomepage(domain) {
  // Normalise domain
  const cleanDomain = domain.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const url = `https://${cleanDomain}`;

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        Accept: "text/html",
      },
      redirect: "follow",
    });
    const html = await res.text();

    // Extract key signals from the HTML
    const signals = {};

    // Meta description
    signals.meta_desc =
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i)?.[1] ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i)?.[1] ||
      "";

    // OG description
    signals.og_desc =
      html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i)?.[1] || "";

    // Title
    signals.title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]?.trim() || "";

    // h1 tags (first 3)
    const h1s = [];
    const h1Re = /<h1[^>]*>([^<]+)<\/h1>/gi;
    let h1m;
    while ((h1m = h1Re.exec(html)) !== null && h1s.length < 3) {
      const text = h1m[1].trim();
      if (text.length > 5) h1s.push(text);
    }
    signals.headings = h1s;

    // Tech keywords from script src / meta
    const techKeywords = [];
    if (html.includes("salesforce") || html.includes("Salesforce")) techKeywords.push("Salesforce");
    if (html.includes("hubspot") || html.includes("HubSpot")) techKeywords.push("HubSpot");
    if (html.includes("marketo")) techKeywords.push("Marketo");
    if (html.includes("outreach.io")) techKeywords.push("Outreach");
    if (html.includes("salesloft")) techKeywords.push("SalesLoft");
    if (html.includes("segment.com")) techKeywords.push("Segment");
    if (html.includes("intercom")) techKeywords.push("Intercom");
    if (html.includes("zendesk")) techKeywords.push("Zendesk");
    if (html.includes("mixpanel")) techKeywords.push("Mixpanel");
    if (html.includes("amplitude")) techKeywords.push("Amplitude");
    signals.tech_stack = techKeywords;

    // Employee count hints
    const empMatch = html.match(
      /(\d[\d,]+)\s*(?:employees?|people|team members|professionals)/i
    );
    signals.employee_hint = empMatch ? empMatch[0] : "";

    return JSON.stringify(signals);
  } catch (e) {
    return `Could not fetch homepage: ${e.message}`;
  }
}

async function searchJobs(companyName, department) {
  // Use DuckDuckGo HTML lite to search for job postings
  const query = encodeURIComponent(`${companyName} "${department}" jobs site:linkedin.com OR site:greenhouse.io OR site:lever.co 2024 2025`);
  const url = `https://lite.duckduckgo.com/lite/?q=${query}`;

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; BDR-Research/1.0)",
        Accept: "text/html",
      },
    });
    const html = await res.text();

    // Parse result snippets
    const snippets = [];
    const resultRe = /<a[^>]+class="result-link"[^>]*>([^<]+)<\/a>[\s\S]*?<td[^>]*class="result-snippet"[^>]*>([\s\S]*?)<\/td>/g;
    let m;
    while ((m = resultRe.exec(html)) !== null && snippets.length < 5) {
      snippets.push({
        title: m[1].trim(),
        snippet: m[2].replace(/<[^>]*>/g, "").trim().substring(0, 200),
      });
    }

    // Fallback: extract any text that looks like job titles
    if (snippets.length === 0) {
      const textBlocks = html.match(/<a[^>]+>[^<]{20,100}<\/a>/g) || [];
      const jobTitles = textBlocks
        .map((b) => b.replace(/<[^>]*>/g, "").trim())
        .filter((t) => /\b(manager|director|engineer|analyst|specialist|lead|head of)\b/i.test(t))
        .slice(0, 5);
      return JSON.stringify({ job_titles_found: jobTitles, raw: true });
    }

    return JSON.stringify({ results: snippets, count: snippets.length });
  } catch (e) {
    return `Job search unavailable: ${e.message}`;
  }
}

async function webSearch(query) {
  const encodedQuery = encodeURIComponent(query);

  // Try Brave Search API first (if key configured)
  if (process.env.BRAVE_API_KEY) {
    try {
      const res = await fetch(
        `https://api.search.brave.com/res/v1/web/search?q=${encodedQuery}&count=5&result_filter=web`,
        {
          headers: {
            "X-Subscription-Token": process.env.BRAVE_API_KEY,
            Accept: "application/json",
          },
        }
      );
      const data = await res.json();
      const results = (data.web?.results || []).slice(0, 5).map((r) => ({
        title: r.title,
        snippet: r.description,
        url: r.url,
      }));
      return JSON.stringify({ source: "brave", results });
    } catch (e) {
      // fall through to DDG
    }
  }

  // Fallback: DuckDuckGo Lite HTML scrape
  const url = `https://lite.duckduckgo.com/lite/?q=${encodedQuery}`;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; BDR-Research/1.0)" },
    });
    const html = await res.text();

    const results = [];
    // Extract result titles and snippets from DDG Lite HTML
    const titleRe = /<a[^>]+class="result-link"[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g;
    const snippetRe = /<td[^>]*class="result-snippet"[^>]*>([\s\S]*?)<\/td>/g;
    const titles = [];
    const snippets = [];

    let m;
    while ((m = titleRe.exec(html)) !== null && titles.length < 5) {
      titles.push({ url: m[1], title: m[2].trim() });
    }
    while ((m = snippetRe.exec(html)) !== null && snippets.length < 5) {
      snippets.push(m[1].replace(/<[^>]*>/g, "").trim().substring(0, 300));
    }

    for (let i = 0; i < Math.min(titles.length, snippets.length); i++) {
      results.push({ ...titles[i], snippet: snippets[i] });
    }

    if (results.length === 0) return `No results found for: ${query}`;
    return JSON.stringify({ source: "duckduckgo", results });
  } catch (e) {
    return `Search unavailable: ${e.message}`;
  }
}

// ─── Tool Router ──────────────────────────────────────────────────────────────
async function executeTool(toolName, toolInput) {
  switch (toolName) {
    case "get_company_news":
      return await getCompanyNews(toolInput.company_name, toolInput.topic);
    case "fetch_company_homepage":
      return await fetchCompanyHomepage(toolInput.domain);
    case "search_jobs":
      return await searchJobs(toolInput.company_name, toolInput.department);
    case "web_search":
      return await webSearch(toolInput.query);
    default:
      return `Unknown tool: ${toolName}`;
  }
}

// ─── Agentic Research Loop ────────────────────────────────────────────────────
async function runAgenticResearch(company, role, name, product, persona, userContext) {
  const systemPrompt = `You are an elite B2B sales intelligence analyst. Your job is to research a company
and build a factual, signal-rich intel brief for a sales rep — not a generic LLM output.

CRITICAL RULES:
- Use your tools to gather REAL data before generating any output
- Every claim in your final brief must be grounded in what the tools returned
- Do NOT hallucinate facts about the company — only state what you found
- Prioritise recent signals (last 6 months) over general knowledge
- Convert raw signals into sales-relevant insights

After gathering enough data, output a JSON object in this exact shape:
{
  "signals": [
    { "type": "funding|hiring|news|product|risk|tech", "label": "short chip label", "detail": "1 sentence", "relevance": "why this matters to us" }
  ],
  "news_items": [
    { "headline": "...", "date": "...", "source": "..." }
  ],
  "company_snapshot": "2-3 sentence factual description based on real data",
  "what_matters_to_role": ["priority 1", "priority 2", "priority 3"],
  "pain_points": ["pain tied to what we sell", "pain 2"],
  "openers": ["question 1 grounded in real signal", "question 2"],
  "likely_objections": [{ "objection": "...", "counter": "..." }],
  "win_condition": "what success looks like for them specifically",
  "confidence_score": 0-100,
  "data_quality": "high|medium|low",
  "research_sources": ["source 1", "source 2"]
}

Output ONLY the JSON object — no preamble, no markdown fences.`;

  const userMessage = `Research company: "${company}"
Prospect: ${name ? name + ", " : ""}${role}
What we sell: ${product}
Our target persona: ${persona}
Additional context: ${userContext || "None provided"}

Use your tools to:
1. Get the latest news about ${company}
2. Search for "${company} ${role} challenges" or relevant strategic context
3. Check job postings to infer what they're building and where they're struggling
4. If you can guess their domain (e.g. hubspot.com), fetch their homepage for tech/product signals

Be thorough. Make 3-5 tool calls minimum before generating the final JSON.`;

  const messages = [{ role: "user", content: userMessage }];
  const toolCallLog = [];

  let iterations = 0;
  const MAX_ITERATIONS = 6;

  while (iterations < MAX_ITERATIONS) {
    const response = await client.messages.create({
      model: "claude-opus-4-8",
      max_tokens: 4096,
      system: systemPrompt,
      tools: TOOLS,
      messages,
    });

    if (response.stop_reason === "end_turn") {
      const textBlock = response.content.find((b) => b.type === "text");
      if (textBlock) {
        // Log tool calls for transparency
        return { raw: textBlock.text, toolCalls: toolCallLog };
      }
      break;
    }

    if (response.stop_reason === "tool_use") {
      // Add assistant's response (including tool_use blocks)
      messages.push({ role: "assistant", content: response.content });

      // Execute all tool calls in parallel
      const toolUseBlocks = response.content.filter((b) => b.type === "tool_use");
      const toolResults = await Promise.all(
        toolUseBlocks.map(async (block) => {
          const result = await executeTool(block.name, block.input);
          toolCallLog.push({ tool: block.name, input: block.input, resultLength: result.length });
          return {
            type: "tool_result",
            tool_use_id: block.id,
            content: result,
          };
        })
      );

      messages.push({ role: "user", content: toolResults });
    }

    iterations++;
  }

  throw new Error("Research loop did not complete in time.");
}

// ─── Parse + Structure Output ────────────────────────────────────────────────
function parseResearchOutput(raw) {
  try {
    // Strip any markdown fences if Claude added them
    const cleaned = raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
    return JSON.parse(cleaned);
  } catch (e) {
    // Fallback: extract JSON from the text
    const jsonMatch = raw.match(/\{[\s\S]+\}/);
    if (jsonMatch) {
      try {
        return JSON.parse(jsonMatch[0]);
      } catch {}
    }
    // Return degraded structure
    return {
      signals: [],
      news_items: [],
      company_snapshot: raw.substring(0, 500),
      what_matters_to_role: [],
      pain_points: [],
      openers: [],
      likely_objections: [],
      win_condition: "",
      confidence_score: 30,
      data_quality: "low",
      research_sources: [],
      parse_error: true,
    };
  }
}

// ─── Lambda Handler ───────────────────────────────────────────────────────────
exports.handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers, body: "" };
  }
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const { company, role, name = "", product, persona, context = "" } = body;

    if (!company || !role || !product) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "Missing required fields: company, role, product" }),
      };
    }

    const startTime = Date.now();
    const { raw, toolCalls } = await runAgenticResearch(company, role, name, product, persona, context);
    const structured = parseResearchOutput(raw);
    const elapsed = Date.now() - startTime;

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        ...structured,
        _meta: {
          tool_calls: toolCalls.length,
          tools_used: [...new Set(toolCalls.map((t) => t.tool))],
          elapsed_ms: elapsed,
          model: "claude-opus-4-8",
        },
      }),
    };
  } catch (e) {
    console.error("BDR Research error:", e);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: e.message || "Research pipeline failed" }),
    };
  }
};
