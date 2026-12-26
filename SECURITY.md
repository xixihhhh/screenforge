# Security Policy

## Local-First Security Architecture

ScreenForge is designed to run **100% locally** with zero cloud uploads, zero analytics, and zero third-party runtime requests:
- The browser studio operates strictly in local RAM/Canvas2D and exposes a live `PerformanceObserver` audit badge (`0 B` external transfer).
- The local HTTP server (`screenforge studio`) binds to `127.0.0.1` by default, applies path-traversal protection on static file serving, caps JSON request bodies to 20 MB, and restricts CORS to `localhost` / `127.0.0.1`.
- All FFmpeg invocations use parameterized `execFile` / `spawn` argument arrays (never shell string interpolation) to prevent command injection.

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories at:
https://github.com/xixihhhh/screenforge/security/advisories/new

Please include reproduction steps, affected version, and impact. We aim to acknowledge reports within 48 hours and release a patched build promptly.
