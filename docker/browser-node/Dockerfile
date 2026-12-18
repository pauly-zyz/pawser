# Pawser browser node: headful Chromium in Xvfb, streamed over VNC, driven over CDP.
# Base image ships Chromium + all of its system deps, Xvfb and Node, pinned to
# the same Playwright version as packages/browser (playwright-core 1.66.1).
FROM mcr.microsoft.com/playwright:v1.66.1-noble

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends iptables x11vnc fonts-noto-color-emoji fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/* \
 # The Playwright image ships every engine; we only need Chromium.
 && rm -rf /ms-playwright/firefox-* /ms-playwright/webkit-* /ms-playwright/chromium_headless_shell-*

# Managed Chromium policy: applies to the agent *and* to a human during takeover.
# Playwright's build is Chrome for Testing (reads /etc/opt/chrome_for_testing);
# plain Chromium builds read /etc/chromium. Install for both.
COPY policies.json /etc/opt/chrome_for_testing/policies/managed/pawser.json
COPY policies.json /etc/chromium/policies/managed/pawser.json

WORKDIR /opt/runner
COPY runner/package.json ./
# Optional build secret "ca": extra CA bundle for builds behind a TLS-inspecting proxy.
RUN --mount=type=secret,id=ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/ca npm install --omit=dev --no-audit --no-fund \
 && npm cache clean --force
COPY runner/runner.ts ./
COPY entrypoint.sh /usr/local/bin/pawser-entrypoint
RUN chmod 0755 /usr/local/bin/pawser-entrypoint \
 && mkdir -p /profile && chown pwuser:pwuser /profile

# Profile data lives here (a per-profile volume mounted by the runtime).
VOLUME ["/profile"]
EXPOSE 8080
# Entrypoint starts as root only to install the egress firewall, then drops to
# pwuser with an empty capability bounding set and no_new_privs.
ENTRYPOINT ["/usr/local/bin/pawser-entrypoint"]
