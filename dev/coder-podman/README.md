# Throwaway Coder for the orca-coder real-instance test

**TEST ONLY.** Every credential here is public and throwaway. Nothing is persisted:
`down` deletes users, templates, workspaces and tokens.

One Coder server (`ghcr.io/coder/coder:v2.40.2`, built-in Postgres, no volumes) plus a
one-shot `coder-init` container that creates:

- admin user `admin` / `admin@example.test` / password `TestOnly-Passw0rd!`
- template `docker` (the `docker` example bundled in the Coder CLI)
- workspace `test`, built once and left **stopped**, so the plugin can list and start it
- a 7-day session token, printed at the end of the init logs

## Up

```sh
podman machine start            # macOS
podman compose up -d
podman compose logs -f coder-init   # ~3 min on first run (Terraform providers); ends with the token
```

URL: http://localhost:3000 (log in with the admin user above).

`coder-init` runs once per `up`. If you run it again against a server that's already set
up, it loops on `coder login` and never finishes, so run `down` first.

## Podman socket (macOS, rootless podman machine)

Workspaces are containers that Coder creates through the podman API socket *inside the VM*.
Compose mounts it at `/var/run/docker.sock`. The default is
`/run/user/501/podman/podman.sock`. Check yours:

```sh
podman info --format '{{.Host.RemoteSocket.Path}}'   # unix:///run/user/<uid>/podman/podman.sock
PODMAN_SOCKET=/run/user/<uid>/podman/podman.sock podman compose up -d   # if <uid> is not 501
```

This is the VM path, not the macOS forwarding socket
(`podman machine inspect` → `.../podman-machine-default-api.sock`). Two settings in
`compose.yaml` make it work: `userns_mode: keep-id:uid=1000,gid=1000` (the socket is
mode 0660 and owned by your VM user) and `security_opt: label=disable` (SELinux in the VM
blocks access otherwise). If your podman machine is rootful, use `/run/podman/podman.sock`.

## Session token

The init logs print one: `podman compose logs coder-init | tail -1`. To make another:

```sh
curl -s http://localhost:3000/api/v2/users/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.test","password":"TestOnly-Passw0rd!"}'   # → {"session_token":"..."}
```

Or in the web UI: http://localhost:3000/cli-auth.

## Point the orca-coder plugin at it

In Orca's Coder plugin settings, add the deployment URL `http://localhost:3000`, open the
login page and paste the token, then register the host and sync SSH. The workspace `test`
should be listed as stopped. Starting it from the plugin creates the container
`coder-admin-test` in podman.

## Down

```sh
podman compose down
podman ps -a --filter name=coder-admin- -q | xargs -r podman rm -f   # workspace containers
podman volume ls -q --filter name=coder- | xargs -r podman volume rm   # workspace home volumes
```

Workspace containers and volumes are created by Coder, not compose, so `down` leaves them.

## Gotchas

- `403 Forbidden` pulling from ghcr.io: a stale `ghcr.io` login in your podman auth file.
  Pull anonymously once: `echo '{}' >/tmp/a.json && podman pull --authfile /tmp/a.json ghcr.io/coder/coder:v2.40.2`.
- The `docker` example asks for JetBrains IDEs. The CLI sends `""` for that empty list,
  so init passes `--parameter 'jetbrains_ides=[]'`. In the web UI, leave the list empty.
