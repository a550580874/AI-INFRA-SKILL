# Codex RDP file bridge

Use `PROTOCOL.md` for the protocol and `DEPLOY_WINDOWS.md` for Windows deployment. On Mac, start with `python3 -B mac/bridge.py verify` and `python3 -B mac/live.py status`. An advancing heartbeat plus a fresh random ping identifies the live share. Keep the current bridge ID and Windows execution records across restarts.

Use only explicitly approved aliases and operations. A writable shared directory grants the ability to submit scripts to configured hosts through the Windows user's SSH account. Limit write access to trusted operators and keep credentials outside the share. Begin live verification with `hostname && whoami && pwd` and inspect the actual output before using a target.

Use `python3 -B mac/live.py --help` for submission options. If a startup probe shows a BOM before the first command, use `--bom-first-line` for that environment and inspect stderr. Save each printed task ID. After a timeout, disconnect, or interruption, query the same ID with `python3 -B mac/bridge.py result UUID`. An unknown outcome requires checking the target before any retry.

Keep the Windows worker in the current RDP user's ordinary PowerShell window. For a controlled stop, create `stop.request` in its local installation folder and wait for `Stopped.`. See the deployment guide for the exact command.
