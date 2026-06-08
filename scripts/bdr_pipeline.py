"""
bdr_pipeline.py
────────────────────────────────────────────────────────────────────────────────
Full Python BDR enrichment pipeline.

Can run as:
  1. Standalone CLI:    python bdr_pipeline.py --company Rippling --role "VP Sales"
  2. FastAPI server:    uvicorn bdr_pipeline:app --port 8000 --reload
  3. Imported module:   from bdr_pipeline import BDRPipeline

Install:
    pip install anthropic requests beautifulsoup4 feedparser fastapi uvicorn rich

────────────────────────────────────────────────────────────────────────────────
"""

import os
import re
import json
import time
import argparse
import urllib.parse
from datetime import datetime, timedelta
from typing import Optional
from dataclasses import dataclass, field, asdict

import requests
from bs4 import BeautifulSoup
import feedparser
import anthropic

try:
    from rich.console import Console
    from rich.table import Table
    from rich.panel import Panel
    from rich.progress import Progress, SpinnerColumn, TextColumn
    console = Console()
    RICH = True
except ImportError:
    RICH = False

# ─── Data Models ─────────────────────────────────────────────────────────────

@dataclass
class Signal:
    type: str          # funding | hiring | news | product | risk | tech
    label: str         # short chip label
    detail: str        # 1-sentence detail
    relevance: str     # why this matters to the seller
    confidence: float  # 0-1

@dataclass
class NewsItem:
    headline: str
    date: str
    source: str

@dataclass
class ResearchResult:
    company: str
    signals: list = field(default_factory=list)
    news_items: list = field(default_factory=list)
    company_snapshot: str = ""
    what_matters_to_role: list = field(default_factory=list)
    pain_points: list = field(default_factory=list)
    openers: list = field(default_factory=list)
    likely_objections: list = field(default_factory=list)
    win_condition: str = ""
    confidence_score: int = 0
    data_quality: str = "low"
    research_sources: list = field(default_factory=list)
    elapsed_seconds: float = 0.0
    tool_calls: int = 0

# ─── Web Data Fetchers ────────────────────────────────────────────────────────

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/120.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}

def fetch_company_news(company_name: str, topic: str = "", limit: int = 8) -> list[dict]:
    """Fetch real news from Google News RSS — no API key needed."""
    query = f"{company_name} {topic}".strip()
    url = f"https://news.google.com/rss/search?q={urllib.parse.quote(query)}&hl=en-US&gl=US&ceid=US:en"
    try:
        feed = feedparser.parse(url)
        items = []
        for entry in feed.entries[:limit]:
            # Parse date
            pub = ""
            if hasattr(entry, "published_parsed") and entry.published_parsed:
                dt = datetime(*entry.published_parsed[:6])
                if dt > datetime.now() - timedelta(days=180):
                    pub = dt.strftime("%b %d, %Y")
                else:
                    continue  # Skip old news
            items.append({
                "headline": entry.get("title", "").strip(),
                "date": pub,
                "source": entry.get("source", {}).get("title", "") if hasattr(entry, "source") else "",
                "summary": BeautifulSoup(entry.get("summary", ""), "html.parser").get_text()[:200],
            })
        return items
    except Exception as e:
        return []


def fetch_homepage_signals(domain: str) -> dict:
    """Scrape a company homepage for tech stack, messaging, and product signals."""
    domain = domain.lstrip("https://").lstrip("http://").rstrip("/")
    url = f"https://{domain}"
    signals = {}
    try:
        resp = requests.get(url, headers=HEADERS, timeout=10, allow_redirects=True)
        soup = BeautifulSoup(resp.text, "html.parser")

        # Messaging
        meta_desc = soup.find("meta", attrs={"name": "description"})
        og_desc = soup.find("meta", attrs={"property": "og:description"})
        signals["meta_description"] = meta_desc["content"] if meta_desc else ""
        signals["og_description"] = og_desc["content"] if og_desc else ""
        signals["title"] = soup.title.string.strip() if soup.title else ""
        signals["headings"] = [h.get_text().strip() for h in soup.find_all("h1")[:3] if h.get_text().strip()]

        # Tech stack detection (GTM, analytics, CRM tools)
        page_text = resp.text.lower()
        tech_map = {
            "Salesforce": ["salesforce", "force.com"],
            "HubSpot": ["hubspot"],
            "Marketo": ["marketo"],
            "Outreach": ["outreach.io"],
            "SalesLoft": ["salesloft"],
            "Segment": ["segment.com/analytics"],
            "Intercom": ["intercom.io", "widget.intercom"],
            "Mixpanel": ["mixpanel"],
            "Amplitude": ["amplitude.com"],
            "Drift": ["drift.com"],
            "Clearbit": ["clearbit"],
            "ZoomInfo": ["zoominfo"],
        }
        signals["tech_stack"] = [k for k, patterns in tech_map.items()
                                   if any(p in page_text for p in patterns)]

        # Headcount hints
        emp_match = re.search(r"(\d[\d,]+)\s*(?:employees?|people|professionals)", resp.text, re.I)
        signals["employee_hint"] = emp_match.group(0) if emp_match else ""

        # Pricing signals (public pricing page = self-serve / PLG motion)
        signals["has_pricing"] = "/pricing" in resp.text.lower()
        signals["has_demo"] = bool(re.search(r"book a demo|request a demo|schedule a demo", resp.text, re.I))

        return signals
    except Exception as e:
        return {"error": str(e)}


def search_jobs(company_name: str, department: str = "sales") -> list[dict]:
    """Search job boards for hiring signals."""
    queries = [
        f'site:greenhouse.io "{company_name}" {department}',
        f'site:lever.co "{company_name}" {department}',
        f'"{company_name}" {department} manager director jobs',
    ]
    results = []
    for query in queries[:1]:  # Limit to first query to avoid rate limiting
        try:
            url = f"https://lite.duckduckgo.com/lite/?q={urllib.parse.quote(query)}"
            resp = requests.get(url, headers=HEADERS, timeout=8)
            soup = BeautifulSoup(resp.text, "html.parser")
            for link in soup.find_all("a", class_="result-link")[:5]:
                title = link.get_text().strip()
                if any(kw in title.lower() for kw in ["manager", "director", "head", "vp", "lead", "specialist"]):
                    results.append({"title": title, "source": "job_board"})
        except Exception:
            pass
    return results


def web_search(query: str, limit: int = 5) -> list[dict]:
    """Web search via Brave API (if key set) or DuckDuckGo fallback."""
    brave_key = os.getenv("BRAVE_API_KEY")
    if brave_key:
        try:
            resp = requests.get(
                "https://api.search.brave.com/res/v1/web/search",
                params={"q": query, "count": limit},
                headers={"X-Subscription-Token": brave_key, "Accept": "application/json"},
                timeout=10,
            )
            data = resp.json()
            return [{"title": r["title"], "snippet": r.get("description", ""), "url": r["url"]}
                    for r in data.get("web", {}).get("results", [])[:limit]]
        except Exception:
            pass

    # Fallback: DDG Lite
    try:
        url = f"https://lite.duckduckgo.com/lite/?q={urllib.parse.quote(query)}"
        resp = requests.get(url, headers=HEADERS, timeout=8)
        soup = BeautifulSoup(resp.text, "html.parser")
        results = []
        links = soup.find_all("a", class_="result-link")
        snippets = soup.find_all("td", class_="result-snippet")
        for i, (link, snip) in enumerate(zip(links[:limit], snippets[:limit])):
            results.append({
                "title": link.get_text().strip(),
                "snippet": snip.get_text().strip()[:300],
                "url": link.get("href", ""),
            })
        return results
    except Exception:
        return []


# ─── Claude Tool Definitions ──────────────────────────────────────────────────

CLAUDE_TOOLS = [
    {
        "name": "get_company_news",
        "description": "Fetch recent news headlines about a company from Google News RSS. Use to find funding, launches, exec changes, expansions.",
        "input_schema": {
            "type": "object",
            "properties": {
                "company_name": {"type": "string"},
                "topic": {"type": "string", "description": "Optional: 'funding', 'expansion', 'hiring', 'product'"},
            },
            "required": ["company_name"],
        },
    },
    {
        "name": "fetch_company_homepage",
        "description": "Scrape company homepage for tech stack, product signals, employee hints, and messaging.",
        "input_schema": {
            "type": "object",
            "properties": {
                "domain": {"type": "string", "description": "e.g. 'rippling.com' or 'hubspot.com'"},
            },
            "required": ["domain"],
        },
    },
    {
        "name": "search_jobs",
        "description": "Find job postings to infer hiring intent, team growth areas, and pain points.",
        "input_schema": {
            "type": "object",
            "properties": {
                "company_name": {"type": "string"},
                "department": {"type": "string"},
            },
            "required": ["company_name", "department"],
        },
    },
    {
        "name": "web_search",
        "description": "General web search. Use for funding info, strategic context, news, leadership changes.",
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
            },
            "required": ["query"],
        },
    },
]

def execute_tool(name: str, inp: dict) -> str:
    """Route tool call to the appropriate Python function."""
    if name == "get_company_news":
        results = fetch_company_news(inp["company_name"], inp.get("topic", ""))
        return json.dumps(results) if results else f"No news found for {inp['company_name']}"
    elif name == "fetch_company_homepage":
        return json.dumps(fetch_homepage_signals(inp["domain"]))
    elif name == "search_jobs":
        results = search_jobs(inp["company_name"], inp.get("department", "sales"))
        return json.dumps(results) if results else "No job postings found"
    elif name == "web_search":
        results = web_search(inp["query"])
        return json.dumps(results) if results else "No search results"
    else:
        return f"Unknown tool: {name}"


# ─── Main BDR Pipeline ────────────────────────────────────────────────────────

class BDRPipeline:
    def __init__(self, api_key: Optional[str] = None):
        self.client = anthropic.Anthropic(api_key=api_key or os.environ["ANTHROPIC_API_KEY"])

    def research(
        self,
        company: str,
        role: str,
        product: str,
        persona: str = "",
        name: str = "",
        context: str = "",
    ) -> ResearchResult:
        """
        Run the full agentic research pipeline.
        Returns a structured ResearchResult with real signals.
        """
        start = time.time()
        result = ResearchResult(company=company)
        tool_call_count = 0

        system = f"""You are an elite B2B sales intelligence analyst. Research "{company}" using your tools,
then produce a JSON intel brief for a rep selling "{product}" to their {role}.

CRITICAL:
- Make at least 3 tool calls BEFORE generating output
- Only state what the tools actually returned — no hallucination
- Prioritise signals from the last 6 months
- Make every insight directly relevant to what the seller is selling

After researching, output ONLY this JSON structure:
{{
  "signals": [
    {{"type": "funding|hiring|news|product|risk|tech", "label": "short chip", "detail": "1 sentence", "relevance": "why this matters", "confidence": 0.0-1.0}}
  ],
  "news_items": [{{"headline": "...", "date": "...", "source": "..."}}],
  "company_snapshot": "2-3 sentence factual summary",
  "what_matters_to_role": ["priority 1", "priority 2", "priority 3"],
  "pain_points": ["pain 1 tied to what we sell", "pain 2"],
  "openers": ["specific question 1", "specific question 2"],
  "likely_objections": [{{"objection": "...", "counter": "..."}}],
  "win_condition": "what success looks like for this person",
  "confidence_score": 0-100,
  "data_quality": "high|medium|low",
  "research_sources": ["source 1", ...]
}}"""

        messages = [{
            "role": "user",
            "content": f"""Research company: "{company}"
Prospect: {f"{name}, " if name else ""}{role}
What we sell: {product}
Our ICP: {persona or "not specified"}
Additional context: {context or "none"}

Tools to use:
1. get_company_news("{company}") — get recent news
2. web_search("{company} {role} challenges 2024 2025") — strategic context
3. search_jobs("{company}", "sales") — hiring signals
4. fetch_company_homepage("{self._guess_domain(company)}") — tech/product signals if domain is likely known

Make all 4 calls, then output the JSON."""
        }]

        iterations = 0
        MAX_ITER = 6

        while iterations < MAX_ITER:
            response = self.client.messages.create(
                model="claude-opus-4-8",
                max_tokens=4096,
                system=system,
                tools=CLAUDE_TOOLS,
                messages=messages,
            )

            if response.stop_reason == "end_turn":
                text_block = next((b for b in response.content if b.type == "text"), None)
                if text_block:
                    parsed = self._parse_json_output(text_block.text)
                    # Merge parsed data into result
                    result.signals = parsed.get("signals", [])
                    result.news_items = parsed.get("news_items", [])
                    result.company_snapshot = parsed.get("company_snapshot", "")
                    result.what_matters_to_role = parsed.get("what_matters_to_role", [])
                    result.pain_points = parsed.get("pain_points", [])
                    result.openers = parsed.get("openers", [])
                    result.likely_objections = parsed.get("likely_objections", [])
                    result.win_condition = parsed.get("win_condition", "")
                    result.confidence_score = parsed.get("confidence_score", 50)
                    result.data_quality = parsed.get("data_quality", "medium")
                    result.research_sources = parsed.get("research_sources", [])
                break

            if response.stop_reason == "tool_use":
                messages.append({"role": "assistant", "content": response.content})
                tool_results = []
                for block in response.content:
                    if block.type == "tool_use":
                        tool_result = execute_tool(block.name, block.input)
                        tool_call_count += 1
                        tool_results.append({
                            "type": "tool_result",
                            "tool_use_id": block.id,
                            "content": tool_result,
                        })
                messages.append({"role": "user", "content": tool_results})

            iterations += 1

        result.elapsed_seconds = round(time.time() - start, 2)
        result.tool_calls = tool_call_count
        return result

    def generate_outreach(
        self,
        research: ResearchResult,
        product: str,
        tone: str = "direct and conversational",
        cta: str = "15-minute call this week",
        hook: str = "",
    ) -> dict:
        """
        Generate email + LinkedIn + call script using the enriched research.
        Runs parallel generation calls and applies quality scoring.
        """
        top_signals = [s for s in research.signals if s.get("type") in ["hiring", "funding", "news", "product"]][:2]
        signal_context = "\n".join([f"- {s['label']}: {s['detail']} (relevance: {s['relevance']})"
                                     for s in top_signals]) if top_signals else ""

        # Build shared context block
        context = f"""Company: {research.company}
Company snapshot: {research.company_snapshot}
Key signals: {signal_context or "See pain points"}
Core pain points: {"; ".join(research.pain_points[:2]) if research.pain_points else ""}
Personalization hook: {hook or (top_signals[0]["detail"] if top_signals else "ICP pain point")}
Tone: {tone}
CTA: {cta}
What we sell: {product}"""

        # Email
        email_prompt = f"""{context}

Write ONE cold email. Output only the email with "Subject: [subject]" then a blank line then the body.
Rules: 70-90 words. Lead with pain or the hook. No "I hope this finds you well." No "My name is." One CTA."""

        # LinkedIn
        li_prompt = f"""{context}

Write a LinkedIn connection note for this prospect. 300 chars max.
Reference {top_signals[0]["label"] if top_signals else "their company"} specifically.
No "I'd love to connect." No "I came across your profile." Sound like a real person.
Output only the message text."""

        # Call script
        call_prompt = f"""{context}

Write a cold call script with four sections:
## Opener (20 seconds)
## Transition (if they say go ahead)
## Discovery Question
## Voicemail (15 seconds if no answer)

Anchor the opener to: {top_signals[0]["detail"] if top_signals else research.company_snapshot[:100] or "their role"}"""

        # Generate all three (sequential in Python; use asyncio for parallel if needed)
        results = {}
        for key, prompt in [("email", email_prompt), ("linkedin", li_prompt), ("call_script", call_prompt)]:
            resp = self.client.messages.create(
                model="claude-sonnet-4-6",
                max_tokens=600,
                messages=[{"role": "user", "content": prompt}],
            )
            results[key] = resp.content[0].text.strip()

        # Score the email
        score_resp = self.client.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=100,
            messages=[{
                "role": "user",
                "content": f"""Score this cold email 0-100. Return JSON: {{"score": n, "fix": "one improvement"}}

{results["email"]}""",
            }],
        )
        try:
            score_data = json.loads(score_resp.content[0].text.replace("```json", "").replace("```", "").strip())
            results["quality_score"] = score_data.get("score", 70)
            results["quality_fix"] = score_data.get("fix", "")
        except Exception:
            results["quality_score"] = 70
            results["quality_fix"] = ""

        return results

    def handle_objection(self, objection: str, product: str, company: str = "",
                          role: str = "", stage: str = "discovery", signals: list = None) -> dict:
        """Context-aware objection handling using classified playbooks."""
        # Classify
        cls_resp = self.client.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=20,
            messages=[{"role": "user", "content": f'Classify: "{objection}". Reply with ONE word: timing, competition, budget, authority, interest'}],
        )
        category = cls_resp.content[0].text.strip().lower()
        if category not in ("timing", "competition", "budget", "authority", "interest"):
            category = "interest"

        PLAYBOOKS = {
            "timing":      ("budget cycle / initiative in flight / soft no", "anchor to cost of waiting, ask what changes next quarter"),
            "competition": ("no differentiated value seen / switching cost fear", "explore the gap, find what current solution doesn't solve"),
            "budget":      ("ROI unclear / wrong champion / budget not allocated", "quantify the problem cost, find the budget owner"),
            "authority":   ("gatekeeper / need more stakeholders", "map the decision process, get a multi-thread intro"),
            "interest":    ("messaging didn't land / wrong timing / polite brush-off", "probe the real reason, try a different angle"),
        }
        root, moves = PLAYBOOKS[category]

        prompt = f"""Sales objection coaching. Be specific — not generic advice.

Context: Selling "{product}" | Prospect: {role or "the prospect"} at {company or "the company"} | Stage: {stage}
Objection: "{objection}"
Category: {category} | Root cause: {root} | Winning moves: {moves}
Signals about this company: {", ".join([s["label"] for s in (signals or [])[:3]]) or "none"}

Return JSON:
{{
  "objection_type": "{category}",
  "real_meaning": "what they're actually saying (1-2 sentences)",
  "response": "verbatim or near-verbatim response (3-5 sentences, acknowledge then reframe, specific to {company or 'their situation'})",
  "move_forward_question": "the one question that uncovers the real blocker",
  "dont_do": ["mistake 1 specific to this objection + stage", "mistake 2"],
  "if_they_push_back": "one-line contingency",
  "confidence_signal": "small thing to offer that reduces risk"
}}"""

        resp = self.client.messages.create(
            model="claude-sonnet-4-6",
            max_tokens=600,
            messages=[{"role": "user", "content": prompt}],
        )
        try:
            cleaned = resp.content[0].text.replace("```json", "").replace("```", "").strip()
            result = json.loads(cleaned)
        except Exception:
            match = re.search(r"\{[\s\S]+\}", resp.content[0].text)
            result = json.loads(match.group(0)) if match else {"response": resp.content[0].text}

        return result

    @staticmethod
    def _guess_domain(company_name: str) -> str:
        """Guess the company's domain from name."""
        # Very simple heuristic — Claude is better at this but this helps the tool call
        slug = company_name.lower().replace(" ", "").replace(",", "").replace(".", "")
        return f"{slug}.com"

    @staticmethod
    def _parse_json_output(text: str) -> dict:
        """Robustly parse JSON from Claude's output."""
        cleaned = text.replace("```json", "").replace("```", "").strip()
        try:
            return json.loads(cleaned)
        except Exception:
            match = re.search(r"\{[\s\S]+\}", cleaned)
            if match:
                try:
                    return json.loads(match.group(0))
                except Exception:
                    pass
        return {}


# ─── FastAPI Server ───────────────────────────────────────────────────────────

try:
    from fastapi import FastAPI, HTTPException
    from fastapi.middleware.cors import CORSMiddleware
    from pydantic import BaseModel

    app = FastAPI(title="BDR Pipeline API", version="1.0")
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
    pipeline = BDRPipeline()

    class ResearchRequest(BaseModel):
        company: str
        role: str
        product: str
        persona: str = ""
        name: str = ""
        context: str = ""

    class GenerateRequest(BaseModel):
        company: str
        role: str
        product: str
        persona: str = ""
        signals: list = []
        snapshot: str = ""
        pain_points: list = []
        openers: list = []
        tone: str = "direct and conversational"
        cta: str = "15-minute call this week"
        hook: str = ""

    class ObjectionRequest(BaseModel):
        objection: str
        product: str
        company: str = ""
        role: str = ""
        stage: str = "discovery call"
        signals: list = []

    @app.post("/bdr-research")
    async def api_research(req: ResearchRequest):
        result = pipeline.research(
            company=req.company, role=req.role, product=req.product,
            persona=req.persona, name=req.name, context=req.context,
        )
        return asdict(result)

    @app.post("/bdr-generate")
    async def api_generate(req: GenerateRequest):
        research = ResearchResult(
            company=req.company,
            signals=req.signals,
            company_snapshot=req.snapshot,
            pain_points=req.pain_points,
            openers=req.openers,
        )
        return pipeline.generate_outreach(
            research=research, product=req.product,
            tone=req.tone, cta=req.cta, hook=req.hook,
        )

    @app.post("/bdr-objection")
    async def api_objection(req: ObjectionRequest):
        return pipeline.handle_objection(
            objection=req.objection, product=req.product,
            company=req.company, role=req.role,
            stage=req.stage, signals=req.signals,
        )

    @app.get("/health")
    async def health():
        return {"status": "ok", "version": "1.0"}

except ImportError:
    app = None


# ─── CLI ──────────────────────────────────────────────────────────────────────

def cli_main():
    parser = argparse.ArgumentParser(description="BDR Research Pipeline CLI")
    parser.add_argument("--company",  required=True, help="Company to research")
    parser.add_argument("--role",     required=True, help="Prospect role e.g. 'VP Sales'")
    parser.add_argument("--product",  required=True, help="What you sell")
    parser.add_argument("--persona",  default="", help="ICP persona description")
    parser.add_argument("--name",     default="", help="Prospect name (optional)")
    parser.add_argument("--context",  default="", help="Any extra context")
    parser.add_argument("--outreach", action="store_true", help="Also generate outreach after research")
    parser.add_argument("--output",   default="", help="Save JSON result to file")
    args = parser.parse_args()

    p = BDRPipeline()

    if RICH:
        with Progress(SpinnerColumn(), TextColumn("[progress.description]{task.description}"), transient=True) as prog:
            task = prog.add_task(f"[blue]Researching {args.company}...", total=None)
            result = p.research(
                company=args.company, role=args.role, product=args.product,
                persona=args.persona, name=args.name, context=args.context,
            )
            prog.remove_task(task)

        console.print(Panel(f"[bold green]Research complete[/] — {result.tool_calls} tool calls in {result.elapsed_seconds}s", expand=False))

        if result.signals:
            t = Table(title="Signals Found", show_header=True)
            t.add_column("Type", style="cyan", width=10)
            t.add_column("Label", style="bold", width=20)
            t.add_column("Detail", width=40)
            t.add_column("Relevance", width=30)
            for s in result.signals:
                t.add_row(s.get("type",""), s.get("label",""), s.get("detail",""), s.get("relevance",""))
            console.print(t)

        if result.news_items:
            console.print(Panel("\n".join([f"• {n.get('headline','')} ({n.get('date','')})" for n in result.news_items[:5]]), title="Recent News", expand=False))

        console.print(Panel(result.company_snapshot, title="Company Snapshot", expand=False))
        console.print(f"[dim]Data quality: {result.data_quality} | Confidence: {result.confidence_score}/100[/]")

    else:
        print(f"Researching {args.company}...")
        result = p.research(
            company=args.company, role=args.role, product=args.product,
            persona=args.persona, name=args.name, context=args.context,
        )
        print(json.dumps(asdict(result), indent=2))

    if args.outreach:
        if RICH:
            with Progress(SpinnerColumn(), TextColumn("[blue]Generating outreach..."), transient=True) as prog:
                prog.add_task("", total=None)
                outreach = p.generate_outreach(result, args.product)
        else:
            outreach = p.generate_outreach(result, args.product)

        if RICH:
            console.print(Panel(outreach["email"], title=f"Cold Email (score: {outreach.get('quality_score',0)}/100)", expand=False))
            console.print(Panel(outreach["linkedin"], title="LinkedIn Note", expand=False))
        else:
            print("\n=== EMAIL ==="); print(outreach["email"])
            print("\n=== LINKEDIN ==="); print(outreach["linkedin"])

    if args.output:
        output = asdict(result)
        if args.outreach:
            output["outreach"] = outreach
        with open(args.output, "w") as f:
            json.dump(output, f, indent=2)
        print(f"\nSaved to {args.output}")


if __name__ == "__main__":
    cli_main()
