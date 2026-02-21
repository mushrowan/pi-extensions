/**
 * knowledge: contextual knowledge profiles the AI activates autonomously
 *
 * profiles are markdown files in ~/.pi/agent/knowledge/ (global)
 * or .pi/knowledge/ (project-local). the AI activates relevant
 * profiles when it detects it's working in a particular domain.
 *
 * active profiles are injected into the system prompt and persist
 * across turns. state survives branching via tool result details.
 */

import type {
	ExtensionAPI,
	ExtensionContext,
	Theme,
} from "@mariozechner/pi-coding-agent";
import { StringEnum } from "@mariozechner/pi-ai";
import { Text, matchesKey, truncateToWidth } from "@mariozechner/pi-tui";
import { Type } from "@sinclair/typebox";
import {
	existsSync,
	readdirSync,
	readFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, basename, extname } from "node:path";

// ── profile discovery ────────────────────────────────────────────────────────

interface Profile {
	name: string;
	path: string;
	scope: "global" | "project";
	content: string;
}

function discoverProfiles(cwd: string): Map<string, Profile> {
	const profiles = new Map<string, Profile>();

	const dirs: Array<{ dir: string; scope: "global" | "project" }> = [
		{ dir: join(homedir(), ".pi", "agent", "knowledge"), scope: "global" },
		{ dir: join(cwd, ".pi", "knowledge"), scope: "project" },
	];

	for (const { dir, scope } of dirs) {
		if (!existsSync(dir)) continue;
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
			const name = basename(entry.name, extname(entry.name));
			const path = join(dir, entry.name);
			try {
				const content = readFileSync(path, "utf-8").trim();
				// project-local overrides global
				profiles.set(name, { name, path, scope, content });
			} catch {}
		}
	}

	return profiles;
}

// ── state ────────────────────────────────────────────────────────────────────

interface KnowledgeDetails {
	action: "list" | "activate" | "deactivate" | "show";
	active: string[];
}

// ── extension ────────────────────────────────────────────────────────────────

export default function (pi: ExtensionAPI) {
	let profiles = new Map<string, Profile>();
	let active = new Set<string>();

	function refreshProfiles(cwd: string) {
		profiles = discoverProfiles(cwd);
		// drop active profiles that no longer exist
		for (const name of active) {
			if (!profiles.has(name)) active.delete(name);
		}
	}

	function reconstructState(ctx: ExtensionContext) {
		active = new Set<string>();
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "message") continue;
			const msg = entry.message;
			if (msg.role !== "toolResult" || msg.toolName !== "knowledge") continue;
			const details = msg.details as KnowledgeDetails | undefined;
			if (details) active = new Set(details.active);
		}
	}

	// discover profiles and reconstruct state on session events
	pi.on("session_start", async (_event, ctx) => {
		refreshProfiles(ctx.cwd);
		reconstructState(ctx);
		updateStatus(ctx);
	});

	for (const event of ["session_switch", "session_fork", "session_tree"] as const) {
		pi.on(event, async (_event, ctx) => {
			refreshProfiles(ctx.cwd);
			reconstructState(ctx);
			updateStatus(ctx);
		});
	}

	// inject active profiles into system prompt
	pi.on("before_agent_start", async (event) => {
		if (active.size === 0) return;

		const sections: string[] = [];
		for (const name of active) {
			const profile = profiles.get(name);
			if (!profile) continue;
			sections.push(profile.content);
		}

		if (sections.length === 0) return;

		return {
			systemPrompt:
				event.systemPrompt +
				"\n\n## Active Knowledge Profiles\n\n" +
				sections.join("\n\n---\n\n"),
		};
	});

	function updateStatus(ctx: ExtensionContext) {
		if (active.size === 0) {
			ctx.ui.setStatus("knowledge", undefined);
		} else {
			ctx.ui.setStatus("knowledge", `knowledge: ${[...active].join(", ")}`);
		}
	}

	// the tool the AI uses to manage profiles
	pi.registerTool({
		name: "knowledge",
		label: "Knowledge",
		description:
			`Manage contextual knowledge profiles. Profiles contain domain-specific ` +
			`guidelines and best practices that are injected into the system prompt ` +
			`when active.\n\n` +
			`Actions:\n` +
			`- list: show all available profiles and which are active\n` +
			`- activate: activate a profile by name. multiple can be active at once\n` +
			`- deactivate: deactivate a profile by name\n` +
			`- show: show the full content of a profile\n\n` +
			`You SHOULD proactively activate relevant profiles when you detect you're ` +
			`working in a particular domain. For example, activate "nix" when editing ` +
			`.nix files, "rust" when working on Rust code, etc. Deactivate profiles ` +
			`when switching to a different domain to keep context focused.\n\n` +
			`Profiles are loaded from ~/.pi/agent/knowledge/*.md (global) and ` +
			`.pi/knowledge/*.md (project-local). Project-local profiles override ` +
			`global ones with the same name.`,
		parameters: Type.Object({
			action: StringEnum(["list", "activate", "deactivate", "show"] as const, {
				description: "action to perform",
			}),
			name: Type.Optional(Type.String({
				description: "profile name (for activate, deactivate, show)",
			})),
		}),

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			// refresh on each call in case files changed
			refreshProfiles(ctx.cwd);

			switch (params.action) {
				case "list": {
					if (profiles.size === 0) {
						return {
							content: [{ type: "text", text: "no knowledge profiles found. add .md files to ~/.pi/agent/knowledge/ or .pi/knowledge/" }],
							details: { action: "list", active: [...active] } as KnowledgeDetails,
						};
					}
					const lines = [...profiles.values()].map((p) => {
						const status = active.has(p.name) ? "[active]" : "[inactive]";
						return `${status} ${p.name} (${p.scope})`;
					});
					return {
						content: [{ type: "text", text: lines.join("\n") }],
						details: { action: "list", active: [...active] } as KnowledgeDetails,
					};
				}

				case "activate": {
					if (!params.name) {
						return {
							content: [{ type: "text", text: "name required for activate" }],
							details: { action: "activate", active: [...active] } as KnowledgeDetails,
							isError: true,
						};
					}
					if (!profiles.has(params.name)) {
						const available = [...profiles.keys()].join(", ");
						return {
							content: [{ type: "text", text: `profile "${params.name}" not found. available: ${available || "none"}` }],
							details: { action: "activate", active: [...active] } as KnowledgeDetails,
							isError: true,
						};
					}
					active.add(params.name);
					updateStatus(ctx);
					return {
						content: [{ type: "text", text: `activated "${params.name}". active profiles: ${[...active].join(", ")}` }],
						details: { action: "activate", active: [...active] } as KnowledgeDetails,
					};
				}

				case "deactivate": {
					if (!params.name) {
						return {
							content: [{ type: "text", text: "name required for deactivate" }],
							details: { action: "deactivate", active: [...active] } as KnowledgeDetails,
							isError: true,
						};
					}
					if (!active.has(params.name)) {
						return {
							content: [{ type: "text", text: `"${params.name}" is not active` }],
							details: { action: "deactivate", active: [...active] } as KnowledgeDetails,
							isError: true,
						};
					}
					active.delete(params.name);
					updateStatus(ctx);
					const remaining = active.size > 0 ? [...active].join(", ") : "none";
					return {
						content: [{ type: "text", text: `deactivated "${params.name}". active profiles: ${remaining}` }],
						details: { action: "deactivate", active: [...active] } as KnowledgeDetails,
					};
				}

				case "show": {
					if (!params.name) {
						return {
							content: [{ type: "text", text: "name required for show" }],
							details: { action: "show", active: [...active] } as KnowledgeDetails,
							isError: true,
						};
					}
					const profile = profiles.get(params.name);
					if (!profile) {
						const available = [...profiles.keys()].join(", ");
						return {
							content: [{ type: "text", text: `profile "${params.name}" not found. available: ${available || "none"}` }],
							details: { action: "show", active: [...active] } as KnowledgeDetails,
							isError: true,
						};
					}
					return {
						content: [{ type: "text", text: `# ${profile.name} (${profile.scope})\n\n${profile.content}` }],
						details: { action: "show", active: [...active] } as KnowledgeDetails,
					};
				}
			}
		},

		renderCall(args, theme) {
			let text = theme.fg("toolTitle", theme.bold("knowledge "));
			text += theme.fg("muted", args.action);
			if (args.name) text += " " + theme.fg("accent", args.name);
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded }, theme) {
			const details = result.details as KnowledgeDetails | undefined;
			if (!details) {
				const c = result.content[0];
				return new Text(c?.type === "text" ? c.text : "", 0, 0);
			}

			if (result.isError) {
				const c = result.content[0];
				return new Text(theme.fg("error", c?.type === "text" ? c.text : "error"), 0, 0);
			}

			switch (details.action) {
				case "list": {
					const c = result.content[0];
					if (!c || c.type !== "text") return new Text("", 0, 0);
					if (!expanded) {
						const count = c.text.split("\n").length;
						const activeCount = details.active.length;
						return new Text(
							theme.fg("muted", `${count} profiles`) +
							(activeCount > 0 ? theme.fg("success", ` (${activeCount} active)`) : ""),
							0, 0,
						);
					}
					let text = "";
					for (const line of c.text.split("\n")) {
						if (line.startsWith("[active]")) {
							text += (text ? "\n" : "") + theme.fg("success", "\u25CF ") + theme.fg("text", line.replace("[active] ", ""));
						} else {
							text += (text ? "\n" : "") + theme.fg("dim", "\u25CB ") + theme.fg("dim", line.replace("[inactive] ", ""));
						}
					}
					return new Text(text, 0, 0);
				}

				case "activate":
					return new Text(
						theme.fg("success", "\u2713 ") + theme.fg("muted", `activated, now: ${details.active.join(", ")}`),
						0, 0,
					);

				case "deactivate":
					return new Text(
						theme.fg("success", "\u2713 ") + theme.fg("muted", `deactivated, active: ${details.active.length > 0 ? details.active.join(", ") : "none"}`),
						0, 0,
					);

				case "show": {
					const c = result.content[0];
					if (!c || c.type !== "text") return new Text("", 0, 0);
					if (!expanded) {
						const lines = c.text.split("\n").length;
						return new Text(theme.fg("muted", `${lines} lines`), 0, 0);
					}
					let text = "";
					for (const line of c.text.split("\n").slice(0, 30)) {
						text += (text ? "\n" : "") + theme.fg("dim", line);
					}
					if (c.text.split("\n").length > 30) text += `\n${theme.fg("muted", "\u2026")}`;
					return new Text(text, 0, 0);
				}
			}
		},
	});

	// /knowledge command for manual viewing
	pi.registerCommand("knowledge", {
		description: "list knowledge profiles and toggle active state",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) {
				ctx.ui.notify("/knowledge requires interactive mode", "error");
				return;
			}

			refreshProfiles(ctx.cwd);

			if (profiles.size === 0) {
				ctx.ui.notify("no knowledge profiles found. add .md files to ~/.pi/agent/knowledge/ or .pi/knowledge/", "info");
				return;
			}

			const items = [...profiles.values()].map((p) => {
				const status = active.has(p.name) ? "\u25CF" : "\u25CB";
				return `${status} ${p.name} (${p.scope})`;
			});

			const choice = await ctx.ui.select("knowledge profiles (enter to toggle)", items);
			if (choice === undefined) return;

			// extract name from selection
			const match = choice.match(/[●○] (\S+)/);
			if (!match) return;
			const name = match[1];

			if (active.has(name)) {
				active.delete(name);
				ctx.ui.notify(`deactivated "${name}"`, "info");
			} else {
				active.add(name);
				ctx.ui.notify(`activated "${name}"`, "info");
			}
			updateStatus(ctx);
		},
	});
}
