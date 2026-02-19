/**
 * web-search: search the web from pi
 *
 * multiple backends: duckduckgo (no config), searxng (instance url),
 * brave (api key), google programmable search (api key + cx)
 *
 * configure via ~/.pi/agent/web-search.json or env vars:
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
import {
	SafeSearchType,
	SearchTimeType,
	search as ddgSearch,
} from "duck-duck-scrape";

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

type Engine = "duckduckgo" | "searxng" | "brave" | "google";
type DateRange = "day" | "week" | "month" | "year";

function relaySignal(signal?: AbortSignal): AbortSignal | undefined {
	if (!signal) return undefined;
	const ac = new AbortController();
	signal.addEventListener("abort", () => ac.abort(signal.reason), { once: true });
	if (signal.aborted) ac.abort(signal.reason);
	return ac.signal;
}

// ── duckduckgo (via duck-duck-scrape) ────────────────────────────────────────

const DDG_TIME: Record<DateRange, SearchTimeType> = {
	day: SearchTimeType.DAY,
	week: SearchTimeType.WEEK,
	month: SearchTimeType.MONTH,
	year: SearchTimeType.YEAR,
};

async function searchDuckDuckGo(
	query: string,
	dateRange?: DateRange,
): Promise<{ results: SearchResult[]; error?: string }> {
	try {
		const res = await ddgSearch(query, {
			safeSearch: SafeSearchType.MODERATE,
			time: dateRange ? DDG_TIME[dateRange] : undefined,
		});

		if (res.noResults) return { results: [] };

		return {
			results: res.results.map((r) => ({
				title: r.title.replace(/<\/?b>/g, ""),
				url: r.url,
				snippet: r.description.replace(/<\/?b>/g, ""),
			})),
		};
	} catch (err: any) {
		return { results: [], error: `duckduckgo: ${err.message}` };
	}
}

// ── searxng ──────────────────────────────────────────────────────────────────

interface SearxngResult {
	url: string;
	title: string;
	content?: string;
	engine: string;
}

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

	let response: Response;
	try {
		response = await fetch(`${baseUrl}/search?${params}`, {
			headers: { accept: "application/json" },
			signal,
		});
	} catch (err: any) {
		return { results: [], error: `searxng: ${err.message}` };
	}

	if (!response.ok) {
		return { results: [], error: `searxng HTTP ${response.status}` };
	}

	const data = await response.json();
	return {
		results: (data.results as SearxngResult[]).map((r) => ({
			title: r.title,
			url: r.url,
			snippet: r.content ?? "",
		})),
	};
}

// ── brave ────────────────────────────────────────────────────────────────────

const BRAVE_FRESHNESS: Record<DateRange, string> = {
	day: "pd",
	week: "pw",
	month: "pm",
	year: "py",
};

interface BraveWebResult {
	title: string;
	url: string;
	description?: string;
}

async function searchBrave(
	apiKey: string,
	query: string,
	dateRange?: DateRange,
	signal?: AbortSignal,
): Promise<{ results: SearchResult[]; error?: string }> {
	const params = new URLSearchParams({ q: query, count: "20" });
	if (dateRange) params.set("freshness", BRAVE_FRESHNESS[dateRange]);

	let response: Response;
	try {
		response = await fetch(
			`https://api.search.brave.com/res/v1/web/search?${params}`,
			{
				headers: {
					accept: "application/json",
					"x-subscription-token": apiKey,
				},
				signal,
			},
		);
	} catch (err: any) {
		return { results: [], error: `brave: ${err.message}` };
	}

	if (!response.ok) {
		const body = await response.text().catch(() => "");
		return { results: [], error: `brave HTTP ${response.status}: ${body.slice(0, 200)}` };
	}

	const data = await response.json();
	return {
		results: (data.web?.results ?? []).map((r: BraveWebResult) => ({
			title: r.title,
			url: r.url,
			snippet: r.description ?? "",
		})),
	};
}

// ── google programmable search ───────────────────────────────────────────────

const GOOGLE_DATE_RESTRICT: Record<DateRange, string> = {
	day: "d1",
	week: "w1",
	month: "m1",
	year: "y1",
};

interface GoogleItem {
	title: string;
	link: string;
	snippet?: string;
}

async function searchGoogle(
	apiKey: string,
	cx: string,
	query: string,
	dateRange?: DateRange,
	signal?: AbortSignal,
): Promise<{ results: SearchResult[]; error?: string }> {
	const params = new URLSearchParams({ key: apiKey, cx, q: query, num: "10" });
	if (dateRange) params.set("dateRestrict", GOOGLE_DATE_RESTRICT[dateRange]);

	let response: Response;
	try {
		response = await fetch(
			`https://www.googleapis.com/customsearch/v1?${params}`,
			{
				headers: { accept: "application/json" },
				signal,
			},
		);
	} catch (err: any) {
		return { results: [], error: `google: ${err.message}` };
	}

	if (!response.ok) {
		const body = await response.text().catch(() => "");
		return { results: [], error: `google HTTP ${response.status}: ${body.slice(0, 200)}` };
	}

	const data = await response.json();
	return {
		results: (data.items ?? []).map((r: GoogleItem) => ({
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

	const available: string[] = ["duckduckgo"];
	if (config.searxng) available.push("searxng");
	if (config.brave) available.push("brave");
	if (config.google) available.push("google");

	const engineNote =
		available.length > 1
			? `available engines: ${available.join(", ")}`
			: "duckduckgo available by default. configure searxng/brave/google via ~/.pi/agent/web-search.json or env vars";

	pi.registerTool({
		name: "web_search",
		label: "Search",
		description:
			`Search the web and return a list of results with titles, URLs, and snippets. ${engineNote}. ` +
			`Query operators: site:example.com restricts to a domain, filetype:pdf filters by type, ` +
			`"exact phrase" for exact matches, -word to exclude terms, intitle: and inurl: for targeted searches. ` +
			`Use dateRange to restrict results to recent content. ` +
			`DuckDuckGo works without config. SearXNG is a meta engine aggregating Google/Bing/DDG. ` +
			`Brave has its own independent index. Google PSE uses Google's official API.`,
		parameters: Type.Object({
			query: Type.String({
				description:
					'search query. supports operators: site:example.com, filetype:pdf, "exact phrase", -exclude, intitle:word, inurl:word',
			}),
			engine: StringEnum(
				["duckduckgo", "searxng", "brave", "google"] as const,
				{ description: `search engine to use. ${engineNote}` },
			),
			dateRange: Type.Optional(
				StringEnum(["day", "week", "month", "year"] as const, {
					description: "restrict results to a time period",
				}),
			),
		}),

		async execute(_toolCallId, params, signal) {
			const { query, engine, dateRange } = params;
			const sig = relaySignal(signal);

			let result: { results: SearchResult[]; error?: string };

			switch (engine) {
				case "duckduckgo":
					result = await searchDuckDuckGo(query, dateRange);
					break;
				case "searxng":
					if (!config.searxng) {
						return {
							content: [{ type: "text", text: "searxng not configured. set SEARXNG_BASE_URL or add searxng.baseUrl to ~/.pi/agent/web-search.json" }],
							details: { query, engine, resultCount: 0, dateRange } as SearchDetails,
							isError: true,
						};
					}
					result = await searchSearxng(config.searxng.baseUrl, query, dateRange, sig);
					break;
				case "brave":
					if (!config.brave) {
						return {
							content: [{ type: "text", text: "brave not configured. set BRAVE_SEARCH_API_KEY or add brave.apiKey to ~/.pi/agent/web-search.json" }],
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

			if (result.error) {
				return {
					content: [{ type: "text", text: `search failed: ${result.error}` }],
					details: { query, engine, resultCount: 0, dateRange } as SearchDetails,
					isError: true,
				};
			}

			const text = formatResults(result.results);
			const truncation = truncateHead(text, {
				maxLines: DEFAULT_MAX_LINES,
				maxBytes: DEFAULT_MAX_BYTES,
			});

			return {
				content: [{ type: "text", text: truncation.content }],
				details: {
					query,
					engine,
					resultCount: result.results.length,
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
			if (isPartial) return new Text(theme.fg("warning", "searching…"), 0, 0);

			const details = result.details as SearchDetails | undefined;
			if (!details) {
				const content = result.content[0];
				return new Text(
					content?.type === "text" ? content.text : theme.fg("dim", "no content"),
					0, 0,
				);
			}

			if (result.isError) {
				const content = result.content[0];
				return new Text(
					theme.fg("error", content?.type === "text" ? content.text : "search failed"),
					0, 0,
				);
			}

			let text = theme.fg("success", `${details.resultCount} results`);
			text += theme.fg("dim", ` via ${details.engine}`);
			if (details.dateRange) text += theme.fg("dim", ` (past ${details.dateRange})`);

			if (expanded) {
				const content = result.content[0];
				if (content?.type === "text") {
					const lines = content.text.split("\n").slice(0, 40);
					for (const line of lines) {
						text += `\n${theme.fg("dim", line)}`;
					}
					if (content.text.split("\n").length > 40) {
						text += `\n${theme.fg("muted", "…")}`;
					}
				}
			}

			return new Text(text, 0, 0);
		},
	});
}
