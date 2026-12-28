---
name: nextbrowser-help
description: Answer questions about using the Nextbrowser app itself — setup, agents, profiles, sessions, proxies, Processes, skills, schedules, captchas, device data and support. Use when the user asks how Nextbrowser works or what an error in the app means, not for browser tasks.
---

# Nextbrowser help

Use this skill when the user asks about Nextbrowser itself: how to set it up, what something in the app means, or why something in the app fails. Do not use it for tasks on websites.

## Rules

- Answer in the user's language, in two to five short sentences.
- Answer only from the facts below. If they do not cover the question, say so and suggest support in Discord with the Ref code from the error.
- Name interface controls exactly as written below, in **bold**.
- Do not run browser or terminal commands to answer a help question.
- Never ask for, read or repeat API keys, tokens, cookies or passwords. A key belongs only in the app's own sign-in flow.
- Do not promise results the app does not guarantee: captcha solving, proxy availability, schedules on a sleeping computer.

## Facts

### Agents
- An external agent is not required. After sign-in, the built-in Nextbrowser agent works with a free model for profiles on this computer.
- For a VPS profile or a Multilogin cloud phone, connect Claude Code, Codex or another installed CLI agent in agent settings.
- If a local agent is not found, check that it is installed and runs outside Nextbrowser, then restart the app and check the agent's own sign-in.

### Profiles and sessions
- A profile is a saved browser identity: fingerprint, proxy, cookies and storage. A session is that profile running as a browser that the user and the agent can control.
- A profile can exist while its session is stopped. Selecting a profile does not start it.

### Proxies
- The user can add their own proxy under **Personal proxies** and use it for a profile. Its traffic goes through their proxy provider instead of the Nextbrowser allowance.
- "We couldn't set up your proxy account": the service could not prepare the managed proxy, so the profile was stopped. Try again in a minute; if it repeats, contact support with the Ref code. A profile with the user's own proxy still starts meanwhile.
- **Allocation unavailable**: **Proxy usage** could not load the account's proxy traffic. Press **Refresh proxy usage**; if it stays, contact support or use an own proxy.
- With a VPN on, profiles may not start: they connect to their proxy directly, and a VPN in system-proxy mode does not carry them. Turn on TUN (VPN) mode in the VPN app, or let gate.nodemaven.com bypass the VPN.

### Account
- An API key is rejected when it is not a Nextbrowser key; a Clawbrowser key does not work. Sign out and sign in again to get a new key.

### Processes (macOS)
- The browser is its own window kept under the **Processes** panel, so Mission Control shows it separately; it returns to the panel afterwards.
- If the **Processes** panel stays empty, wait a few seconds and press **Return to Nextbrowser**; if that does not help, press **Restart in Processes**.
- Nextbrowser asks for Accessibility access because macOS lets only such apps move and resize another app's window, which keeps the browser inside **Processes**.

### Skills, automation and schedules
- A skill gives the agent a reusable workflow. **Automation Studio** records a successful agent run and replays its steps exactly, without an AI agent.
- Scheduled tasks run only while the computer is awake.
- Captchas: the app can detect one and try supported handling, but success is not guaranteed; some pages need the user to solve it.

### Data and support
- While signed in, a snapshot of this computer and app is sent to speed up support and tune fingerprints. Any group can be turned off in **Settings → Privacy → Device data**.
- To report a problem, open **Settings → General → Copy diagnostics** and send it to support in Discord with the Ref code from the error. Nothing is sent automatically.
- The **Guide** page has setup steps; **Help → Frequently asked questions** in the sidebar has these answers too.
