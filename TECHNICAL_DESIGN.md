# Technical Design: Amp-Compatible Agent Guidance Extension for Pi

## Goal

Build a Pi extension that makes Pi consume `AGENTS.md` documentation as similarly as possible to Amp, so the same repository guidance files can be reused across both tools.

This extension should support:

- Amp-style `AGENTS.md` discovery
- `AGENT.md` fallback
- `CLAUDE.md` fallback
- Subtree guidance activated when the agent works with files under that subtree
- `@file` and `@glob` mentions inside agent files
- YAML frontmatter `globs:` in mentioned files for file-type/path-specific guidance
- A command to list active and pending guidance
- Safe de-duplication with Pi’s built-in context loading

No Pi core changes are required for a useful implementation, but exact Amp parity is only possible if Pi’s built-in context loading is disabled with `--no-context-files`.

---

## Relevant Existing Pi Behavior

### Built-in context loading

Pi currently loads context files in `packages/coding-agent/src/core/resource-loader.ts`.

Relevant symbols:

- `loadContextFileFromDir()`
- `loadProjectContextFiles()`
- `DefaultResourceLoader.reload()`

Current behavior:

```ts
const candidates = ["AGENTS.md", "CLAUDE.md"];
```

Pi loads:

- `~/.pi/agent/AGENTS.md`
- `AGENTS.md` or `CLAUDE.md` from `cwd`
- same from parent directories up to filesystem root

Then `packages/coding-agent/src/core/system-prompt.ts` appends those files into the system prompt under:

```md
# Project Context

Project-specific instructions and guidelines:
```

### Extension hook limitations

The extension API has `resources_discover`, but it only supports:

- `skillPaths`
- `promptPaths`
- `themePaths`

See `ResourceExtensionPaths` in:

```text
packages/coding-agent/src/core/resource-loader.ts
```

It does not allow extensions to add context files directly to the `ResourceLoader`.

Therefore, this extension should inject Amp-compatible guidance through:

- `before_agent_start`: modify system prompt before a user turn
- `context`: inject dynamic guidance before each provider request
- `tool_call` / `tool_result`: observe file paths and trigger subtree/glob guidance

The `context` event is implemented by `emitContext()` in:

```text
packages/coding-agent/src/core/extensions/runner.ts
```

Custom messages injected into the context can use Pi’s `CustomMessage` shape, which is converted to LLM user messages by `convertToLlm()` in:

```text
packages/coding-agent/src/core/messages.ts
```

---

## Amp Compatibility Target

Based on Amp’s manual, target these semantics:

### Agent file discovery

Amp includes:

1. `AGENTS.md` in current working directory and parent directories, up to `$HOME`
2. `AGENTS.md` in subtrees when a file in that subtree is read
3. User/global guidance:
   - `$HOME/.config/amp/AGENTS.md`
   - `$HOME/.config/AGENTS.md`
4. System/organization guidance:
   - `/etc/ampcode/AGENTS.md`
   - `/Library/Application Support/ampcode/AGENTS.md`
   - `%ProgramData%\ampcode\AGENTS.md`

If no `AGENTS.md` exists in a directory, Amp falls back to:

1. `AGENT.md`
2. `CLAUDE.md`

The extension should use this candidate order:

```ts
["AGENTS.md", "AGENT.md", "CLAUDE.md"]
```

### `@` mentions

Agent files may contain:

```md
See @doc/style.md and @specs/**/*.md.
```

Rules:

- Relative paths resolve relative to the file containing the mention
- Absolute paths are supported
- `@~/path` expands to the user home directory
- Globs are supported
- Mentions inside fenced code blocks are ignored

### Frontmatter `globs`

Mentioned files may contain:

```md
---
globs:
  - "**/*.ts"
  - "**/*.tsx"
---

Follow these TypeScript conventions...
```

Rules:

- If `globs` is absent, the file is always included when mentioned
- If `globs` is present, the file is included only after the agent has read/worked with a matching file
- Globs are implicitly prefixed with `**/` unless they start with `./` or `../`
- `./` and `../` globs are resolved relative to the mentioned file

---

## Proposed Package Structure

Recommended as a Pi package:

```text
pi-amp-agents/
  package.json
  extensions/
    amp-agents.ts
  src/
    amp-agents-runtime.ts
    amp-config.ts
    amp-mentioned-guidance.ts
    amp-state.ts
```

`package.json`:

```json
{
  "name": "pi-amp-agents",
  "keywords": ["pi-package"],
  "pi": {
    "extensions": ["./extensions"]
  },
  "dependencies": {
    "fast-glob": "^3.3.3",
    "minimatch": "^10.0.1"
  },
  "peerDependencies": {
    "@mariozechner/pi-coding-agent": "*"
  }
}
```

---

## Extension Entry Point

```ts
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { registerAmpAgentsGuidance } from "../src/amp-agents-runtime.js";

export default function ampAgentsExtension(pi: ExtensionAPI): void {
  registerAmpAgentsGuidance(pi);
}
```

`registerAmpAgentsGuidance()` owns all Pi hook wiring, config loading, dynamic context injection, mutation gating, and `/agents-md` command handling. This keeps the extension entry point hard to misuse: callers cannot forget to establish the prompt baseline or register one of the lifecycle hooks.

---

## State Model

```ts
interface AgentGuidanceFile {
  id: string;
  path: string;
  dir: string;
  kind: "agent";
  rawContent: string;
  body: string;
  active: boolean;
  activationReason?: string;
}

interface AgentFile {
  path: string;
  dir: string;
  scope: "system" | "user" | "ancestor" | "cwd" | "subtree";
  active: boolean;
  content: string;
}

interface MentionedGuidanceCatalog {
  indexAgentFile(source: AgentMentionSource): Promise<MentionedGuidanceChanges>;
  observePath(filePath: string): MentionedGuidanceChanges;
  snapshot(): MentionedGuidanceSnapshot;
}

interface MentionedGuidanceFile {
  path: string;
  sourceAgentPaths: string[];
  rawContent: string;
  body: string;
  globs: GuidanceGlob[];
  alwaysInclude: boolean;
  active: boolean;
  activationReason?: string;
}

interface MentionResolution {
  raw: string;
  sourcePath: string;
  resolvedPaths: string[];
  diagnostics: string[];
}

interface GuidanceGlob {
  raw: string;
  matcherPattern: string;
  baseDir: string;
}

interface AmpGuidanceState {
  cwd: string;
  activeAgentFiles: Map<string, AgentFile>;
  guidanceFiles: Map<string, AgentGuidanceFile>;
  mentionedGuidance: MentionedGuidanceCatalog;
  piLoadedContextPaths: Set<string>;
  observedPaths: Set<string>;
  diagnostics: string[];
}
```

`AmpGuidanceState` owns agent-file discovery, Pi context de-duplication, and rendering. Mention parsing, mention glob expansion, frontmatter parsing, and conditional mentioned-document activation are hidden behind `MentionedGuidanceCatalog` in `amp-mentioned-guidance.ts`.

Use normalized absolute paths as map keys. Prefer `realpath()` when the file exists, falling back to `resolve()` for missing/new files.

---

## Discovery Algorithm

### Startup discovery

On `session_start`:

1. Load Amp system-level files:
   - `/etc/ampcode/AGENTS.md`
   - `/Library/Application Support/ampcode/AGENTS.md`
   - `%ProgramData%\ampcode\AGENTS.md`

2. Load Amp user-level files:
   - `$HOME/.config/amp/AGENTS.md`
   - `$HOME/.config/AGENTS.md`

3. Walk from `$HOME` or filesystem root to `cwd`, loading the first existing file in each directory from:

```ts
["AGENTS.md", "AGENT.md", "CLAUDE.md"]
```

4. Parse `@` mentions from each active agent file.

5. Expand mentioned paths/globs.

6. Load mentioned files:
   - If no `globs` frontmatter: mark active immediately.
   - If `globs` exists: keep pending until a matching path is observed.

### Subtree discovery

When the agent reads or edits a path:

```ts
activateForPath("/repo/packages/web/src/App.tsx")
```

Walk from `cwd` to the file’s containing directory:

```text
/repo
/repo/packages
/repo/packages/web
/repo/packages/web/src
```

For each directory, load first existing candidate:

```ts
["AGENTS.md", "AGENT.md", "CLAUDE.md"]
```

Newly discovered subtree agent files are marked active, parsed for mentions, and their mentioned docs are loaded/evaluated.

---

## Tool Observation

Use `tool_call` and `tool_result`.

Relevant Pi types are defined in:

```text
packages/coding-agent/src/core/extensions/types.ts
```

Use `isToolCallEventType()` for typed access.

### Strong path triggers

These should trigger guidance:

- `read.path`
- `edit.path`
- `write.path`

Schemas are in:

```text
packages/coding-agent/src/core/tools/read.ts
packages/coding-agent/src/core/tools/edit.ts
packages/coding-agent/src/core/tools/write.ts
```

### Optional weaker triggers

These can be supported but should be configurable:

- `grep.path`
- file paths parsed from `grep` results
- `find.path`
- file paths parsed from `find` results
- `ls.path`

Tool schemas are in:

```text
packages/coding-agent/src/core/tools/grep.ts
packages/coding-agent/src/core/tools/find.ts
packages/coding-agent/src/core/tools/ls.ts
```

Default recommendation:

```ts
triggerTools: ["read", "edit", "write", "grep"]
```

Do not parse arbitrary `bash` commands by default. It is too error-prone.

### Mutation-before-guidance policy

There is a race where the model may call `edit` before guidance has been injected.

Add config:

```ts
enforceBeforeMutation: boolean;
```

If `true`:

- On `edit` or `write`, check whether that path would activate new guidance.
- If yes, block the tool call:

```ts
return {
  block: true,
  reason: "Additional AGENTS.md guidance applies to this path. It has been loaded; retry after reviewing the updated guidance.",
};
```

This uses Pi’s documented `tool_call` blocking behavior.

Default: `false`, to avoid surprising users.

---

## Mentioned Guidance Module

`amp-mentioned-guidance.ts` exposes a small stateful catalog interface:

```ts
interface MentionedGuidanceCatalog {
  indexAgentFile(source: AgentMentionSource): Promise<MentionedGuidanceChanges>;
  observePath(filePath: string): MentionedGuidanceChanges;
  snapshot(): MentionedGuidanceSnapshot;
}
```

Internally it is split into:

- a Markdown mention scanner
- a mention resolver
- a local filesystem/glob loader
- a pure activation engine

`AmpGuidanceState` should only use the catalog interface; it should not parse mentions, read mentioned files, normalize mentioned-doc globs, or activate pending mentioned guidance directly.

### Mention Parsing

Implement a lightweight Markdown scanner:

1. Normalize line endings.
2. Track fenced code blocks:
   - Start/end on lines matching `^\s{0,3}(```|~~~)`
3. Ignore `@` mentions inside fenced code blocks.
4. Extract path-like mentions outside code blocks.

Example accepted forms:

```md
@docs/typescript.md
@docs/*.md
@specs/**/*.md
@~/agent-docs/common.md
@/absolute/path/to/file.md
```

Suggested parser output:

```ts
interface RawMention {
  token: string;
  line: number;
  column: number;
}
```

Do not attempt to parse emails or package names as file mentions.

---

### Frontmatter Parsing

Pi already exports frontmatter helpers from:

```text
packages/coding-agent/src/utils/frontmatter.ts
```

And re-exports them from:

```text
packages/coding-agent/src/index.ts
```

Use:

```ts
import { parseFrontmatter } from "@mariozechner/pi-coding-agent";
```

Expected frontmatter shape:

```ts
interface AmpMentionFrontmatter {
  globs?: string | string[];
}
```

Normalize:

```ts
const globs = Array.isArray(frontmatter.globs)
  ? frontmatter.globs
  : typeof frontmatter.globs === "string"
    ? [frontmatter.globs]
    : [];
```

Inject only the parsed body, not the raw frontmatter.

---

### Glob Semantics

Use `minimatch`.

Normalize all paths to POSIX separators before matching.

Rules:

```ts
function normalizeAmpGlob(glob: string, mentionedFileDir: string, cwd: string): NormalizedGlob {
  const trimmed = glob.trim();

  if (trimmed.startsWith("./")) {
    return {
      baseDir: mentionedFileDir,
      pattern: trimmed.slice(2),
    };
  }

  if (trimmed.startsWith("../")) {
    return {
      baseDir: mentionedFileDir,
      pattern: trimmed,
    };
  }

  if (trimmed.startsWith("/")) {
    return {
      baseDir: filesystemRoot,
      pattern: trimmed.slice(1),
    };
  }

  return {
    baseDir: cwd,
    pattern: trimmed.startsWith("**/") ? trimmed : `**/${trimmed}`,
  };
}
```

Examples:

```yaml
globs:
  - "*.test.ts"
```

Matches:

```text
**/*.test.ts
```

```yaml
globs:
  - "src/components/**"
```

Matches:

```text
**/src/components/**
```

```yaml
globs:
  - "./local/**"
```

Matches relative to the mentioned file’s directory.

---

## Injection Strategy

### Why use `context`

`before_agent_start` only fires once per user prompt. Dynamic subtree guidance is often discovered after the model calls `read`.

The `context` event fires before each LLM request, including follow-up turns after tool execution. That makes it the right place to inject newly activated guidance.

### Message format

Use a hidden custom message:

```ts
{
  role: "custom",
  customType: "amp-agents-guidance",
  content: renderedGuidance,
  display: false,
  timestamp: Date.now(),
}
```

Pi converts this to an LLM user message via `convertToLlm()` in:

```text
packages/coding-agent/src/core/messages.ts
```

### Rendered guidance format

```md
# Amp-Compatible Agent Guidance

The following guidance files apply to the current task. Later, more specific files override earlier general guidance.

## /repo/AGENTS.md

...

## /repo/packages/web/AGENTS.md

...

## /repo/docs/typescript-conventions.md
Applies because `/repo/packages/web/src/App.tsx` matched `**/*.tsx`.

...
```

### De-duplication with Pi context

In `before_agent_start`, capture:

```ts
event.systemPromptOptions.contextFiles
```

Those paths were already added by Pi core.

Do not re-inject those exact files unless running in strict mode.

Still parse those files for `@` mentions.

---

## Compatibility Modes

### `augment-pi` mode

Default.

- Let Pi load its normal `AGENTS.md` / `CLAUDE.md`.
- Extension adds:
  - Amp global files
  - `AGENT.md`
  - `@` mentions
  - subtree files
  - glob-triggered guidance
- De-duplicates files already present in Pi’s system prompt.

This is easiest to install.

### `amp-strict` mode

Recommended for exact Amp behavior.

User launches Pi with:

```bash
pi --no-context-files
```

The extension owns all agent guidance injection.

Benefits:

- Avoids Pi loading `CLAUDE.md` when Amp would have preferred `AGENT.md`
- Avoids duplicate project context
- Allows exact Amp ordering

The extension should warn if `amp-strict` is enabled but Pi context files are still present.

---

## Commands

Register:

```ts
pi.registerCommand("agents-md", ...)
```

Supported invocations:

```text
/agents-md list
/agents-md reload
/agents-md debug
```

### `/agents-md list`

Show:

- Active agent files
- Active mentioned files
- Pending mentioned files with `globs`
- Last observed paths
- Diagnostics

### `/agents-md reload`

Re-scan all active files and mentions.

### `/agents-md debug`

Show raw matching decisions:

```text
docs/typescript-conventions.md
  globs:
    **/*.ts
    **/*.tsx
  matched by:
    packages/web/src/App.tsx
```

---

## Configuration

Support optional config file:

```text
.pi/amp-agents.json
```

Example:

```json
{
  "mode": "augment-pi",
  "stopAtHome": true,
  "includeAmpSystemFiles": true,
  "includeAmpUserFiles": true,
  "triggerTools": ["read", "edit", "write", "grep"],
  "enforceBeforeMutation": false,
  "maxGuidanceFileBytes": 65536,
  "maxMentionGlobMatches": 100,
  "allowAbsoluteMentionsFromProjectFiles": true,
  "ignoredDirectories": [".git", "node_modules", ".pi", "dist", "build"]
}
```

Defaults should favor Amp compatibility.

---

## Security Considerations

Amp supports absolute and home-relative mentions. That means a repository-controlled `AGENTS.md` could reference sensitive local files:

```md
See @~/.ssh/config
```

For Amp compatibility, support this, but document the risk.

Recommended safeguards:

- Emit diagnostics for absolute or home-relative mentions from project files
- Configurable block:

```json
{
  "allowAbsoluteMentionsFromProjectFiles": false
}
```

- Cap file size
- Cap glob expansion count
- Never execute referenced files
- Ignore mentions inside code blocks

---

## Performance Considerations

Avoid scanning the whole repository at startup.

Use lazy subtree discovery:

- Startup: global/user/ancestor only
- Runtime: walk ancestors of touched file path
- Mention globs: expand only when an active agent file mentions them
- Conditional guidance: match observed paths against precompiled minimatch patterns

Cache:

- File contents by path and mtime
- Parsed mentions
- Parsed frontmatter
- Glob matchers

Invalidate on:

- `/agents-md reload`
- Pi `/reload`
- New session start

---

## Known Non-Parity With Amp

Even with the extension, some differences remain:

1. Pi CLI does not expose editor workspace roots the same way Amp IDE integrations do.
2. If Pi’s built-in context loading is enabled, Pi may already have injected some files before the extension runs.
3. Bash path inference will not be fully Amp-compatible unless we add command parsing.
4. The Pi startup header will only show Pi resource-loader context files, not extension-injected guidance. Use `/agents-md list`.

---

## Test Plan

### Mentioned-guidance boundary tests

Drive the public `MentionedGuidanceCatalog` interface rather than testing parser/glob helpers in isolation:

- Direct `@docs/style.md` mentions activate the mentioned document immediately.
- `@docs/**/*.md` mentions expand to multiple mentioned documents and respect `maxMentionGlobMatches`.
- Mentioned documents with no `globs` frontmatter are always active.
- Mentioned documents with `globs` frontmatter remain pending until `observePath()` receives a matching path.
- Existing `**/*.ts` frontmatter globs are not double-prefixed.
- `./local/**` and `../shared/**` frontmatter globs resolve relative to the mentioned file directory.
- Mentions inside fenced code blocks, email addresses, and package names are ignored.
- Absolute and home-relative mentions from project files emit security diagnostics or are blocked based on config.
- Missing, unreadable, and oversized mentioned documents produce diagnostics.

### Discovery tests

- Load `AGENTS.md` before `AGENT.md` before `CLAUDE.md`
- Load ancestor files in stable order
- Load subtree `AGENTS.md` after observing a path below it
- Do not load sibling subtree files

### Pi integration tests

Use Pi’s extension test patterns and faux provider if this lands in `packages/coding-agent/test/suite/`.

Important integration cases:

- Initial prompt receives active ancestor guidance.
- After a `read` tool call for `packages/web/src/App.tsx`, next model request includes `packages/web/AGENTS.md`.
- A mentioned `docs/typescript.md` with `globs: ["**/*.ts"]` is injected only after a TypeScript file is observed.
- Pi-loaded context files are not duplicated in `augment-pi` mode.
- `amp-strict` mode with `--no-context-files` injects all Amp-discovered files.

---

## Implementation Notes

Start from these existing examples:

```text
examples/extensions/claude-rules.ts
examples/extensions/prompt-customizer.ts
examples/extensions/tool-override.ts
```

`claude-rules.ts` is the closest conceptual starting point: it scans rule files and appends guidance. This extension generalizes that approach with Amp discovery, mentions, globs, and dynamic context injection.

No core Pi changes are required for v1. If later upstreaming into Pi core, the natural place would be:

```text
packages/coding-agent/src/core/resource-loader.ts
```

Specifically by replacing or extending `loadProjectContextFiles()` with Amp-compatible discovery and making `ResourceExtensionPaths` support context-file providers.
