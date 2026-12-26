# RDP SSH Bridge

A Codex skill for accessing authorized SSH targets through a Windows remote desktop and a redirected Mac folder. It includes the Mac client, Windows PowerShell worker, local installer, launcher, configuration template, and deployment instructions.

## Install in Codex

From a checkout of the AI-INFRA-SKILL repository on the codex/precision-ablation-graph branch, copy the skill folder into your local skills directory.

    mkdir -p "$HOME/.codex/skills"
    cp -R rdp-ssh-bridge "$HOME/.codex/skills/rdp-ssh-bridge"

In Codex, invoke $rdp-ssh-bridge. Start with [SKILL.md](SKILL.md) and the [Mac setup guide](references/mac.md).

## Windows deployment

- [Agent prompt](references/windows-agent-prompt.txt) for WorkBuddy or another Windows agent
- [Quick manual commands](references/windows-manual-quick.md) and [step-by-step manual commands](references/windows-manual-steps.md)
- [Windows OpenSSH target setup](references/windows-ssh.md)
- [Bundled Windows files](assets/bridge/windows) including the worker, installer, launcher and configuration template

Run scripts/prepare.py from the skill to generate the actual deployable share, a bridge ID, and its checksum manifest. The packaged templates start without SSH targets or credentials.
