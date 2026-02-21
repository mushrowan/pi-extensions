/**
 * web-search: search the web from pi
 *
 * backends: exa (default, works out of the box via public MCP endpoint),
 * searxng (self-hosted), brave (api key), google PSE (api key + cx)
 *
 * config via ~/.pi/agent/web-search.json or env vars:
 *   SEARXNG_BASE_URL, BRAVE_SEARCH_API_KEY,
 *   GOOGLE_SEARCH_API_KEY, GOOGLE_SEARCH_CX
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	formatSize,
	truncateHead,
} from "@mariozechner/pi-coding-agent";
import { StringEnum } from "@mariozechner/pi-ai";
import { Text } from "@mariozechner/pi-tui";
import { Type } from "@sinclair/typebox";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// ── config ───────────────────────────────────────────────────────────────────

interface Config {
	searxng?: { baseUrl: string };
	brave?: { apiKey: string };
	google?: { apiKey: string; cx: string };
}

function loadConfig(): Config {
	const configPath = join(homedir(), ".pi", "agent", "web-search.json");
	let file: any = {};

	if (existsSync(configPath)) {
		try {
			file = JSON.parse(readFileSync(configPath, "utf-8"));
		} catch {}
	}

	const config: Config = {};

	const searxngUrl = process.env.SEARXNG_BASE_URL || file.searxng?.baseUrl;
	if (searxngUrl) config.searxng = { baseUrl: searxngUrl.replace(/\/$/, "") };

	const braveKey = process.env.BRAVE_SEARCH_API_KEY || file.brave?.apiKey;
	if (braveKey) config.brave = { apiKey: braveKey };

	const googleKey = process.env.GOOGLE_SEARCH_API_KEY || file.google?.apiKey;
	const googleCx = process.env.GOOGLE_SEARCH_CX || file.google?.cx;
	if (googleKey && googleCx) config.google = { apiKey: googleKey, cx: googleCx };

	return config;
}

// ── types ────────────────────────────────────────────────────────────────────

interface SearchResult {
	title: string;
	url: string;
	snippet: string;
}

interface SearchDetails {
	query: string;
	engine: string;
	resultCount: number;
	dateRange?: string;
}

type Engine = "exa" | "searxng" | "brave" | "google";
type DateRange = "day" | "week" | "month" | "year";

function relaySignal(signal?: AbortSignal): AbortSignal | undefined {
	if (!signal) return undefined;
	const ac = new AbortController();
	signal.addEventListener("abort", () => ac.abort(signal.reason), { once: true });
	if (signal.aborted) ac.abort(signal.reason);
	return ac.signal;
}

// ── exa (via public MCP endpoint) ────────────────────────────────────────────

const EXA_MCP_URL = "https://mcp.exa.ai/mcp";

interface ExaMcpResponse {
	jsonrpc: string;
	result: {
		content: Array<{ type: string; text: string }>;
	};
}

async function searchExa(
	query: string,
	numResults: number,
	signal?: AbortSignal,
): Promise<{ results: string; error?: string }> {
	const body = {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: {
			name: "web_search_exa",
			arguments: {
				query,
				type: "auto",
				numResults,
				livecrawl: "fallback",
			},
		},
	};

	const response = await fetch(EXA_MCP_URL, {
		method: "POST",
		headers: {
			"accept": "application/json, text/event-stream",
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
		signal,
	});

	if (!response.ok) {
		const text = await response.text();
		return { results: "", error: `exa HTTP ${response.status}: ${text.slice(0, 200)}` };
	}

	const responseText = await response.text();

	// response is SSE format
	for (const line of responseText.split("\n")) {
		if (!line.startsWith("data: ")) continue;
		const data: ExaMcpResponse = JSON.parse(line.substring(6));
		if (data.result?.content?.length > 0) {
			return { results: data.result.content[0].text };
		}
	}

	return { results: "", error: "no results from exa" };
}

// ── searxng ──────────────────────────────────────────────────────────────────

async function searchSearxng(
	baseUrl: string,
	query: string,
	dateRange?: DateRange,
	signal?: AbortSignal,
): Promise<{ results: SearchResult[]; error?: string }> {
	const params = new URLSearchParams({
		q: query,
		format: "json",
		categories: "general",
	});
	if (dateRange) params.set("time_range", dateRange);

	const response = await fetch(`${baseUrl}/search?${params}`, {
		headers: { accept: "application/json" },
		signal,
	});

	if (!response.ok) throw new Error(`HTTP ${response.status}`);

	const data = await response.json();
	return {
		results: (data.results as any[]).map((r) => ({
			title: r.title,
			url: r.url,
			snippet: r.content ?? "",
		})),
	};
}

// ── brave ────────────────────────────────────────────────────────────────────

const BRAVE_FRESHNESS: Record<DateRange, string> = {
	day: "pd", week: "pw", month: "pm", year: "py",
};

async function searchBrave(
	apiKey: string,
	query: string,
	dateRange?: DateRange,
	signal?: AbortSignal,
): Promise<{ results: SearchResult[]; error?: string }> {
	const params = new URLSearchParams({ q: query, count: "20" });
	if (dateRange) params.set("freshness", BRAVE_FRESHNESS[dateRange]);

	const response = await fetch(
		`https://api.search.brave.com/res/v1/web/search?${params}`,
		{
			headers: {
				accept: "application/json",
				"x-subscription-token": apiKey,
			},
			signal,
		},
	);

	if (!response.ok) {
		const body = await response.text().catch(() => "");
		return { results: [], error: `brave HTTP ${response.status}: ${body.slice(0, 200)}` };
	}

	const data = await response.json();
	return {
		results: (data.web?.results ?? []).map((r: any) => ({
			title: r.title,
			url: r.url,
			snippet: r.description ?? "",
		})),
	};
}

// ── google PSE ───────────────────────────────────────────────────────────────

const GOOGLE_DATE_RESTRICT: Record<DateRange, string> = {
	day: "d1", week: "w1", month: "m1", year: "y1",
};

async function searchGoogle(
	apiKey: string,
	cx: string,
	query: string,
	dateRange?: DateRange,
	signal?: AbortSignal,
): Promise<{ results: SearchResult[]; error?: string }> {
	const params = new URLSearchParams({ key: apiKey, cx, q: query, num: "10" });
	if (dateRange) params.set("dateRestrict", GOOGLE_DATE_RESTRICT[dateRange]);

	const response = await fetch(
		`https://www.googleapis.com/customsearch/v1?${params}`,
		{ headers: { accept: "application/json" }, signal },
	);

	if (!response.ok) {
		const body = await response.text().catch(() => "");
		return { results: [], error: `google HTTP ${response.status}: ${body.slice(0, 200)}` };
	}

	const data = await response.json();
	return {
		results: (data.items ?? []).map((r: any) => ({
			title: r.title,
			url: r.link,
			snippet: r.snippet ?? "",
		})),
	};
}

// ── formatting ───────────────────────────────────────────────────────────────

function formatResults(results: SearchResult[]): string {
	if (results.length === 0) return "no results found";
	return results
		.map((r, i) => {
			let entry = `${i + 1}. ${r.title}\n   ${r.url}`;
			if (r.snippet) entry += `\n   ${r.snippet}`;
			return entry;
		})
		.join("\n\n");
}

// ── extension ────────────────────────────────────────────────────────────────

export default function (pi: ExtensionAPI) {
	const config = loadConfig();

	const available: Engine[] = ["exa"];
	if (config.searxng) available.push("searxng");
	if (config.brave) available.push("brave");
	if (config.google) available.push("google");

	const engineNote = `available engines: ${available.join(", ")}`;
	const year = new Date().getFullYear();

	pi.registerTool({
		name: "web_search",
		label: "Search",
		description:
			`Search the web and return a list of results with titles, URLs, and snippets. ${engineNote}. ` +
			`Query operators: site:example.com restricts to a domain, filetype:pdf filters by type, ` +
			`"exact phrase" for exact matches, -word to exclude terms, intitle: and inurl: for targeted searches. ` +
			`Use dateRange to restrict results to recent content (not supported by exa). ` +
			`Exa (default) works out of the box with no config, returns content-rich results via AI search. ` +
			`SearXNG requires a self-hosted instance (set SEARXNG_BASE_URL). ` +
			`Brave has its own independent index (free tier: 2000 queries/month). ` +
			`Google PSE uses Google's official Custom Search API. ` +
			`The current year is ${year}. Use this year when searching for recent information or current events.`,
		parameters: Type.Object({
			query: Type.String({
				description:
					'search query. supports operators: site:example.com, filetype:pdf, "exact phrase", -exclude, intitle:word, inurl:word',
			}),
			engine: StringEnum(
				["exa", "searxng", "brave", "google"] as const,
				{ description: `search engine to use. ${engineNote}` },
			),
			dateRange: Type.Optional(
				StringEnum(["day", "week", "month", "year"] as const, {
					description: "restrict results to a time period (not supported by exa)",
				}),
			),
		}),

		async execute(_toolCallId, params, signal) {
			const { query, engine, dateRange } = params;
			const sig = relaySignal(signal);

			// exa returns pre-formatted content, not structured results
			if (engine === "exa") {
				try {
					const exa = await searchExa(query, 8, sig);
					if (exa.error) {
						return {
							content: [{ type: "text", text: `search failed: ${exa.error}` }],
							details: { query, engine, resultCount: 0 } as SearchDetails,
							isError: true,
						};
					}

					const truncation = truncateHead(exa.results, {
						maxLines: DEFAULT_MAX_LINES,
						maxBytes: DEFAULT_MAX_BYTES,
					});

					return {
						content: [{ type: "text", text: truncation.content }],
						details: { query, engine, resultCount: -1 } as SearchDetails,
					};
				} catch (err: any) {
					return {
						content: [{ type: "text", text: `search failed: ${err.message}` }],
						details: { query, engine, resultCount: 0 } as SearchDetails,
						isError: true,
					};
				}
			}

			let result: { results: SearchResult[]; error?: string };

			switch (engine) {
				case "searxng":
					if (!config.searxng) {
						return {
							content: [{ type: "text", text: "searxng not configured. set SEARXNG_BASE_URL or add searxng.baseUrl to ~/.pi/agent/web-search.json. requires a self-hosted instance" }],
							details: { query, engine, resultCount: 0, dateRange } as SearchDetails,
							isError: true,
						};
					}
					try {
						result = await searchSearxng(config.searxng.baseUrl, query, dateRange, sig);
					} catch (err: any) {
						result = { results: [], error: `searxng: ${err.message}` };
					}
					break;
				case "brave":
					if (!config.brave) {
						return {
							content: [{ type: "text", text: "brave not configured. set BRAVE_SEARCH_API_KEY or add brave.apiKey to ~/.pi/agent/web-search.json. free tier: 2000 queries/month at https://brave.com/search/api/" }],
							details: { query, engine, resultCount: 0, dateRange } as SearchDetails,
							isError: true,
						};
					}
					result = await searchBrave(config.brave.apiKey, query, dateRange, sig);
					break;
				case "google":
					if (!config.google) {
						return {
							content: [{ type: "text", text: "google not configured. set GOOGLE_SEARCH_API_KEY + GOOGLE_SEARCH_CX or add google.apiKey + google.cx to ~/.pi/agent/web-search.json" }],
							details: { query, engine, resultCount: 0, dateRange } as SearchDetails,
							isError: true,
						};
					}
					result = await searchGoogle(config.google.apiKey, config.google.cx, query, dateRange, sig);
					break;
			}

			if (result!.error) {
				return {
					content: [{ type: "text", text: `search failed: ${result!.error}` }],
					details: { query, engine, resultCount: 0, dateRange } as SearchDetails,
					isError: true,
				};
			}

			const text = formatResults(result!.results);
			const truncation = truncateHead(text, {
				maxLines: DEFAULT_MAX_LINES,
				maxBytes: DEFAULT_MAX_BYTES,
			});

			return {
				content: [{ type: "text", text: truncation.content }],
				details: {
					query,
					engine,
					resultCount: result!.results.length,
					dateRange,
				} as SearchDetails,
			};
		},

		renderCall(args, theme) {
			let text = theme.fg("toolTitle", theme.bold("search "));
			text += theme.fg("accent", args.query);
			const meta: string[] = [];
			if (args.engine) meta.push(args.engine);
			if (args.dateRange) meta.push(args.dateRange);
			if (meta.length) text += theme.fg("dim", ` (${meta.join(", ")})`);
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded, isPartial }, theme) {
			if (isPartial) return new Text(theme.fg("warning", "searching\u2026"), 0, 0);

			const details = result.details as SearchDetails | undefined;
			if (!details) {
				const c = result.content[0];
				return new Text(
					c?.type === "text" ? c.text : theme.fg("dim", "no content"),
					0, 0,
				);
			}

			if (result.isError) {
				const c = result.content[0];
				return new Text(
					theme.fg("error", c?.type === "text" ? c.text : "search failed"),
					0, 0,
				);
			}

			let text: string;
			if (details.resultCount === -1) {
				// exa returns pre-formatted content, no count
				text = theme.fg("success", "results");
			} else {
				text = theme.fg("success", `${details.resultCount} results`);
			}
			text += theme.fg("dim", ` via ${details.engine}`);
			if (details.dateRange) text += theme.fg("dim", ` (past ${details.dateRange})`);

			if (expanded) {
				const c = result.content[0];
				if (c?.type === "text") {
					const lines = c.text.split("\n").slice(0, 40);
					for (const line of lines) text += `\n${theme.fg("dim", line)}`;
					if (c.text.split("\n").length > 40) text += `\n${theme.fg("muted", "\u2026")}`;
				}
			}

			return new Text(text, 0, 0);
		},
	});
}
