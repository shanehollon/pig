# pig

`pig` runs Pi inside a local Linux microVM using Gondolin and QEMU. The current
project is mounted read-write at `/workspace`; the rest of the guest is isolated.

The default image is aimed at Java and Kotlin development. It contains JDK 17,
JDK 25, Node.js 24, Pi, and common build tools.

> [!IMPORTANT]
> At runtime, pig mounts your existing Pi settings, authentication, extensions,
> packages, and global skills. Your normal Pi environment is available without
> baking it into the image. See [Pi configuration](#pi-configuration).

## First-time setup

Requirements:

- macOS or Linux on `arm64` or `x86_64`
- Node.js 23.6 or newer
- Docker, or OrbStack on macOS, running while the image is built
- QEMU, `lz4`, and `e2fsprogs`

Pig is tested end to end on Apple Silicon macOS. Its Linux paths use Gondolin's
supported QEMU backend, but have not yet been exercised by this project's test
environment.

1. Install pig from npm:

   ```sh
   npm install --global @shanehollon/pig
   ```

   The package includes the compiled CLI and default image sources. No clone or
   TypeScript build is needed. These instructions apply once the package has
   been published; see [Development and publishing](#development-and-publishing)
   to install a local package before the first release.

2. Install the VM host tools.

   macOS:

   ```sh
   brew install qemu lz4 e2fsprogs
   ```

   Debian or Ubuntu on ARM64:

   ```sh
   sudo apt install qemu-system-arm qemu-utils lz4 e2fsprogs
   ```

   Debian or Ubuntu on x86_64:

   ```sh
   sudo apt install qemu-system-x86 qemu-utils lz4 e2fsprogs
   ```

3. Check the host setup:

   ```sh
   pig doctor
   ```

4. Build the default VM image:

   ```sh
   pig image build
   ```

   Docker is only needed to build or rebuild an image. Normal `pig` runs use
   QEMU and do not require Docker.

5. Start Pi from any project:

   ```sh
   cd ~/projects/my-app
   pig
   ```

The initial image build takes longer than a normal launch. Rebuild it only after
changing the Dockerfile or other image contents, including the installed Pi
version. Pi settings, extensions, and skills do not require an image rebuild.

After a new release, update the CLI with:

```sh
npm install --global @shanehollon/pig@latest
```

### Nix installation (x86_64 Linux)

From a clone of this repository, install Pig with:

```sh
nix profile install .
pig doctor
pig image build
```

The flake includes Node.js, QEMU, `lz4`, `e2fsprogs`, and the Docker client.
Building the guest image still requires a running Docker-compatible daemon;
normal VM launches do not. You can also run Pig without installing it using
`nix run . -- doctor`, or run the build and tests with `nix flake check`.

## Everyday commands

```sh
pig                                 # start Pi in the current project
pig "explain this project"          # pass arguments directly to Pi
pig --continue                      # continue the latest pig session
pig shell                           # open a shell in the VM
pig exec -- java -version           # run one command in the VM
pig exec -- ./gradlew test          # run a project command in the VM
pig status                          # show resolved paths and configuration
pig doctor                          # check host dependencies and image status
pig image update                    # rebuild the image to match your host Pi
```

Override resources for one run:

```sh
pig run --memory 4G --cpus 6 -- --continue
```

The defaults are 3 GiB of RAM and four vCPUs. These are VM limits, not resources
permanently reserved while `pig` is stopped.

Host-backed mounts are presented as owned by the VM's root user. This keeps
guest process ownership consistent with `/workspace` and allows JVM tools that
use the local Attach API, including Mockito's inline mock maker, to attach
without project-specific JVM agent configuration.

## Pi configuration

**Your existing Pi environment is reused automatically.** The `~/.pi/agent`
directory is mounted read-write in the VM, so local settings, authentication,
extensions, and installed packages are immediately available to `pig`. Global
skills under `~/.agents/skills` are mounted read-only. Active pig sessions are
stored separately under `~/.pig/sessions`.

Pi itself is installed in the VM image. On interactive startup, Pig compares
the image's Pi version with your host's `pi --version`. If they differ, it offers
to rebuild the image with the exact host version, then launches the new image.
Rebuilding requires Docker. Declining keeps the existing image and remembers
your choice for that version mismatch; another host version change prompts again.
Scripts, pipes, and other noninteractive runs only print a notice and continue
with the current image. If Pi is not installed on the host, no comparison is made.

You can rebuild explicitly at any time:

```sh
pig image update
pig image build --pi-version 0.99.2  # select an exact npm version
```

Image builds default to the host Pi version when installed, otherwise the
Dockerfile's default. Startup rebuilds reuse the original Dockerfile, context,
and image reference. For imported images or unavailable source files, Pig prints
instructions instead of offering an automatic rebuild.

The host-only `extensions/gondolin` extension is hidden inside the VM to avoid
recursively starting another VM. Hide additional host-only paths with
`piExcludedPaths` in the configuration:

```json
{
  "piExcludedPaths": ["extensions/my-host-only-extension"]
}
```

Entries are relative to `~/.pi/agent`. Exclusion only affects the guest; it does
not alter the host files. On macOS hosts, shared packages containing native Node
modules may not run in the Linux guest and require a Linux-compatible build.

## Project configuration

`pig` reads user defaults from `~/.pig/config.json`, then searches upward from
the current directory for `.pig.json`. Project settings override user settings;
network allowlists are merged.

Example `.pig.json`:

```json
{
  "memory": "4G",
  "cpus": 6,
  "network": {
    "allowedHosts": ["artifacts.example.com"]
  },
  "secrets": {
    "ARTIFACT_TOKEN": {
      "env": "ARTIFACT_TOKEN",
      "hosts": ["artifacts.example.com"]
    }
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

Private, loopback, and link-local destinations are blocked even when their
hostname appears in `allowedHosts`. To permit an internal service, add it to
`allowedInternalHosts` in the user configuration at `~/.pig/config.json`:

```json
{
  "network": {
    "allowedHosts": ["nexus.example.com"],
    "allowedInternalHosts": ["nexus.example.com"]
  }
}
```

For safety, project `.pig.json` files cannot set `allowedInternalHosts`.

### Host TCP services

Pig can give the VM narrowly scoped access to TCP services published on the
host, such as Redis or PostgreSQL containers. Configure mappings in the user
configuration at `~/.pig/config.json`:

```json
{
  "tcp": {
    "hosts": {
      "localhost:6379": "127.0.0.1:6379",
      "localhost:5432": "127.0.0.1:5432"
    }
  }
}
```

The mapping key is the hostname and optional port used inside the VM. The value
is the host-side destination and must include a port. Loopback mappings require
an explicit port and transparently forward that guest `localhost` port to the
host, so existing test configuration does not need to change. A mapped loopback
port is reserved and cannot also be used by a service running inside the VM.

Named aliases are also supported when explicit names are preferred:

```json
{
  "tcp": {
    "hosts": {
      "redis.pig.internal:6379": "127.0.0.1:6379"
    }
  }
}
```

Containers must publish those ports to the host. Binding them to host loopback
keeps them private to the machine:

```yaml
services:
  redis:
    ports:
      - "127.0.0.1:6379:6379"
  postgres:
    ports:
      - "127.0.0.1:5432:5432"
```

TCP mappings bypass Pig's HTTP allowlist for exactly the configured endpoint,
so they can only be declared in the user configuration. Project `.pig.json`
files cannot add or change them.

To populate host variables without exporting them in every shell, set
`"envScript": "~/.pig/env.sh"` in `~/.pig/config.json`. Pig sources this script
on the host before it resolves `secrets`; exported values stay out of the VM and
are exposed only through Gondolin placeholders. For safety, `envScript` is not
allowed in project `.pig.json` files, and the script must be owned by you and
not writable by other users.

```sh
# ~/.pig/env.sh
export ARTIFACT_TOKEN="..." # or load it from a local credential source
```

Without an `envScript`, set the referenced variable on the host before starting
pig:

```sh
export ARTIFACT_TOKEN="..."
pig
```

The `secrets` object key is the environment variable exposed in the guest, and
`env` names the source variable on the host. The guest receives a placeholder,
not the real value. Gondolin substitutes the secret only in outbound HTTP
requests to the listed hosts. Those hosts must also appear in `allowedHosts`.

HTTP egress is restricted to configured hosts. Gondolin's generated CA is added
to both guest JDK truststores so Gradle and Maven work through the filtered TLS
proxy.

## Custom images

Use the bundled [Dockerfile](images/jvm/Dockerfile) as a starting point for OS
tools or runtime dependencies, then build and name your image:

```sh
pig image build \
  --dockerfile ./Dockerfile.pig \
  --context . \
  --tag pig-my-project:latest
```

Select it in `.pig.json`:

```json
{
  "image": "pig-my-project:latest"
}
```

A custom image must provide `/bin/sh` and `/usr/local/bin/pi`; `/bin/bash` is
also required by `pig shell`. To support Pi version selection during a rebuild,
its Dockerfile must use `ARG PI_VERSION` when installing Pi. For automatic Java
TLS setup, use the default JDK locations:

```text
JAVA_HOME=/opt/java/openjdk
JAVA_25_HOME=/usr/lib/jvm/temurin-25-jdk
```

## Files and cleanup

Generated images, caches, sessions, certificates, and runtime files live under
`~/.pig`. The CLI and bundled image sources live in the npm installation. The
workspace and shared Pi configuration are visible to guest code, so do not add
sensitive host mounts such as `~/.ssh` or `~/.aws`.

Remove the installed command:

```sh
npm uninstall --global @shanehollon/pig
```

Uninstalling preserves `~/.pig`, the shared `~/.pi/agent` directory, and Docker's
normal build cache. Remove `~/.pig` separately if you also want to delete generated
images, caches, certificates, and sessions.

## Development and publishing

Contributors can build and link a checkout:

```sh
git clone https://github.com/shanehollon/pig.git
cd pig
npm ci
npm run check
npm link
```

Verify the actual npm package with:

```sh
npm run check:package
```

This builds a tarball, checks its file allowlist, and installs it into a temporary
prefix with production dependencies and install scripts disabled. It verifies
the installed `pig` command and bundled image sources from a separate workspace.
It does not require Docker or start a VM.

To install the same tarball locally before publishing:

```sh
npm pack
npm install --global ./shanehollon-pig-0.1.0.tgz
pig --help
```

For a release, update the version with `npm version`, sign in with `npm login`,
then run:

```sh
npm publish
```

Publishing runs the type checks, tests, and installed-package verification first.
The package contains only the CLI, compiled JavaScript, default image sources,
README, license, and npm metadata. Local configuration, credentials, caches,
tests, and Git history are excluded from the tarball.
