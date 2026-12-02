# The image scripts/test-in-ubuntu runs the suite in: Ubuntu 24.04, as CI's
# ubuntu-latest runner is, with tmux 3.4 from Ubuntu's own packages, dash as
# /bin/sh (Ubuntu's default), and no `claude` anywhere (AGENTS.md section 9).
FROM ubuntu:24.04

ARG NODE_MAJOR
ARG PLAYWRIGHT_VERSION
ENV DEBIAN_FRONTEND=noninteractive

# python3: roost reads hook payloads with it. procps: `ps`, which roost's
# report filter and test/integration/teardown.test.ts both use.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tmux git ca-certificates curl xz-utils python3 procps \
 && rm -rf /var/lib/apt/lists/*

# Node: the newest release of the major .nvmrc names, from nodejs.org, checked
# against the SHA-256 list published beside it.
RUN set -eu; \
    case "$(dpkg --print-architecture)" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) echo "unsupported arch" >&2; exit 1 ;; esac; \
    base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"; \
    curl -fsSL "$base/SHASUMS256.txt" -o /tmp/SHASUMS256.txt; \
    file="$(grep -o "node-v[0-9.]*-linux-${arch}.tar.xz" /tmp/SHASUMS256.txt | head -n 1)"; \
    curl -fsSL "$base/$file" -o "/tmp/$file"; \
    (cd /tmp && grep " $file\$" SHASUMS256.txt | sha256sum -c -); \
    tar -xJf "/tmp/$file" -C /usr/local --strip-components=1 --no-same-owner; \
    rm -f "/tmp/$file" /tmp/SHASUMS256.txt; \
    node --version

# The system libraries Chromium needs, for the Playwright version the
# lockfile pins. The browser itself is downloaded at run time, into a cache
# volume, by the same version.
RUN npx -y "playwright@${PLAYWRIGHT_VERSION}" install-deps chromium && rm -rf /root/.npm

# Not root: CI's runner is not root either, and tmux, roost and ps behave
# differently for root. Its cache (npm's, and the Playwright browser) is
# /cache, where scripts/test-in-ubuntu mounts a volume that outlives the run.
RUN useradd -m -s /bin/bash tester && install -d -o tester -g tester /cache
ENV XDG_CACHE_HOME=/cache npm_config_cache=/cache/npm
USER tester
