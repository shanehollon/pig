# pig

`pig` runs [Pi](https://github.com/earendil-works/pi) inside a local
[Gondolin](https://github.com/earendil-works/gondolin) QEMU microVM. The current
project is the only host workspace mounted read-write into the guest.

The guest image is built for JVM work and contains:

- Eclipse Temurin JDK 17 (default) and JDK 25
- Node.js 24 and Pi
- common source, build, archive, and diagnostic tools

No Pi packages or extensions are installed by default. Pi configuration belongs
to the user, not the base image.

All generated state lives under `~/.pig` by default. Set `PIG_HOME` to move it.

## Install

Requirements:

- Node.js 23.6 or newer
- QEMU
- Docker (OrbStack is fine)
- `lz4` and `e2fsprogs`

On macOS:

```sh
brew install qemu lz4 e2fsprogs
npm ci
npm run check
npm run build
npm link
pig doctor
pig image build
```

Then run Pi from a project directory:

```sh
cd ~/projects/my-app
pig
```

Arguments not recognized as `pig` commands are passed to Pi:

```sh
pig "explain this project"
pig --continue
pig run --memory 4G --cpus 4 -- --continue
```

Open a diagnostic shell with `pig shell`, or run a non-interactive command:

```sh
pig exec -- java -version
pig exec -- ./gradlew test
```

The guest exports `JAVA_HOME=/opt/java/openjdk` and
`JAVA_25_HOME=/usr/lib/jvm/temurin-25-jdk`.

## Custom images

Build from your own Dockerfile and assign it a separate Gondolin image reference:

```sh
pig image build \
  --dockerfile ./Dockerfile.pig \
  --context . \
  --tag pig-my-project:latest
```

Then select it in `.pig.json`:

```json
{
  "image": "pig-my-project:latest"
}
```

The bundled [JVM Dockerfile](images/jvm/Dockerfile) is intended as a starting
point. A custom image must provide `/bin/sh` and `/usr/local/bin/pi`. `/bin/bash`
is needed for `pig shell`. To retain automatic Java TLS configuration, install
JDKs at the `JAVA_HOME` and `JAVA_25_HOME` paths shown above. Keep Pi extensions,
skills, and package configuration in the shared Pi agent directory; custom images
are for system tools and runtime dependencies.

## State layout

```text
~/.pig/
├── config.json             # optional user configuration
├── images/                 # Gondolin image store
├── checkpoints/            # reserved for optional disk checkpoints
├── pi/platform/            # Linux-specific Pi binaries and temporary files
├── sessions/<project>/     # persistent Pi conversations
├── cache/gradle/<project>/ # isolated Gradle dependency cache
├── ssl/                    # Gondolin's per-pig MITM CA
├── runtime/                # running VM registry/sockets
├── metadata/               # image build records
└── tmp/                    # disposable image-build files
```

The configured Pi agent directory defaults to `~/.pi/agent` and is mounted
read-write at `/opt/pig/pi-agent`. Settings, authentication, extensions, and
other portable resources are therefore shared with local Pi immediately. Use
`/reload` to pick up changes during an already-running Pi session.

The host-side `extensions/gondolin` extension is masked inside the guest to
prevent recursively starting another VM. Add other host-only paths with
`piExcludedPaths`; entries are relative to the Pi agent directory and disappear
from the guest without being removed from the host.

Pi-managed binaries, temporary files, and sessions overlay the shared directory
from `~/.pig`, so a macOS `fd` or `rg` binary is never executed in Linux. npm and
git package trees are shared so installed extensions and their resources are
immediately available. Packages with native Node modules are not portable across
macOS and Linux and should instead be installed in a custom image. Global skills
from `~/.agents/skills` are mounted read-only when that directory exists.

## Configuration

`pig` loads `~/.pig/config.json`, then searches upward from the current directory
for `.pig.json`. Project values override user values. Allowed network hosts are
merged so project configuration can add repositories without repeating defaults.

Example `.pig.json`:

```json
{
  "memory": "4G",
  "cpus": 4,
  "piConfigDir": "~/.pi/agent",
  "piExcludedPaths": ["extensions/my-host-only-extension"],
  "network": {
    "allowedHosts": ["artifacts.example.com"]
  },
  "mounts": [
    {
      "host": "~/reference-data",
      "guest": "/reference-data",
      "readonly": true
    }
  ]
}
```

The default VM uses 3 GiB RAM and four vCPUs. QEMU does not eagerly preallocate
all guest RAM, but a busy VM can grow to the configured amount. Use project
configuration or `pig run --memory ... --cpus ...` for heavier or lighter work.

HTTP/TLS egress is denied except for explicitly allowed hosts. Optional secrets
configured in `config.json` or `.pig.json` use Gondolin placeholders: real values
stay on the host and are substituted only for the configured destination hosts.
At VM startup, `pig` adds Gondolin's generated CA to both guest JDK truststores so
Gradle and Maven retain normal certificate validation through the egress proxy.

## Security boundary

The workspace, shared Pi agent directory, project-specific Gradle cache, Pi
state, and any additional configured mounts are visible to code in the guest.
Changes to shared Pi settings, authentication, and extensions persist directly
to the host. Do not mount your home, `~/.ssh`, or `~/.aws`. Treat all data
exposed to the guest as readable and, unless explicitly read-only, writable by
the agent. Avoid updating the same Pi configuration concurrently from host and
guest processes.

## Cleanup

Remove the command and all generated state:

```sh
npm unlink --global @shanehollon/pig
rm -rf ~/.pig
```

The source checkout can then be deleted independently. Docker may retain normal
layer cache from image builds; `pig` never performs a broad Docker cache prune.
