#!/bin/sh
# Installs the egress firewall, then drops all privileges and starts the runner.
# Fails closed: if the firewall cannot be installed the container exits.
set -eu

: "${PAWSER_BLOCKED_CIDRS:?PAWSER_BLOCKED_CIDRS must be set by the runtime}"

reject() {
  iptables -A OUTPUT -p tcp -d "$1" -j REJECT --reject-with tcp-reset
  iptables -A OUTPUT -d "$1" -j REJECT --reject-with icmp-admin-prohibited
}

iptables -F OUTPUT
# Replies on connections the control plane opened to us (CDP/VNC on :8080).
iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
# Docker's embedded DNS resolver for user-defined networks.
iptables -A OUTPUT -d 127.0.0.11/32 -j ACCEPT
# Development/test-only exceptions (the API refuses to set this in production).
for cidr in $(echo "${PAWSER_ALLOW_CIDRS:-}" | tr ',' ' '); do
  iptables -A OUTPUT -d "$cidr" -j ACCEPT
done
for cidr in $(echo "$PAWSER_BLOCKED_CIDRS" | tr ',' ' '); do
  reject "$cidr"
done

# No IPv6 egress at all (the runtime also disables IPv6 via sysctl).
if command -v ip6tables >/dev/null 2>&1; then
  ip6tables -F OUTPUT 2>/dev/null || true
  ip6tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT 2>/dev/null || true
  ip6tables -P OUTPUT DROP 2>/dev/null || true
fi

# Drop to pwuser: no capabilities, empty bounding set, no_new_privs.
exec setpriv --reuid=pwuser --regid=pwuser --init-groups \
  --inh-caps=-all --bounding-set=-all --no-new-privs \
  env HOME=/home/pwuser node /opt/runner/runner.ts
