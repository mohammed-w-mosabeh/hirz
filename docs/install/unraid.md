# Unraid

Hirz installs on Unraid as an ordinary Docker container. There's no Community Applications template
yet, so add it by hand (two minutes), or use the Docker Compose Manager plugin with the
[minimal compose file](README.md#a-minimal-compose-file).

## 1. Prepare the appdata folder

Open the Unraid terminal (or SSH) and give the folder to the container's non-root user:

```sh
mkdir -p /mnt/user/appdata/hirz
chown -R 65532:65532 /mnt/user/appdata/hirz
```

## 2. Add the container

**Docker** tab → **Add Container**. Turn on **Advanced View** (top right) and fill in:

| Field            | Value                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| Name             | `hirz`                                                                                                          |
| Repository       | `ghcr.io/mohammed-w-mosabeh/hirz:0.1.0@sha256:51fa8b7ce83b5da6cb3ac4fbffd4287013bdc3e07afa5baef929eefa6de800b7` |
| Network Type     | `bridge`                                                                                                        |
| WebUI            | `http://[IP]:[PORT:8080]/`                                                                                      |
| Extra Parameters | `--read-only --tmpfs /tmp --security-opt no-new-privileges:true --cap-drop ALL`                                 |

To build from source instead, see [Build from source](README.md#build-from-source) and use your local
image name as the Repository.

Then use **Add another Path, Port, Variable…**:

| Type     | Name       | Container         | Host / Value                                    |
| -------- | ---------- | ----------------- | ----------------------------------------------- |
| Port     | Web UI     | `8080`            | `8080` (or any free port)                       |
| Path     | Data       | `/data`           | `/mnt/user/appdata/hirz`                        |
| Variable | Public URL | `HIRZ_PUBLIC_URL` | `http://<unraid-ip>:8080`, or your https domain |

**Apply**. Unraid pulls the image and starts it.

## 3. First run

Click the container icon → **Logs**, find `First-run setup code: …`, open the WebUI and finish the
wizard. **Save the master key** it shows, somewhere off the array.

Passkeys need HTTPS. If you already run SWAG, Nginx Proxy Manager or Traefik on Unraid, see
[reverse-proxy.md](reverse-proxy.md). Otherwise choose password + authenticator app.

## Notes

- **Appdata backup:** the CA Appdata Backup plugin can include `/mnt/user/appdata/hirz`. Stop the container
  during the backup (the plugin does this by default) so the SQLite file is consistent. Hirz's own
  encrypted backups (`HIRZ_BACKUP_PASSPHRASE_FILE`) are a good second copy.
- **Updates:** the Repository is pinned by digest, so **Check for Updates** won't offer anything. Edit the
  container, paste the new release's reference from [Published images](README.md#published-images),
  and **Apply**. (With `ghcr.io/mohammed-w-mosabeh/hirz:latest` instead, Docker tab → **Check for
  Updates** → **Update** works.) Migrations run at start, with a pre-migration copy in
  `/mnt/user/appdata/hirz/backups`.
- **Agent:** run `ghcr.io/mohammed-w-mosabeh/hirz-agent` (pinned reference in [Published images](README.md#published-images)) with Network Type `host` to scan your LAN
  ([docs/agent.md](../agent.md)).
- If the container exits at start with a permission error on `/data`, the `chown` in step 1 was skipped
  or undone (for example by "New Permissions" on the share). Run it again.
