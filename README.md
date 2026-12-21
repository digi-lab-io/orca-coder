# Coder

This Orca plugin signs in to one or more Coder deployments, lists your workspaces, starts a stopped workspace, and registers that workspace as one SSH host.

You do not install the Coder CLI. The plugin downloads the CLI binary that matches the deployment, checks its signature, and keeps the binary in plugin storage.

## One-time setup

1. Open the Coder panel.
2. Add the deployment URL, such as `https://coder.example.com`.
3. Open the login page and paste the session token. The token is stored with the plugin secrets API.
4. Start the workspace if it is stopped, then register the SSH host.

Orca does not have an API that adds an SSH target. The plugin writes one concrete `Host` block to `~/.ssh/config`. The host name has no wildcard. Its `ProxyCommand` is the downloaded CLI, using the same `coder ssh --stdio` flags as the Coder extension for VS Code.

Then open Settings, go to SSH, and click Sync ~/.ssh/config (or Add all). If the host is still missing, click Add Target, open the OpenSSH config picker, choose the host, and click Save.

The host block turns off strict host key checking, as the VS Code extension does, because the connection goes through the Coder CLI.

## Not in this version

Creating a workspace from a template is not in this version. Neither is an Open in Orca button, a Coder server module, or installing agent CLIs inside the workspace.

This repository is not published to the Orca catalog.

The CLI signature check uses [OpenPGP.js](https://github.com/openpgpjs/openpgpjs) 5.11.3, which is LGPL-3.0-or-later. Its license is in `vendor/LICENSE`. The rest of this project is MIT.
