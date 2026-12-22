# What Orca's plugin API is missing for a Remote-SSH style open

Checked against Orca 1.4.316, host API 1.10, on 2026-12-22.

**Open in Orca** opens a terminal that runs `ssh <alias>`. For the VS Code Remote-SSH
experience (a remote project with Orca's file explorer, editor and agents on the Coder
workspace), a worker needs host methods that do not exist yet:

1. **Add or find an SSH target by alias.** For example `ssh.target.ensure({ alias })`, returning
   the `hostId` (`ssh:…`). This is what Settings → SSH → Add Target and Sync ~/.ssh/config do.
   Today there is no host method, and no CLI command either (`orca host` only lists and removes
   targets).
2. **Map a target to its alias.** `workspace.list` and `project.list` give only an opaque
   `hostId`, with no label, so a plugin cannot tell whether a target for the alias already exists.
3. **Open a folder on that target as a workspace.** For example
   `workspace.openFolder({ hostId, path })`. `workspace.create` only makes Git worktrees in an
   existing project.

With those three, the button becomes: start the workspace → write the SSH block → ensure the
target → open `~` (or the project folder) on it → `workspace.open`.
