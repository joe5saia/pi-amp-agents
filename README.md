# pi-amp-agents

Pi extension for Amp-compatible agent guidance discovery.

It loads `AGENTS.md`, `AGENT.md`, and `CLAUDE.md` using Amp-like precedence, resolves `@file` / `@glob` mentions in agent files, and honors YAML frontmatter `globs:` in mentioned documentation so file-type-specific guidance activates when matching paths are read or edited.

## Install / use

From this package directory:

```bash
npm install
pi -e ./extensions/amp-agents.ts
```

As a Pi package, install or reference the package and Pi will load `./extensions` via the `pi.extensions` entry in `package.json`.

For closest Amp parity, launch Pi with context files disabled:

```bash
pi --no-context-files -e ./extensions/amp-agents.ts
```

## Command

```text
/agents-md list
/agents-md reload
/agents-md debug
```

## Optional config

Create `.pi/amp-agents.json` in a project:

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
