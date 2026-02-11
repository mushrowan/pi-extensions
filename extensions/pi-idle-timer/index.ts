/**
 * pi-idle-timer: shows a cache TTL countdown bar in the status line
 *
 * displays time since last LLM activity as a progress bar. goes up to
 * 5 minutes which is roughly how long anthropic's prompt cache lives.
 * helps you know whether your next message will be a cache hit or miss.
 * shows an in-TUI notification when the cache expires.
 */

import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const TICK_MS = 1000;
const BAR_WIDTH = 20;

// block characters for smooth progress: empty -> full
const BLOCKS = [" ", "░", "▒", "▓", "█"];

const LOG_FILE = join(homedir(), ".pi", "idle-timer.log");
const DEBUG = true;

function log(msg: string) {
	if (!DEBUG) return;
	try {
		appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`);
	} catch {}
}

export default function (pi: ExtensionAPI) {
	let lastActivityMs = Date.now();
	let timer: ReturnType<typeof setInterval> | null = null;
	let currentCtx: ExtensionContext | null = null;
	let expiredNotified = false;

	log("extension loaded");

	function resetTimer() {
		lastActivityMs = Date.now();
		expiredNotified = false;
	}

	function formatElapsed(ms: number): string {
		const totalSec = Math.floor(ms / 1000);
		const min = Math.floor(totalSec / 60);
		const sec = totalSec % 60;
		return `${min}:${sec.toString().padStart(2, "0")}`;
	}

	function renderBar(fraction: number): string {
		// fraction: 0 = just happened, 1 = cache expired
		const filled = fraction * BAR_WIDTH;
		let bar = "";
		for (let i = 0; i < BAR_WIDTH; i++) {
			const cellFill = Math.max(0, Math.min(1, filled - i));
			const blockIdx = Math.min(BLOCKS.length - 1, Math.floor(cellFill * BLOCKS.length));
			bar += BLOCKS[blockIdx];
		}
		return bar;
	}

	function tick() {
		if (!currentCtx) {
			log("tick: no ctx");
			return;
		}
		try {
			const elapsed = Date.now() - lastActivityMs;
			const fraction = Math.min(1, elapsed / CACHE_TTL_MS);
			const theme = currentCtx.ui.theme;

			if (!theme) {
				log("tick: no theme");
				return;
			}

			const bar = renderBar(fraction);
			const time = formatElapsed(elapsed);
			const label = fraction >= 1 ? "expired" : "cache";

			// colour: green when fresh, yellow mid, red near expiry
			const colour = fraction < 0.5 ? "success" : fraction < 0.85 ? "warning" : "error";

			const status = `${theme.fg("dim", label)} ${theme.fg(colour, bar)} ${theme.fg("dim", time)}`;
			currentCtx.ui.setStatus("idle-timer", status);

			// notify once when cache expires
			if (fraction >= 1 && !expiredNotified) {
				expiredNotified = true;
				log("cache expired — notifying");
				if (currentCtx.hasUI) {
					currentCtx.ui.notify("prompt cache expired", "warning");
				}
			}
		} catch (e) {
			log(`tick error: ${e}`);
		}
	}

	function startTicking(ctx: ExtensionContext) {
		currentCtx = ctx;
		if (!timer) {
			timer = setInterval(tick, TICK_MS);
			log("interval started");
		}
		tick();
	}

	function stopTicking() {
		if (timer) {
			clearInterval(timer);
			timer = null;
			log("interval stopped");
		}
	}

	// track LLM activity — update ctx on every event so we always have the freshest ref
	pi.on("session_start", async (_event, ctx) => {
		log("session_start");
		resetTimer();
		startTicking(ctx);
	});

	pi.on("session_switch", async (_event, ctx) => {
		log("session_switch");
		resetTimer();
		startTicking(ctx);
	});

	pi.on("turn_start", async (_event, ctx) => {
		log("turn_start");
		currentCtx = ctx;
		resetTimer();
	});

	pi.on("turn_end", async (_event, ctx) => {
		log("turn_end");
		currentCtx = ctx;
		resetTimer();
	});

	pi.on("agent_start", async (_event, ctx) => {
		log("agent_start");
		currentCtx = ctx;
		resetTimer();
	});

	pi.on("agent_end", async (_event, ctx) => {
		log("agent_end");
		currentCtx = ctx;
		resetTimer();
	});

	pi.on("session_shutdown", async () => {
		log("session_shutdown");
		stopTicking();
	});
}
