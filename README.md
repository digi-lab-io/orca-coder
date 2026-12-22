<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="orca-coder, an Orca plugin. Open a Coder workspace in Orca. The plugin downloads the CLI, guides one connect, and opens it as a project.">
</p>

<p align="center">
  <img src="./assets/readme/workflow.svg" width="100%" alt="Steps: add the deployment URL, paste the session token, then click Open in Orca.">
</p>

## Why full access?

Orca has one level for plugins that run their own code, `trusted-worker`, and always shows it
as **Full access**. The sandboxed level cannot run programs or write files, and this plugin
needs both. Its only declared capabilities are its own storage and its own secrets.

What it does with that access:

- **Programs it runs:** the Coder CLI it downloads from your deployment, only after the
  signature check (`version` and `login`; `ssh` runs it as the SSH `ProxyCommand`);
  `ssh` to your `coder-<workspace>` hosts; and Orca's own `orca` CLI (`host list`,
  `environment list`, `repo list`, `repo add`, and `host connect` if Orca has it; on your
  **Remove from Orca** click also `environment forget` and `host rm`).
- **Files on your computer:** its own blocks in `~/.ssh/config`, between
  `# --- START CODER ORCA …` and `# --- END CODER ORCA …` lines, with a copy in
  `~/.ssh/config.coder-orca.bak` before it removes blocks; and its plugin data folder in
  Orca's user data (the CLI, its signature, and the CLI's config folders). To find that folder
  it reads `storage.json` of the `*.coder-remote` folders there.
- **Network:** only your deployment URL (Coder API, CLI download, signature), and
  `releases.coder.com` for the signature when the deployment has none, without the token.
  Your browser opens `<deployment>/cli-auth` when you click **Open login page**.
- **Session token:** in Orca's plugin secrets, and, because the SSH host runs the CLI, also
  in the CLI's config folder in the plugin data folder (`cli/<deployment>/session`, mode
  0600). Never in `~/.ssh/config`. **Sign out** and **Remove deployment** first end the session
  on the Coder server (`POST /api/v2/users/logout`, which deletes exactly this token; no CLI
  needed), then delete both copies. If the server cannot be reached within 5 seconds or refuses,
  the local copies are still deleted and the panel says that the token stays valid on the
  server until it expires (7 days with Coder's default token lifetime). Coder's
  Account → Tokens page does not list this kind of session, so it cannot be revoked there. An
  already invalid token counts as signed out.
- **Inside the Coder workspace:** it starts a stopped workspace, lists folders, and creates a
  folder only for the default `~/coder-<workspace>` or when you confirm one.

What it does not do: it never stops or deletes a Coder workspace, never writes outside its
own marked blocks in `~/.ssh/config`, never sends the token to any host but your deployment,
and never removes Orca hosts, servers or projects unless you click **Remove from Orca**, which
removes only the host and server named `coder-<workspace>`, never projects.

## Start

Orca 1.4.316 or newer. Coder 2.29.0 or newer. macOS, Linux, and Windows.

1. Open the **Coder** panel.
2. Add the deployment URL, for example `https://coder.example.com`.
3. Open the login page and paste the session token. Orca stores it as a plugin secret.
4. Click **Open in Orca** next to a workspace.

**Open in Orca** starts the workspace if it is stopped and waits until it runs. It downloads
the CLI the first time and writes the SSH host `coder-<workspace>`. Then:

1. The first time for a Coder workspace, the panel asks which folder in it to open, with a small
   folder browser over SSH:
   - **Open ~/coder-<workspace> (default)** in one click; the default is the only folder created
     by itself (`mkdir -p`).
   - **Folder to open** at the top: the folder **Open this folder** uses, as `~/…`.
   - **‹ Back**, **Forward ›** (history, like a file manager) and a breadcrumb from your remote
     home, each part a button, in one toolbar you can move through with the arrow keys.
   - The subfolders of the current folder (one read-only listing per level): click a row, or
     Tab to it and press Enter, to go into it; **.. (up)** goes up. Git repositories come first,
     with their branch read from `.git/HEAD` (for example `myrepo  ⎇ main  ›`). Each row has a
     small **Open** button to open that subfolder without going into it. A **Show hidden
     folders** switch, a filter box for long lists (30 shown at a time). Folders with spaces or
     unusual characters are left out and counted.
   - **New folder here** asks for a name and creates it only when you click **Create folder**.
   - **Type a path instead** (collapsed) for `~/…` or an absolute path; a typed folder that does
     not exist is created only after you confirm.
   - A slow listing shows a spinner; a failed one (for example "Permission denied") shows the
     error with **Retry**. Everything is reachable with the keyboard.

   Orca names the project after the folder's last part, so `~/myrepo` becomes the project
   `myrepo`. The choice is remembered for that workspace; **Change folder** asks again. With
   Orca connected to the host, the plugin adds that folder as a project (the same step as
   **+ project**), or reuses the project Orca already has for exactly that folder. Other
   projects on the host are never touched.
2. If the target is not connected yet, the panel shows this step, with the exact host name:
   "Open Settings → SSH hosts and click Connect next to coder-test. If coder-test is not listed,
   click Restore removed hosts… there first. Then press ⌘N and pick coder-test under Run on."
   (Ctrl+N on Linux and Windows.) It checks every 3 seconds, for up to 10 minutes, and continues
   by itself as soon as the target is connected. **Cancel** stops waiting. The timeout message
   repeats the step. If the panel reloads meanwhile, it keeps waiting, and an open folder
   browser comes back at the same folder.
3. The project shows up in the sidebar with a short success line in the panel. The plugin
   cannot switch the window to it; click it in the sidebar.

The list refreshes by itself every 3 seconds while a workspace is starting, stopping, deleting
or pending, and whenever the panel comes back into view. When a Coder workspace is deleted, the
plugin removes the SSH entry it wrote for it from `~/.ssh/config` (only its own marked block,
after a copy to `~/.ssh/config.coder-orca.bak`) and shows a line with a **Remove from Orca**
button. Only when you click it, the plugin runs, for exactly `coder-<workspace>`:

1. `orca environment forget --environment coder-<workspace> --yes`, if Orca runs a server by that name;
2. `orca host rm --host ssh:<id>` for the SSH host named `coder-<workspace>`;
3. removes the plugin's SSH entry for it, if it is still there.

The panel shows the result of each step. Other hosts, servers and projects are never touched.

Orca remembers removed hosts: its `~/.ssh/config` import does not add `coder-<workspace>` back,
even when you create a Coder workspace with the same name later. Orca's CLI cannot tell the
plugin about removed hosts, so the connect step and the timeout message name the way back:
**Settings → SSH hosts → Restore removed hosts…**.

The plugin first tries `orca host connect`, so it connects by itself once Orca has that command.
Orca 1.4.316 does not, and no plugin method or `commands.run` action opens Create workspace or
Run on, so the one click stays with you.

Orca names a project after its folder, and its CLI cannot rename one, hence the folder name.

### How it talks to Orca

The plugin API cannot see SSH targets, the Orca server on them, or their projects
([docs/orca-host-api-gap.md](docs/orca-host-api-gap.md)), so the plugin runs Orca's public CLI:
`orca host list`, `orca host connect` (when available), `orca repo list --environment <server>`
and `orca repo add --environment <server> --path <folder> --kind folder`. It needs no Orca
permissions beyond its own storage and secrets.

## The host

The plugin writes one `Host` block into your OpenSSH config. Orca and `ssh` show its `Host`
name, which is short: `coder-<workspace>`, for example `coder-dev`. It becomes
`coder-<owner>-<workspace>`, then gets the deployment added, only when another entry in the
file already uses that name (the Neovim plugin, another deployment). `HostName` stays the long
`coder-orca.<deployment>--<owner>--<workspace>`, which the Coder CLI resolves. No name contains
`*`, `?`, or `!`.

### Blocks from 0.1.1 and older

Older versions used the long name as the `Host` name, so Orca labeled the target
`coder-orca.http_local…`. The next **Open in Orca** replaces that block in place, never
duplicating it, as `Host coder-dev coder-orca.…--dev`. Because the long name stays as a second
name, an Orca SSH target you already imported under it, and the projects on it, keep working.

To get the short label in Orca, open **Settings → SSH** and click **Sync ~/.ssh/config**. It
adds `coder-dev` as a new target. Open your folder on it again, then remove the old target in
Settings (or with `orca host rm`). The old target's projects do not move by themselves.

| System | Config file |
| --- | --- |
| macOS and Linux | `~/.ssh/config` |
| Windows | `%USERPROFILE%\.ssh\config` |

`ProxyCommand` runs the downloaded CLI with `coder ssh --stdio`, using the same flags as the [Coder extension for VS Code](https://github.com/coder/vscode-coder).

The panel shows it only as a small "Advanced" line after you open a workspace. If the plugin
cannot write the SSH config, the panel shows the block and a **Save host block** button.

The block sets `StrictHostKeyChecking` to `no`, matching the VS Code extension, because the session goes through the Coder CLI.

## Use with OpenIDEA

The host `coder-<workspace>` also works in [OpenIDEA](https://github.com/l0ng-ai/openidea), with no OpenIDEA plugin. Tested with OpenIDEA 0.1.62 on macOS:

1. **Tools → SSH Configurations**, **+**, Host `coder-<workspace>`, Authentication type **OpenSSH config and authentication agent**, **Test Connection**.
2. **File → Remote Development**, choose that configuration, set **Project directory**, **Open**. The first connection installs `openidea-server` in the workspace.

The workspace must be running: the `ProxyCommand` uses `--disable-autostart`, so start it first, for example with **Open in Orca**. Other tools that read `~/.ssh/config`, including `ProxyCommand`, should work the same way (not tested).

## Not in this version

You can sign in, list workspaces, and open one as an Orca project, starting it if it is stopped.

- Creating a workspace from a template
- An Open in Orca button on the Coder server
- Installing agent CLIs inside the workspace
- A listing in the Orca catalog

## Signature check

The plugin downloads the CLI from your deployment and checks the detached signature against Coder's release key before it runs the binary. The session token is kept in plugin secrets and in the CLI's config folder (see Why full access?). The SSH config does not contain it.

The check uses [OpenPGP.js](https://github.com/openpgpjs/openpgpjs) 5.11.3, which is LGPL-3.0-or-later. That license is in [`vendor/LICENSE`](vendor/LICENSE). That code keeps its own license. The rest of this project is [Apache 2.0](LICENSE), copyright Digital Lab Austria GmbH. Copies and changes must keep the [`NOTICE`](NOTICE) file.
