/**
 * web-codesearch: search for code context, API docs, and SDK examples
 *
 * uses exa AI's code context MCP endpoint to find relevant documentation
 * and code examples for libraries, frameworks, and APIs.
 *
 * output is truncated to the standard pi limits (2000 lines / 50KB).
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	formatSize,
	truncateHead,
} from "@mariozechner/pi-coding-agent";
import { Text } from "@mariozechner/pi-tui";
import { Type } from "@sinclair/typebox";

// ── exa MCP ──────────────────────────────────────────────────────────────────

const EXA_MCP_URL = "https://mcp.exa.ai/mcp";

interface ExaMcpResponse {
	jsonrpc: string;
	result: {
		content: Array<{ type: string; text: string }>;
	};
}

async function codeSearch(
	query: string,
	tokensNum: number,
	signal?: AbortSignal,
): Promise<{ content: string; error?: string }> {
	const body = {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: {
			name: "get_code_context_exa",
			arguments: { query, tokensNum },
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
		return { content: "", error: `exa HTTP ${response.status}: ${text.slice(0, 200)}` };
	}

	const responseText = await response.text();

	for (const line of responseText.split("\n")) {
		if (!line.startsWith("data: ")) continue;
		const data: ExaMcpResponse = JSON.parse(line.substring(6));
		if (data.result?.content?.length > 0) {
			return { content: data.result.content[0].text };
		}
	}

	return { content: "", error: "no results" };
}

// ── tool ─────────────────────────────────────────────────────────────────────

interface CodeSearchDetails {
	query: string;
	tokensNum: number;
}

function relaySignal(signal?: AbortSignal): AbortSignal | undefined {
	if (!signal) return undefined;
	const ac = new AbortController();
	signal.addEventListener("abort", () => ac.abort(signal.reason), { once: true });
	if (signal.aborted) ac.abort(signal.reason);
	return ac.signal;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "web_codesearch",
		label: "Code Search",
		description:
			`Search for code context, API documentation, and SDK examples. ` +
			`Returns relevant documentation and code snippets for libraries, frameworks, and APIs. ` +
			`Use for queries like "React useState hook examples", "Python pandas dataframe filtering", ` +
			`"Express.js middleware", "Nix flake-parts module structure". ` +
			`Adjust tokensNum based on how much context you need: lower for focused queries, higher for comprehensive docs. ` +
			`Output is truncated to ${DEFAULT_MAX_LINES} lines or ${formatSize(DEFAULT_MAX_BYTES)}.`,
		parameters: Type.Object({
			query: Type.String({
				description:
					"search query for code context. be specific about the library, API, or concept",
			}),
			tokensNum: Type.Optional(
				Type.Number({
					description: "number of tokens to return (1000-50000, default 5000). lower for focused queries, higher for comprehensive docs",
					minimum: 1000,
					maximum: 50000,
				}),
			),
		}),

		async execute(_toolCallId, params, signal) {
			const query = params.query;
			const tokensNum = params.tokensNum ?? 5000;
			const sig = relaySignal(signal);

			try {
				const result = await codeSearch(query, tokensNum, sig);

				if (result.error) {
					return {
						content: [{ type: "text", text: `code search failed: ${result.error}` }],
						details: { query, tokensNum } as CodeSearchDetails,
						isError: true,
					};
				}

				const truncation = truncateHead(result.content, {
					maxLines: DEFAULT_MAX_LINES,
					maxBytes: DEFAULT_MAX_BYTES,
				});

				return {
					content: [{ type: "text", text: truncation.content }],
					details: { query, tokensNum } as CodeSearchDetails,
				};
			} catch (err: any) {
				return {
					content: [{ type: "text", text: `code search failed: ${err.message}` }],
					details: { query, tokensNum } as CodeSearchDetails,
					isError: true,
				};
			}
		},

		renderCall(args, theme) {
			let text = theme.fg("toolTitle", theme.bold("codesearch "));
			text += theme.fg("accent", args.query);
			if (args.tokensNum && args.tokensNum !== 5000) {
				text += theme.fg("dim", ` (${args.tokensNum} tokens)`);
			}
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded, isPartial }, theme) {
			if (isPartial) return new Text(theme.fg("warning", "searching\u2026"), 0, 0);

			if (result.isError) {
				const c = result.content[0];
				return new Text(
					theme.fg("error", c?.type === "text" ? c.text : "search failed"),
					0, 0,
				);
			}

			let text = theme.fg("success", "results");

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
