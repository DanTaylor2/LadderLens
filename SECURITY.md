# Security

Report issues affecting the current main branch through [GitHub private vulnerability reporting](https://github.com/DanTaylor2/LadderLens/security/advisories/new) when available. If disabled, ask the maintainer for a private contact channel without disclosing details publicly.

Include the revision, browser version, observed behaviour and impact. Use synthetic examples only. Never attach production SIP traces, credentials or identifying call details to issues, PRs or reports.

## Maintainer checks

Run `npm ci --ignore-scripts`, `npm audit --audit-level=high`, `npm test`, `npm run build` and `node --test checks/security.mjs`. Verify that the production preview can parse a synthetic trace and export a diagram without unexpected network requests.

The Pages workflow packages and deploys only from main. Select GitHub Actions as the Pages source and restrict the github-pages environment to main. The CodeQL workflow uses advanced setup. Check repository support and avoid running a conflicting default setup.
