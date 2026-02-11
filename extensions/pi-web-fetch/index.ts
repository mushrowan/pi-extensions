/**
 * pi-web-fetch: lets the LLM fetch web pages and APIs
 *
 * registers a `web_fetch` tool that fetches a URL and returns the text
 * content. supports optional HTML stripping to extract just the readable
 * text, which massively cuts down on token usage for web pages.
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
import { StringEnum } from "@mariozechner/pi-ai";
import { Text } from "@mariozechner/pi-tui";
import { Type } from "@sinclair/typebox";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ── html stripping ──────────────────────────────────────────────────────────

/** tags whose entire content should be removed, not just the tags */
const REMOVE_WITH_CONTENT = new Set([
	"script", "style", "svg", "noscript", "iframe", "object", "embed",
	"head", "nav", "footer", "header",
]);

/** block-level tags that should produce a newline when stripped */
const BLOCK_TAGS = new Set([
	"p", "div", "section", "article", "main", "aside",
	"h1", "h2", "h3", "h4", "h5", "h6",
	"li", "tr", "dt", "dd", "blockquote", "pre", "figcaption",
	"br", "hr",
]);

/** common HTML entities */
const ENTITIES: Record<string, string> = {
	"&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"',
	"&apos;": "'", "&nbsp;": " ", "&ndash;": "–", "&mdash;": "—",
	"&laquo;": "«", "&raquo;": "»", "&copy;": "©", "&reg;": "®",
	"&trade;": "™", "&hellip;": "…",
};

function decodeEntities(text: string): string {
	return text
		.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(\w+));/g, (match, dec, hex, named) => {
			if (dec) return String.fromCodePoint(Number(dec));
			if (hex) return String.fromCodePoint(parseInt(hex, 16));
			if (named) return ENTITIES[`&${named};`] ?? match;
			return match;
		});
}

function stripHtml(html: string): string {
	let text = html;

	// remove comments
	text = text.replace(/<!--[\s\S]*?-->/g, "");

	// remove tags whose content is useless
	for (const tag of REMOVE_WITH_CONTENT) {
		const re = new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`, "gi");
		text = text.replace(re, "");
		// self-closing variants
		text = text.replace(new RegExp(`<${tag}[^>]*/?>`, "gi"), "");
	}

	// replace block tags with newlines
	for (const tag of BLOCK_TAGS) {
		text = text.replace(new RegExp(`</?${tag}[^>]*>`, "gi"), "\n");
	}

	// strip remaining tags
	text = text.replace(/<[^>]+>/g, "");

	// decode entities
	text = decodeEntities(text);

	// collapse whitespace: trim each line, collapse blank lines
	text = text
		.split("\n")
		.map((l) => l.replace(/[ \t]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	return text;
}

// ── tool ─────────────────────────────────────────────────────────────────────

interface FetchDetails {
	url: string;
	status: number;
	contentType: string;
	bytesFetched: number;
	stripped: boolean;
	fullOutputPath?: string;
}

const FetchParams = Type.Object({
	url: Type.String({ description: "URL to fetch" }),
	mode: StringEnum(["auto", "raw", "stripped"] as const, {
		description:
			"auto (default): strip HTML if content-type is text/html, return raw otherwise. " +
			"raw: always return the full response body. " +
			"stripped: always strip HTML tags and extract text content",
	}),
	headers: Type.Optional(
		Type.Record(Type.String(), Type.String(), {
			description: "optional HTTP headers as key-value pairs",
		}),
	),
});

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "web_fetch",
		label: "Fetch",
		description:
			`Fetch a URL and return its text content. Useful for reading web pages, API responses, ` +
			`documentation, etc. For HTML pages, use mode "auto" or "stripped" to extract readable ` +
			`text (removes scripts, styles, nav, and HTML tags). Output is truncated to ` +
			`${DEFAULT_MAX_LINES} lines or ${formatSize(DEFAULT_MAX_BYTES)}.`,
		parameters: FetchParams,

		async execute(_toolCallId, params, _onUpdate, _ctx, signal) {
			const { url, mode, headers } = params;

			// pi's signal may not be a native AbortSignal — relay via a real one
			const ac = new AbortController();
			if (signal) {
				signal.addEventListener("abort", () => ac.abort(signal.reason), { once: true });
				if (signal.aborted) ac.abort(signal.reason);
			}

			let response: Response;
			try {
				response = await fetch(url, {
					headers: {
						"user-agent": "pi-web-fetch/1.0",
						accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
						...headers,
					},
					redirect: "follow",
					signal: ac.signal,
				});
			} catch (err: any) {
				return {
					content: [{ type: "text", text: `fetch failed: ${err.message}` }],
					details: {} as FetchDetails,
					isError: true,
				};
			}

			const contentType = response.headers.get("content-type") ?? "";
			const body = await response.text();
			const isHtml = contentType.includes("text/html") || contentType.includes("xhtml");

			const shouldStrip =
				mode === "stripped" || (mode === "auto" && isHtml);

			let output = shouldStrip ? stripHtml(body) : body;

			const details: FetchDetails = {
				url,
				status: response.status,
				contentType,
				bytesFetched: body.length,
				stripped: shouldStrip,
			};

			if (!response.ok) {
				return {
					content: [{
						type: "text",
						text: `HTTP ${response.status} ${response.statusText}\n\n${output}`,
					}],
					details,
					isError: true,
				};
			}

			// truncate
			const truncation = truncateHead(output, {
				maxLines: DEFAULT_MAX_LINES,
				maxBytes: DEFAULT_MAX_BYTES,
			});

			let resultText = truncation.content;

			if (truncation.truncated) {
				const tempDir = mkdtempSync(join(tmpdir(), "pi-fetch-"));
				const tempFile = join(tempDir, "output.txt");
				writeFileSync(tempFile, output);
				details.fullOutputPath = tempFile;

				resultText += `\n\n[Output truncated: showing ${truncation.outputLines} of ` +
					`${truncation.totalLines} lines (${formatSize(truncation.outputBytes)} of ` +
					`${formatSize(truncation.totalBytes)}). Full output: ${tempFile}]`;
			}

			return {
				content: [{ type: "text", text: resultText }],
				details,
			};
		},

		renderCall(args, theme) {
			let text = theme.fg("toolTitle", theme.bold("fetch "));
			text += theme.fg("accent", args.url);
			if (args.mode && args.mode !== "auto") {
				text += theme.fg("dim", ` (${args.mode})`);
			}
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded, isPartial }, theme) {
			if (isPartial) {
				return new Text(theme.fg("warning", "fetching…"), 0, 0);
			}

			const details = result.details as FetchDetails | undefined;
			if (!details) {
				const content = result.content[0];
				return new Text(
					content?.type === "text" ? content.text : theme.fg("dim", "no content"),
					0, 0,
				);
			}

			let text = "";

			if (result.isError) {
				text += theme.fg("error", `HTTP ${details.status}`);
			} else {
				text += theme.fg("success", `${details.status}`);
				text += theme.fg("dim", ` ${details.contentType.split(";")[0]}`);
				text += theme.fg("dim", ` ${formatSize(details.bytesFetched)}`);
				if (details.stripped) text += theme.fg("dim", " stripped");
				if (details.fullOutputPath) text += theme.fg("warning", " (truncated)");
			}

			if (expanded) {
				const content = result.content[0];
				if (content?.type === "text") {
					const lines = content.text.split("\n").slice(0, 30);
					for (const line of lines) {
						text += `\n${theme.fg("dim", line)}`;
					}
					if (content.text.split("\n").length > 30) {
						text += `\n${theme.fg("muted", "…")}`;
					}
				}
			}

			return new Text(text, 0, 0);
		},
	});
}
