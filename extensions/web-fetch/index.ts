/**
 * web-fetch: fetch web pages, APIs, and images
 *
 * supports markdown (via turndown), text, and raw HTML output.
 * markdown mode preserves document structure while being token-efficient.
 * images are returned as base64 attachments.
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
import TurndownService from "turndown";

// ── constants ────────────────────────────────────────────────────────────────

const MAX_RESPONSE_SIZE = 5 * 1024 * 1024; // 5MB
const DEFAULT_TIMEOUT = 30_000;
const MAX_TIMEOUT = 120_000;

const CHROME_UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
	"(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

// ── html → markdown ─────────────────────────────────────────────────────────

function htmlToMarkdown(html: string): string {
	const td = new TurndownService({
		headingStyle: "atx",
		hr: "---",
		bulletListMarker: "-",
		codeBlockStyle: "fenced",
		emDelimiter: "*",
	});
	td.remove(["script", "style", "meta", "link", "nav", "footer", "header", "noscript"]);
	return td.turndown(html);
}

// ── html → plain text ────────────────────────────────────────────────────────

const REMOVE_WITH_CONTENT = new Set([
	"script", "style", "svg", "noscript", "iframe", "object", "embed",
	"head", "nav", "footer", "header",
]);

const BLOCK_TAGS = new Set([
	"p", "div", "section", "article", "main", "aside",
	"h1", "h2", "h3", "h4", "h5", "h6",
	"li", "tr", "dt", "dd", "blockquote", "pre", "figcaption",
	"br", "hr",
]);

const ENTITIES: Record<string, string> = {
	"&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"',
	"&apos;": "'", "&nbsp;": " ", "&ndash;": "\u2013", "&mdash;": "\u2014",
	"&laquo;": "\u00AB", "&raquo;": "\u00BB", "&copy;": "\u00A9",
	"&reg;": "\u00AE", "&trade;": "\u2122", "&hellip;": "\u2026",
};

function decodeEntities(text: string): string {
	return text.replace(
		/&(?:#(\d+)|#x([0-9a-fA-F]+)|(\w+));/g,
		(match, dec, hex, named) => {
			if (dec) return String.fromCodePoint(Number(dec));
			if (hex) return String.fromCodePoint(parseInt(hex, 16));
			if (named) return ENTITIES[`&${named};`] ?? match;
			return match;
		},
	);
}

function stripHtml(html: string): string {
	let text = html;
	text = text.replace(/<!--[\s\S]*?-->/g, "");
	for (const tag of REMOVE_WITH_CONTENT) {
		text = text.replace(new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`, "gi"), "");
		text = text.replace(new RegExp(`<${tag}[^>]*/?>`, "gi"), "");
	}
	for (const tag of BLOCK_TAGS) {
		text = text.replace(new RegExp(`</?${tag}[^>]*>`, "gi"), "\n");
	}
	text = text.replace(/<[^>]+>/g, "");
	text = decodeEntities(text);
	return text
		.split("\n")
		.map((l) => l.replace(/[ \t]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

// ── accept headers per format ────────────────────────────────────────────────

function acceptHeader(format: string): string {
	switch (format) {
		case "markdown":
			return "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1";
		case "text":
			return "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1";
		case "html":
			return "text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, */*;q=0.1";
		default:
			return "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
	}
}

// ── tool ─────────────────────────────────────────────────────────────────────

interface FetchDetails {
	url: string;
	status: number;
	contentType: string;
	bytesFetched: number;
	format: string;
	fullOutputPath?: string;
}

const FetchParams = Type.Object({
	url: Type.String({ description: "URL to fetch" }),
	format: StringEnum(["markdown", "text", "html"] as const, {
		description:
			"markdown (default): convert HTML to markdown, preserving structure. " +
			"text: strip all tags and return plain text. " +
			"html: return raw HTML unchanged",
	}),
	timeout: Type.Optional(
		Type.Number({ description: "timeout in seconds (default 30, max 120)" }),
	),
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
			`Fetch a URL and return its content. Supports web pages, APIs, docs, and images. ` +
			`For HTML pages, "markdown" format (default) converts to readable markdown preserving ` +
			`headings, links, lists, and code blocks. "text" strips all tags. "html" returns raw HTML. ` +
			`Images are returned as attachments. ` +
			`Output is truncated to ${DEFAULT_MAX_LINES} lines or ${formatSize(DEFAULT_MAX_BYTES)}.`,
		parameters: FetchParams,

		async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
			const url = params.url;
			const format = params.format ?? "markdown";
			const timeout = Math.min((params.timeout ?? 30) * 1000, MAX_TIMEOUT);

			if (!url.startsWith("http://") && !url.startsWith("https://")) {
				return {
					content: [{ type: "text", text: "URL must start with http:// or https://" }],
					details: {} as FetchDetails,
					isError: true,
				};
			}

			// relay pi's signal
			const ac = new AbortController();
			const timer = setTimeout(() => ac.abort("timeout"), timeout);
			if (signal) {
				signal.addEventListener("abort", () => ac.abort(signal.reason), { once: true });
				if (signal.aborted) ac.abort(signal.reason);
			}

			const headers: Record<string, string> = {
				"User-Agent": CHROME_UA,
				"Accept": acceptHeader(format),
				"Accept-Language": "en-US,en;q=0.9",
				...params.headers,
			};

			let response: Response;
			try {
				const initial = await fetch(url, {
					headers,
					redirect: "follow",
					signal: ac.signal,
				});

				// retry with honest UA if cloudflare blocks us (TLS fingerprint mismatch)
				response =
					initial.status === 403 &&
					initial.headers.get("cf-mitigated") === "challenge"
						? await fetch(url, {
								headers: { ...headers, "User-Agent": "web-fetch/1.0" },
								redirect: "follow",
								signal: ac.signal,
							})
						: initial;
			} catch (err: any) {
				clearTimeout(timer);
				return {
					content: [{ type: "text", text: `fetch failed: ${err.message}` }],
					details: {} as FetchDetails,
					isError: true,
				};
			} finally {
				clearTimeout(timer);
			}

			const contentType = response.headers.get("content-type") ?? "";
			const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";

			// check size before reading body
			const contentLength = response.headers.get("content-length");
			if (contentLength && parseInt(contentLength) > MAX_RESPONSE_SIZE) {
				return {
					content: [{ type: "text", text: `response too large (${formatSize(parseInt(contentLength))}, limit ${formatSize(MAX_RESPONSE_SIZE)})` }],
					details: { url, status: response.status, contentType, bytesFetched: 0, format } as FetchDetails,
					isError: true,
				};
			}

			const buf = await response.arrayBuffer();
			if (buf.byteLength > MAX_RESPONSE_SIZE) {
				return {
					content: [{ type: "text", text: `response too large (${formatSize(buf.byteLength)}, limit ${formatSize(MAX_RESPONSE_SIZE)})` }],
					details: { url, status: response.status, contentType, bytesFetched: buf.byteLength, format } as FetchDetails,
					isError: true,
				};
			}

			const title = `${url} (${contentType})`;
			const details: FetchDetails = {
				url,
				status: response.status,
				contentType,
				bytesFetched: buf.byteLength,
				format,
			};

			// images → base64 attachment
			if (mime.startsWith("image/") && mime !== "image/svg+xml") {
				const b64 = Buffer.from(buf).toString("base64");
				return {
					content: [{ type: "text", text: "image fetched successfully" }],
					details,
					attachments: [{
						type: "file" as const,
						mime,
						url: `data:${mime};base64,${b64}`,
					}],
				};
			}

			if (!response.ok) {
				const raw = new TextDecoder().decode(buf);
				const isHtml = contentType.includes("text/html") || contentType.includes("xhtml");
				const errBody = isHtml ? stripHtml(raw) : raw;
				const { content: truncated } = truncateHead(errBody, {
					maxLines: DEFAULT_MAX_LINES,
					maxBytes: DEFAULT_MAX_BYTES,
				});
				return {
					content: [{ type: "text", text: `HTTP ${response.status} ${response.statusText}\n\n${truncated}` }],
					details,
					isError: true,
				};
			}

			const body = new TextDecoder().decode(buf);
			const isHtml = contentType.includes("text/html") || contentType.includes("xhtml");

			let output: string;
			if (format === "html") {
				output = body;
			} else if (format === "markdown" && isHtml) {
				output = htmlToMarkdown(body);
			} else if (format === "text" && isHtml) {
				output = stripHtml(body);
			} else {
				output = body;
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

				resultText += `\n\n[Output truncated: ${truncation.outputLines} of ` +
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
			if (args.format && args.format !== "markdown") {
				text += theme.fg("dim", ` (${args.format})`);
			}
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded, isPartial }, theme) {
			if (isPartial) return new Text(theme.fg("warning", "fetching\u2026"), 0, 0);

			const details = result.details as FetchDetails | undefined;
			if (!details) {
				const c = result.content[0];
				return new Text(c?.type === "text" ? c.text : theme.fg("dim", "no content"), 0, 0);
			}

			if (result.isError) {
				return new Text(theme.fg("error", `HTTP ${details.status}`), 0, 0);
			}

			let text = theme.fg("success", `${details.status}`);
			text += theme.fg("dim", ` ${details.contentType.split(";")[0]}`);
			text += theme.fg("dim", ` ${formatSize(details.bytesFetched)}`);
			if (details.format !== "html") text += theme.fg("dim", ` ${details.format}`);
			if (details.fullOutputPath) text += theme.fg("warning", " (truncated)");

			if (expanded) {
				const c = result.content[0];
				if (c?.type === "text") {
					const lines = c.text.split("\n").slice(0, 30);
					for (const line of lines) text += `\n${theme.fg("dim", line)}`;
					if (c.text.split("\n").length > 30) text += `\n${theme.fg("muted", "\u2026")}`;
				}
			}

			return new Text(text, 0, 0);
		},
	});
}
