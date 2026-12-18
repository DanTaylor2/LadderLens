# LadderLens

Visualize and troubleshoot SIP call flows from Ribbon SBC diagnostic exports.

LadderLens is a browser-based tool that parses Ribbon SBC Edge WebUI diagnostic logs, correlates ingress and egress call legs, and renders interactive call ladder diagrams. It targets support engineers investigating calls traversing Microsoft Teams, Ribbon SBCs, Cisco CUCM, and PSTN carriers.

[GitHub Pages deployment](https://dantaylor2.github.io/LadderLens/)

## Privacy and security

The browser parses logs locally. Loading the site still contacts its host. Production builds block page scripts from making fetch, WebSocket and similar connections. The development server uses live reload and does not apply this policy.

Treat source logs and downloaded reports as sensitive. Redaction removes raw headers, SDP and free-text findings, but timing and call patterns remain. Review every export before sharing. Close the tab when finished and remove downloads you no longer need.

See [SECURITY.md](SECURITY.md) for confidential reporting instructions.

## Local SIP peer names

Open **SIP peers** before or after loading a log. Enter a label and one or more comma-separated IPv4 or IPv6 addresses. Select **Save locally** to update the ladder and the inspector. Matching uses exact remote transport addresses. Missing addresses cannot be matched. Remove all rows and save to clear the settings.

LadderLens keeps these mappings in browser local storage on the current origin. They survive refreshes in a normal browser profile. Other pages on the same origin can access this storage. Use a dedicated origin if you need isolation. LadderLens does not send mappings to a server, write them to log files or include custom labels in exported reports. Private exports can still include original IP addresses and SIP data.

## Features

- **Interactive call ladders** — SVG call flow diagrams with color-coded arrows (green for 2xx, yellow for 1xx, red for 4xx/5xx/6xx). Click any message to inspect headers, SDP, and raw log lines.
- **Automatic leg correlation** — Correlates ingress (InviteServer) and egress (InviteClient) legs by CID across signaling groups.
- **Automated troubleshooting** — Flags error responses, timeouts, retransmissions, codec mismatches, and number rewrites with contextual explanations. Select a call for suggested checks and use **Inspect** to open the supporting SIP messages. Diagnostics match INVITE responses and ACKs by dialog and sequence, flag provisional SDP and compare dialled numbers across legs. A missing message may reflect a partial trace. The indicated peer is a starting point for investigation, and signalling alone cannot confirm audio quality.
- **SMM diff view** — Compare Before-SMM and After-SMM versions of SIP messages to see exactly what the SBC's manipulation rules changed.
- **Export** — Download call ladders as SVG, PNG, standalone HTML reports, JSON data, or Markdown summaries. Built-in redaction strips sensitive fields before sharing.
- **Streaming parser** — Handles files up to 200MB via Web Worker with progress reporting. UI stays responsive during import.

## Supported Formats

- Ribbon SBC SWe **11.x** WebUI diagnostic exports
- Ribbon SBC SWe Edge **12.1.0** WebUI records with local timestamps and PID fields
- Ribbon SBC SWe **13.x** WebUI diagnostic exports

## Getting Started

```bash
npm install
npm run dev
```

Open the local URL shown in your terminal, then drag and drop a Ribbon SBC diagnostic log file onto the page.

## Building for Production

```bash
npm run build
```

Output is in `dist/` — a static site you can host anywhere (GitHub Pages, S3, any web server). No backend required.

## Running Tests

```bash
npm test
```

## How It Works

1. **Parse** — Log lines are tokenized and SIP messages are extracted, including reassembly of multi-part MSGID blocks (v13) and classification of SMM copies.
2. **Correlate** — Messages are grouped into calls by CID. Within each call, messages are split into ingress and egress legs by session type and signaling group.
3. **Analyze** — A rule engine evaluates each call for error responses, timeouts, retransmissions, codec mismatches, and number transformations.
4. **Render** — An SVG call ladder is drawn with participant lifelines and message arrows. Selecting a message opens a detail inspector with headers, SDP, and raw log context.

## License

MIT

## Author

[Matthew Gamble](https://mgamble.ca)
