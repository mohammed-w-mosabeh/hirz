# Kubernetes (Helm)

The chart lives in `deploy/helm/hirz` (ADR 0043). Hirz runs as **one** pod with a persistent volume.

## 1. Image

The chart defaults to the signed release image `ghcr.io/mohammed-w-mosabeh/hirz` at the chart's
`appVersion`. To pin it, set `image.digest` (digests are listed in
[install/README.md](install/README.md#published-images)), for 0.1.0:
`--set image.digest=sha256:51fa8b7ce83b5da6cb3ac4fbffd4287013bdc3e07afa5baef929eefa6de800b7`. Verify the signature first
([SECURITY.md](../SECURITY.md#verifying-release-images)).

To use your own build instead, push it to a registry your cluster can pull from and set
`image.repository` / `image.tag`:

```sh
docker build -t registry.example.com/hirz:0.1.0 .
docker push registry.example.com/hirz:0.1.0
```

## 2. Master key (recommended)

```sh
kubectl create namespace hirz
head -c 32 /dev/urandom | base64 > master.key          # keep a copy somewhere safe, offline
kubectl -n hirz create secret generic hirz-master-key --from-file=master-key=master.key
```

Without it, Hirz generates a key in the data volume on first start; the install notes show how to copy it
out. Losing the key means losing the encrypted data.

## 3. Install

```sh
helm install hirz deploy/helm/hirz -n hirz \
  --set publicUrl=https://hirz.example.com \
  --set masterKey.existingSecret=hirz-master-key \
  --set ingress.enabled=true --set ingress.className=nginx --set ingress.host=hirz.example.com
kubectl -n hirz logs deploy/hirz | grep "setup code"
```

Passkeys need HTTPS: give the ingress a certificate (`ingress.tls.secretName`, or cert-manager annotations).

## Common settings

| Value                      | Default      | Notes                                                                    |
| -------------------------- | ------------ | ------------------------------------------------------------------------ |
| `publicUrl`                | — (required) | The URL people open Hirz at.                                             |
| `trustProxy`               | `1`          | Hops of reverse proxy to trust (`HIRZ_TRUST_PROXY`).                     |
| `masterKey.existingSecret` | —            | Secret with the master key under `masterKey.key`.                        |
| `persistence.size`         | `1Gi`        | SQLite database, generated key, local backups.                           |
| `database.existingSecret`  | —            | Secret with `HIRZ_DB_URL` (PostgreSQL) under `database.key`.             |
| `env` / `envFrom`          | `[]`         | Any other `HIRZ_*` setting; put passwords in a Secret and use `envFrom`. |
| `ingress.*`                | off          | Host, class, annotations, TLS secret.                                    |
| `networkPolicy.enabled`    | `false`      | Only the ingress controller's namespace may connect.                     |

The pod runs as UID 65532 with a read-only root filesystem and no capabilities. The data volume is kept
when you uninstall the release; delete the PVC yourself if you really mean to remove everything.

## Check the chart

```sh
helm lint deploy/helm/hirz --set publicUrl=https://hirz.example.com
helm template t deploy/helm/hirz --set publicUrl=https://hirz.example.com | kubeconform -strict -summary
```
