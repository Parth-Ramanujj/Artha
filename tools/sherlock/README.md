# Sherlock (two-tier username check)

A copy of [Sherlock](https://github.com/sherlock-project/sherlock) (MIT, see `LICENSE`), based on upstream commit `0c2ed94`, with a priority-platform tier added. It checks only whether a username exists; it is a standalone Python CLI and is not wired into the Artha server.

```powershell
cd tools/sherlock
python -m venv venv
venv\Scripts\python -m pip install -e .
venv\Scripts\sherlock user123                   # Tier 1: Instagram, Facebook, WhatsApp, Telegram, LinkedIn, YouTube, X (Twitter)
venv\Scripts\sherlock --all --csv user123       # Tier 1, then every other site
venv\Scripts\sherlock --secondary-only user123  # every other site only
```

Details, status meanings and hosting notes: [docs/README.md, "Priority platforms"](docs/README.md#priority-platforms).
Tests: `venv\Scripts\python -m pip install pytest jsonschema rstr` then `venv\Scripts\python -m pytest`.
