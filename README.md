<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Coder for Orca. Sign in from the sidebar. The plugin downloads the CLI and opens the workspace in an Orca terminal.">
</p>

<p align="center">
  <img src="./assets/readme/workflow.svg" width="100%" alt="Steps: add the deployment URL, paste the session token, then click Open in Orca.">
</p>

## Start

Orca 1.4.316 or newer. Coder 2.29.0 or newer. macOS, Linux, and Windows.

1. Open the **Coder** panel.
2. Add the deployment URL, for example `https://coder.example.com`.
3. Open the login page and paste the session token. Orca stores it as a plugin secret.
4. Click **Open in Orca** next to a workspace.

**Open in Orca** starts the workspace if it is stopped and waits until it runs. It downloads
the CLI the first time and writes the SSH host. Then it opens a terminal in the Orca workspace
you have focused, runs `ssh` into the Coder workspace, and switches to that terminal. If no
Orca workspace is focused, it uses the first one on this computer.

### What it does not do

You get a shell in the Coder workspace, in an Orca terminal. You do not get a remote project:
Orca's file explorer, editor, source control and agents still run on your computer, not in
the Coder workspace. Orca's plugin API cannot add an SSH target or open a folder on one
([docs/orca-host-api-gap.md](docs/orca-host-api-gap.md)). For a remote project, add the
host once in **Settings → SSH** (**Sync ~/.ssh/config** imports it), then open a folder on it.

Add another URL when you use more than one deployment. Each deployment keeps its own session.

## The host

The plugin writes one `Host` block into your OpenSSH config. The name is one concrete host. It contains no `*`, `?`, or `!`.

| System | Config file |
| --- | --- |
| macOS and Linux | `~/.ssh/config` |
| Windows | `%USERPROFILE%\.ssh\config` |

`ProxyCommand` runs the downloaded CLI with `coder ssh --stdio`, using the same flags as the [Coder extension for VS Code](https://github.com/coder/vscode-coder).

The panel shows it only as a small "Advanced" line after you open a workspace. If the plugin
cannot write the SSH config, the panel shows the block and a **Save host block** button.

The block sets `StrictHostKeyChecking` to `no`, matching the VS Code extension, because the session goes through the Coder CLI.

## Not in this version

You can sign in, list workspaces, and open one in an Orca terminal, starting it if it is stopped.

- Creating a workspace from a template
- A remote project in Orca (see above)
- An Open in Orca button on the Coder server
- Installing agent CLIs inside the workspace
- A listing in the Orca catalog

## Signature check

The plugin downloads the CLI from your deployment and checks the detached signature against Coder's release key before it runs the binary. The session token stays in plugin secrets. The SSH config does not contain it.

The check uses [OpenPGP.js](https://github.com/openpgpjs/openpgpjs) 5.11.3, which is LGPL-3.0-or-later. That license is in [`vendor/LICENSE`](vendor/LICENSE). That code keeps its own license. The rest of this project is [Apache 2.0](LICENSE), copyright Digital Lab Austria GmbH. Copies and changes must keep the [`NOTICE`](NOTICE) file.
