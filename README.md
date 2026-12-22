<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Coder for Orca. Sign in from the sidebar. The plugin downloads the CLI and registers one SSH host.">
</p>

<p align="center">
  <img src="./assets/readme/workflow.svg" width="100%" alt="Four steps: add the deployment URL, paste the session token, register the host, then sync SSH in Settings.">
</p>

## Start

Orca 1.4.247 or newer. Coder 2.29.0 or newer. macOS, Linux, and Windows.

1. Open the **Coder** panel.
2. Add the deployment URL, for example `https://coder.example.com`.
3. Open the login page and paste the session token. Orca stores it as a plugin secret.
4. Start the workspace if it is stopped, then register it.

Add another URL when you use more than one deployment. Each deployment keeps its own session.

## The host

The plugin writes one `Host` block into your OpenSSH config. The name is one concrete host. It contains no `*`, `?`, or `!`.

| System | Config file |
| --- | --- |
| macOS and Linux | `~/.ssh/config` |
| Windows | `%USERPROFILE%\.ssh\config` |

`ProxyCommand` runs the downloaded CLI with `coder ssh --stdio`, using the same flags as the [Coder extension for VS Code](https://github.com/coder/vscode-coder).

Open **Settings → SSH** and click **Sync ~/.ssh/config** (or **Add all**). If the host is still missing, click **Add Target**, choose it in the OpenSSH config picker, and click **Save**.

The block sets `StrictHostKeyChecking` to `no`, matching the VS Code extension, because the session goes through the Coder CLI.

## Not in this version

You can sign in, list workspaces, start a stopped workspace, and register one running workspace.

- Creating a workspace from a template
- An Open in Orca button on the Coder server
- Installing agent CLIs inside the workspace
- A listing in the Orca catalog

## Signature check

The plugin downloads the CLI from your deployment and checks the detached signature against Coder's release key before it runs the binary. The session token stays in plugin secrets. The SSH config does not contain it.

The check uses [OpenPGP.js](https://github.com/openpgpjs/openpgpjs) 5.11.3, which is LGPL-3.0-or-later. That license is in [`vendor/LICENSE`](vendor/LICENSE). That code keeps its own license. The rest of this project is [Apache 2.0](LICENSE), copyright Digital Lab Austria GmbH. Copies and changes must keep the [`NOTICE`](NOTICE) file.
