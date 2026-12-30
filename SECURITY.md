# Security

## Reporting a vulnerability

**Don't open a public issue.** Use GitHub's private report: [Report a vulnerability](https://github.com/GuiMRDS/reator-llm-local/security/advisories/new). Only the maintainer sees it. Portuguese or English, as you prefer.

Say which version and system you use, how to reproduce it and what an attacker gains. The project is kept by one person, so there is no guaranteed response time.

Fixes go into the latest version only: there are no parallel maintained versions.

## What the Reator promises

A way around any of these is a vulnerability:

- The Daemon answers only on `127.0.0.1` and refuses requests with another `Host` (DNS rebinding). A web page open in your browser can't command it ([ADR-0002](docs/adr/0002-standalone-daemon-on-fixed-localhost-port.md)).
- It runs a fixed set of actions, never a command someone sends.
- Agents (MCP and Gateway) can't delete model files, and can't change anything through the MCP unless you choose the Controle (Control) level ([ADR-0012](docs/adr/0012-mcp-permission-levels-and-control.md), [ADR-0013](docs/adr/0013-gateway-for-agents.md)).
- The text of questions and answers is never stored.
- It never asks for an administrator password.

## Known limits

These are documented choices, not vulnerabilities:

- **No login.** Any program already running on your machine can talk to the Daemon.
- **The app isn't signed yet.** The hashes of a download come from the same release, so they protect the download, not the release itself ([ADR-0018](docs/adr/0018-update-with-consent.md)).
