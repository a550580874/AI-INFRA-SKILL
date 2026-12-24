# Mac preparation and operation

Use Python 3 with the standard library. Open Windows App and share a specific Mac folder through RDP folder redirection. Pick the folder you actually intend to expose to the Windows user and check both sides can write. The Mac- and Windows-facing names may differ. Connect or reconnect only as needed to make that mapping active.

## Prepare the share

For a new bridge, use a dedicated folder. If the folder already contains a working bridge, verify and use that copy. The initializer will not replace existing files or silently repair an incomplete release.

```bash
SKILL="$HOME/.codex/skills/rdp-ssh-bridge"
SHARE="$HOME/Desktop/codex-bridge"
python3 -B "$SKILL/scripts/prepare.py" "$SHARE"
cd "$SHARE"
python3 -B mac/bridge.py verify
python3 -B mac/test_bridge.py
```

The `verify` output gives `bridge_id`, version and `manifest_sha256`. Provide the manifest SHA-256 to the operator separately so it can be compared independently of the RDP share. Windows uses the generated copy in that share. If relocating the share or deployment, preserve the original local task journal. One default Windows installation under `%LOCALAPPDATA%\CodexBridge` supports one bridge at a time.

Now give the Windows operator `WORKBUDDY_DEPLOY_WINDOWS.txt` or one of the manual deployment guides. Different hosts may restrict writes from an agent subprocess. In that case, capture the failing API and error, and let the current RDP user try the ordinary PowerShell steps. Successful writeback through a separate agent file tool does not verify the worker path.

## Confirm the live worker

Verify a moving heartbeat, the worker's identity and the protocol/bridge IDs. Then send a random ping. With the packaged `mac/live.py`, observed heartbeat progression is measured on the Mac and the most recent worker timestamp is used to create the request, which handles modest cross-host clock differences. Two consecutive frames must match the process and identity. If the original bridge client already has correct timestamps, it can also submit directly.

```bash
cd "$SHARE"
python3 -B mac/live.py status
python3 -B mac/live.py ping --wait 75
```

Confirm the new result matches the current worker identity and nonce. The status JSON contains `online_by_mac_clock` as well as `heartbeat_advancing`. If there is no live worker, check the Windows window/log or deploy report. For a bridge without `mac/live.py`, use its already-tested client and compare the Windows and Mac clock if the live heartbeat appears stale. Avoid copying releases over a running bridge.

## Approved SSH operations

After following the Windows SSH setup guide, use each confirmed alias for a read-only identity check. `myhost` is just a placeholder.

```bash
python3 -B mac/live.py ssh myhost --script 'hostname && whoami && pwd' --wait 90
python3 -B mac/live.py ssh myhost --file command.sh --timeout 60 --wait 90
```

Each script uses an independent Linux `sh -s` session. Declare its working directory and environment inside the script. When a probe specifically shows U+FEFF before the first command, add `--bom-first-line` to the packaged live client. It adds one blank first line and leaves any BOM diagnostic in stderr. The actual command output and exit code still need checking. In a compatible existing client, provide the blank line explicitly with `--script $'\nhostname && whoami && pwd'` in Bash or Zsh. A BOM in the file bytes and a BOM emitted by redirected stdin are separate possibilities. Capture evidence before attributing the behavior to an endpoint security product.

```bash
python3 -B mac/live.py ssh myhost --bom-first-line --script 'hostname && whoami && pwd' --wait 90
python3 -B mac/bridge.py status UUID
python3 -B mac/bridge.py result UUID --wait 30
```

Use the task UUID emitted on stderr. CLI code `0` means a requested wait returned success or an asynchronous submission was published. Inspect its JSON state. Codes `1`, `2`, `3`, `4` and `5` correspond to failure, local validation/I/O error, pending, unknown and rejected. For a pending, interrupted or unknown task, check the original ID. Use `replay UUID` only for an explicit deduplication test on a successful side-effect-free request before expiry. Compare the cached receipt and preserve the original result.

For acceptance, verify both output streams and an intentional nonzero exit code. Compare the returned host, user and directory with the authorized target. Record a small report with task IDs, worker/target identities and what was independently checked. Never promote an offline test or a startup status flag to a live SSH success.
