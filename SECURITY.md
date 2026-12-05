# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `v2.0.x` | Yes |
| `< 2.0.0` | No |

## Architecture & Security Model

Whipleash is a **100% static, client-side Progressive Web App**:

- **Zero Whipleash Backend:** There are no Whipleash servers, user accounts, databases, or telemetry endpoints.
- **Local Storage:** Song data and cached media live in the user's browser (`IndexedDB`, `CacheStorage`, `localStorage`, `sessionStorage`).
- **Bring-Your-Own-Cloud (BYOC) Sync:** Optional OAuth sync communicates directly between the user's browser and Dropbox (PKCE App Folder `/Apps/Whipleash/`) or Google Drive (restricted `drive.file` scope `/Whipleash/`). OAuth client IDs are public SPA identifiers with zero client secrets embedded.
- **Safe Rendering:** Markdown notes/lyrics are rendered via `react-markdown` without raw HTML injection (`rehype-raw` is not used); PDFs and scores are parsed locally inside Web Workers.

## Reporting a Vulnerability

If you discover a security vulnerability (such as XSS, OAuth token handling flaws, path traversal in backup/share ZIP parsing, or CSP/header regressions):

1. **Do not open a public GitHub issue** with exploit details.
2. Report it privately using **GitHub Security Advisories** ("Report a vulnerability") at:
   https://github.com/rstrutz/whipleash/security/advisories/new
3. Include clear reproduction steps, affected browser/platform, and expected vs. actual behavior.

We will acknowledge reports within 72 hours and coordinate a fix and disclosure timeline with you.
