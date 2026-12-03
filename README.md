# Quick Sync

Sync Obsidian notes with your own server. End-to-end encryption, git-style
merging, no lost files.

- Notes and attachments, offline edits, line-level conflict resolution.
- The server stores ciphertext only: the key never leaves your devices.
- One Go binary and PostgreSQL; the admin panel is built in.

Quick Sync needs your own server — there is no hosted service.

## Install

`Settings → Community plugins → Quick Sync`, or copy `main.js`, `manifest.json`
and `styles.css` into `<vault>/.obsidian/plugins/quick-sync/`.

Then create a storage in the server panel and paste its pairing link into the
plugin via **Connect to storage**. For every next device use
**New device link** in a device that is already connected — no password is
involved anywhere.

## Server

PostgreSQL and an HTTPS reverse proxy. Build with `go build ./cmd/quicksync`;
setup and deployment are described in [docs/DEPLOY.md](docs/DEPLOY.md).

## Documentation

[Install](docs/INSTALL.md) ·
[Deploy](docs/DEPLOY.md) ·
[Architecture](docs/ARCHITECTURE.md) ·
[Sync and merge](docs/SYNC.md) ·
[Security](docs/SECURITY.md)

Docs are in Russian. [Русская версия README](docs/README.ru.md).

## License

MIT
