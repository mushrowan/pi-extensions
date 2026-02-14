# rules

## language
- british spelling (colour, behaviour, licence)
- lowercase, casual, short. comments/docs/commits/messages must be terse, no periods at end
- don't change "authorization" to "authorisation" in code (headers, etc)

## commits
- conventional commits: `<type>(<scope>): <subject>`
- types: feat, fix, docs, refactor, test, chore, style, perf

## nix
- `git add` new files before building (nix only sees tracked files)
- `mkExt` for single-file extensions (`.ts` name), `mkExtDir` for directory extensions
- each package's `.name` attr becomes the filename under `~/.pi/agent/extensions/`
- home-manager detects directories by absence of `.ts` suffix, adds `recursive = true`
- extensions are deployed via home-manager, don't manually copy builds to `~/.pi/`

## project structure
- `extensions/<name>/index.ts` — extension source files
- `modules/<name>.nix` — home-manager modules for extensions that need config
- `flake.nix` — outputs `packages.<system>.<name>` and `homeManagerModules.<name>`

## pi-mono reference
pi-mono lives at `../pi-flake/pi-mono` (submodule of the pi-flake repo)

key paths for extension development:
- `packages/coding-agent/docs/extensions.md` — full extension API docs
- `packages/coding-agent/docs/tui.md` — TUI component API (themes, rendering)
- `packages/coding-agent/src/core/extensions/types.ts` — `ExtensionAPI`, `ExtensionContext`, all event types
- `packages/coding-agent/examples/extensions/` — working extension examples
- `packages/coding-agent/src/core/tools/` — built-in tool implementations

## extension conventions
- extensions are single `.ts` files loaded by pi via jiti (no compilation needed)
- import types from `@mariozechner/pi-coding-agent`
- export a default function that receives `ExtensionAPI`
- config files go in `~/.pi/agent/` (not XDG), home-manager modules generate them
- use `ctx.ui.theme` for styled output, not raw ANSI
