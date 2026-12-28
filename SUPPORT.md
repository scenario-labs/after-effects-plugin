# Support

Scenario for After Effects is an open-source After Effects plugin (a docked panel, a script that runs in After Effects, and a local server for AI agents) maintained by Scenario. This page says where to look and whom to ask.

## Using the plugin

- Start with the [User Guide](docs/USER_GUIDE.md), including [When something goes wrong](docs/USER_GUIDE.md#when-something-goes-wrong) and [If the panel does not appear](docs/USER_GUIDE.md#if-the-panel-does-not-appear), and [Known limitations](docs/KNOWN_LIMITATIONS.md) for what this build does not do yet.
- For agents (Claude Code, Codex, Cursor, Claude Desktop), see [Working with an AI agent](docs/USER_GUIDE.md#working-with-an-ai-agent) and the [tool reference](docs/MCP.md).
- For models, Creative Units and account settings, see the [Scenario Knowledge Base](https://help.scenario.com).
- For changes between versions, read the [changelog](CHANGELOG.md). Published versions are on the [releases page](https://github.com/scenario-labs/after-effects-plugin/releases).

## Bugs, change requests and questions

Use the [issue chooser](https://github.com/scenario-labs/after-effects-plugin/issues/new/choose). Search the [existing issues](https://github.com/scenario-labs/after-effects-plugin/issues) first. For a question, open a blank issue with a title starting with "Question:".

Before filing a bug, collect:

- The After Effects version (After Effects > About After Effects on macOS) and your operating system.
- The plugin version from Settings > About in the panel.
- For an agent problem, the local server's version (in Terminal: `"$HOME/Library/Application Support/Scenario/After Effects/app/server/.venv/bin/python" -I -m scenario_after_effects --version`), the agent client, and what `scenario_status` answers.
- The action, model and steps to reproduce, what you expected and what happened.
- The text of **Copy diagnostics** (Settings): versions, switch states, job counts and recent error types, without keys, secrets or prompts. The panel shows the text before copying it.

Public issues and attachments are visible to everyone. Never include an API key, an API secret, a signed download URL, team or project ids, or a project or artwork you do not want published.

## Account, billing, credits, API keys and security

Keep these matters out of public issues. Write to [support@scenario.com](mailto:support@scenario.com) or use in-app support at [app.scenario.com](https://app.scenario.com). Report security vulnerabilities as described in [SECURITY.md](SECURITY.md).

## What to expect

Plugin issues are handled on a best-effort basis, without a response-time commitment. Support for your Scenario account or subscription goes through the Scenario channels above.
