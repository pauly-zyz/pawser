import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import type { Readable } from "node:stream";
import Docker from "dockerode";
import { BLOCKED_IPV4_CIDRS } from "@pawser/shared";
import { RuntimeError, type Runtime, type RuntimeInstance, type StartOptions, type StopOptions } from "./types.ts";

const LABEL = "dev.pawser";
const RUNNER_PORT = 8080;

export interface DockerRuntimeOptions {
  /** Defaults to the local socket / DOCKER_HOST. */
  docker?: Docker;
  image: string;
  /**
   * How the control plane reaches the runner:
   *  - "direct": container IP on the per-user network. Works when the API runs
   *    on a Linux host or inside Docker (set `attachContainer`).
   *  - "published": runner port published on 127.0.0.1 with a random host port
   *    (Docker Desktop on macOS/Windows, where bridge IPs are not routable).
   */
  access: "direct" | "published";
  /**
   * Name or id of the container the control plane runs in. It is connected to
   * every per-user network so it can reach the runners ("direct" mode inside Docker).
   */
  attachContainer?: string;
  /** Development/test only: CIDRs the browser may reach despite the blocklist. */
  allowCidrs?: string[];
  /** Disable IPv6 inside browser containers via sysctl (needs kernel IPv6 support). */
  disableIpv6?: boolean;
  /** Prefix for container, network and volume names. */
  namePrefix?: string;
  screen?: string;
}

interface Labels {
  profileId: string;
  userId: string;
  token: string;
}

function sanitize(id: string): string {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new RuntimeError("invalid_id", `invalid id: ${id}`);
  return id.toLowerCase();
}

async function readyWithin<T>(fn: () => Promise<T | null>, ms: number, what: string): Promise<T> {
  const until = Date.now() + ms;
  let lastErr: unknown;
  while (Date.now() < until) {
    try {
      const v = await fn();
      if (v !== null) return v;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new RuntimeError("start_timeout", `${what} not ready: ${String(lastErr ?? "timeout")}`);
}

export class DockerRuntime implements Runtime {
  readonly docker: Docker;
  private readonly opts: DockerRuntimeOptions;
  private readonly prefix: string;
  /** Flipped to false the first time the IPv6 sysctl turns out to be unsupported. */
  // Same kernel as the browser containers: if it has no IPv6 there is no sysctl to set.
  private ipv6SysctlWorks = existsSync("/proc/sys/net/ipv6/conf/all/disable_ipv6");

  constructor(opts: DockerRuntimeOptions) {
    this.opts = opts;
    this.docker = opts.docker ?? new Docker();
    this.prefix = opts.namePrefix ?? "pawser";
  }

  containerName(profileId: string) {
    return `${this.prefix}-browser-${sanitize(profileId)}`;
  }
  volumeName(profileId: string) {
    return `${this.prefix}-profile-${sanitize(profileId)}`;
  }
  networkName(userId: string) {
    return `${this.prefix}-user-${sanitize(userId)}`;
  }

  /**
   * One bridge network per user: containers of different users never share an
   * L2 segment. Inside a network, the container firewall still rejects any new
   * connection to private ranges, so a browser cannot reach its neighbours either.
   */
  private async ensureUserNetwork(userId: string): Promise<string> {
    const name = this.networkName(userId);
    const existing = await this.docker.listNetworks({ filters: { name: [name] } });
    if (!existing.some((n) => n.Name === name)) {
      try {
        await this.docker.createNetwork({
          Name: name,
          Driver: "bridge",
          Labels: { [`${LABEL}.managed`]: "true", [`${LABEL}.user`]: userId },
        });
      } catch (e) {
        // Another request may have created it concurrently.
        if (!String(e).includes("already exists")) throw e;
      }
    }
    if (this.opts.attachContainer) {
      const net = this.docker.getNetwork(name);
      const info = await net.inspect();
      const attached = Object.values<{ Name: string }>(info.Containers ?? {}).some(
        (c) => c.Name === this.opts.attachContainer,
      );
      if (!attached) {
        try {
          await net.connect({ Container: this.opts.attachContainer });
        } catch (e) {
          if (!String(e).includes("already exists")) throw e;
        }
      }
    }
    return name;
  }

  async start(opts: StartOptions): Promise<RuntimeInstance> {
    const existing = await this.get(opts.profileId);
    if (existing) return existing;

    const network = await this.ensureUserNetwork(opts.userId);
    const name = this.containerName(opts.profileId);
    const volume = this.volumeName(opts.profileId);
    const token = randomBytes(32).toString("hex");

    // Leftovers from a crashed control plane: a stopped container or stale volume.
    await this.removeContainer(name);
    await this.removeVolume(volume);
    await this.docker.createVolume({
      Name: volume,
      Labels: { [`${LABEL}.managed`]: "true", [`${LABEL}.profile`]: opts.profileId },
    });

    const env = [
      `PAWSER_TOKEN=${token}`,
      `PAWSER_PORT=${RUNNER_PORT}`,
      `PAWSER_BLOCKED_CIDRS=${BLOCKED_IPV4_CIDRS.join(",")}`,
      `PAWSER_SCREEN=${this.opts.screen ?? "1280x800"}`,
    ];
    if (this.opts.allowCidrs?.length) env.push(`PAWSER_ALLOW_CIDRS=${this.opts.allowCidrs.join(",")}`);

    const create = (withSysctl: boolean) => this.docker.createContainer({
      name,
      Image: this.opts.image,
      Env: env,
      Labels: {
        [`${LABEL}.managed`]: "true",
        [`${LABEL}.profile`]: opts.profileId,
        [`${LABEL}.user`]: opts.userId,
        [`${LABEL}.token`]: token,
      },
      ExposedPorts: { [`${RUNNER_PORT}/tcp`]: {} },
      HostConfig: {
        NetworkMode: network,
        Binds: [`${volume}:/profile`],
        // The entrypoint needs NET_ADMIN for the firewall and SETUID/SETGID/SETPCAP
        // to drop to pwuser with an empty bounding set; the runner keeps none.
        CapDrop: ["ALL"],
        CapAdd: ["NET_ADMIN", "SETUID", "SETGID", "SETPCAP"],
        SecurityOpt: ["no-new-privileges"],
        ReadonlyRootfs: true,
        Tmpfs: {
          "/tmp": "rw,nosuid,nodev,size=512m",
          "/run": "rw,nosuid,nodev,size=8m",
          "/home/pwuser": "rw,nosuid,nodev,size=256m,uid=1001,gid=1001",
        },
        ShmSize: 256 * 1024 * 1024,
        NanoCpus: Math.round(opts.limits.cpus * 1e9),
        Memory: opts.limits.memoryMb * 1024 * 1024,
        MemorySwap: opts.limits.memoryMb * 1024 * 1024,
        PidsLimit: opts.limits.pids,
        RestartPolicy: { Name: "no" },
        PortBindings:
          this.opts.access === "published" ? { [`${RUNNER_PORT}/tcp`]: [{ HostIp: "127.0.0.1", HostPort: "" }] } : undefined,
        Sysctls: withSysctl ? { "net.ipv6.conf.all.disable_ipv6": "1" } : undefined,
        LogConfig: { Type: "json-file", Config: { "max-size": "5m", "max-file": "2" } },
      },
    });
    let container = await create(!!this.opts.disableIpv6 && this.ipv6SysctlWorks);

    try {
      if (opts.restore) {
        // Works on a created (not yet started) container; the volume is mounted for the copy.
        await container.putArchive(opts.restore, { path: "/profile" });
      }
      try {
        await container.start();
      } catch (e) {
        // Kernels without IPv6 have no disable_ipv6 sysctl. IPv6 egress is still
        // dropped by ip6tables in the entrypoint, so retry without the sysctl.
        if (!String(e).includes("disable_ipv6")) throw e;
        this.ipv6SysctlWorks = false;
        await container.remove({ force: true });
        container = await create(false);
        if (opts.restore) throw new RuntimeError("retry_restore", "restore stream already consumed; retry start");
        await container.start();
      }
      const instance = await this.instanceFromContainer(container.id);
      if (!instance) throw new RuntimeError("start_failed", "container vanished after start");
      await readyWithin(
        async () => {
          const res = await fetch(`${instance.endpoints.httpUrl}/healthz`, { signal: AbortSignal.timeout(1000) });
          return res.ok ? true : null;
        },
        30_000,
        "browser runner",
      );
      return instance;
    } catch (e) {
      const logs = await container.logs({ stdout: true, stderr: true, tail: 30 }).catch(() => "");
      await this.removeContainer(name);
      await this.removeVolume(volume);
      throw new RuntimeError("start_failed", `${(e as Error).message}\n${logs.toString()}`);
    }
  }

  async stop(profileId: string, opts: StopOptions = {}): Promise<void> {
    const name = this.containerName(profileId);
    const container = this.docker.getContainer(name);
    const instance = await this.get(profileId);
    if (instance) {
      // Graceful close flushes cookies/storage/session to disk.
      try {
        await fetch(`${instance.endpoints.httpUrl}/shutdown`, {
          method: "POST",
          headers: { "x-pawser-token": instance.endpoints.token },
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        // Runner unreachable: fall through to SIGTERM, which also closes Chromium gracefully.
      }
      await container.stop({ t: 20 }).catch(() => undefined);
    }
    if (opts.save && (await this.exists(name))) {
      const archive = (await container.getArchive({ path: "/profile/data" })) as unknown as Readable;
      await opts.save(archive);
    }
    await this.removeContainer(name);
    await this.removeVolume(this.volumeName(profileId));
  }

  async get(profileId: string): Promise<RuntimeInstance | null> {
    const list = await this.docker.listContainers({
      filters: { label: [`${LABEL}.managed=true`, `${LABEL}.profile=${profileId}`], status: ["running"] },
    });
    const c = list[0];
    return c ? this.instanceFromContainer(c.Id) : null;
  }

  async list(filter: { userId?: string } = {}): Promise<RuntimeInstance[]> {
    const labels = [`${LABEL}.managed=true`];
    if (filter.userId) labels.push(`${LABEL}.user=${filter.userId}`);
    const list = await this.docker.listContainers({ filters: { label: labels, status: ["running"] } });
    const out = await Promise.all(list.map((c) => this.instanceFromContainer(c.Id)));
    return out.filter((x): x is RuntimeInstance => x !== null);
  }

  private async instanceFromContainer(id: string): Promise<RuntimeInstance | null> {
    let info: Docker.ContainerInspectInfo;
    try {
      info = await this.docker.getContainer(id).inspect();
    } catch {
      return null;
    }
    if (!info.State.Running) return null;
    const l = info.Config.Labels ?? {};
    const labels: Labels = {
      profileId: l[`${LABEL}.profile`] ?? "",
      userId: l[`${LABEL}.user`] ?? "",
      token: l[`${LABEL}.token`] ?? "",
    };
    let hostPort: string;
    if (this.opts.access === "published") {
      const binding = info.NetworkSettings.Ports?.[`${RUNNER_PORT}/tcp`]?.[0];
      if (!binding) return null;
      hostPort = `127.0.0.1:${binding.HostPort}`;
    } else {
      const net = info.NetworkSettings.Networks?.[this.networkName(labels.userId)];
      if (!net?.IPAddress) return null;
      hostPort = `${net.IPAddress}:${RUNNER_PORT}`;
    }
    return {
      profileId: labels.profileId,
      userId: labels.userId,
      instanceId: info.Id,
      startedAt: new Date(info.State.StartedAt),
      endpoints: {
        httpUrl: `http://${hostPort}`,
        cdpWsUrl: `ws://${hostPort}/cdp`,
        vncWsUrl: `ws://${hostPort}/vnc`,
        token: labels.token,
      },
    };
  }

  private async exists(name: string): Promise<boolean> {
    try {
      await this.docker.getContainer(name).inspect();
      return true;
    } catch {
      return false;
    }
  }

  private async removeContainer(name: string): Promise<void> {
    await this.docker
      .getContainer(name)
      .remove({ force: true })
      .catch((e: { statusCode?: number }) => {
        if (e.statusCode !== 404) throw e;
      });
  }

  private async removeVolume(name: string): Promise<void> {
    await this.docker
      .getVolume(name)
      .remove({ force: true })
      .catch((e: { statusCode?: number }) => {
        if (e.statusCode !== 404) throw e;
      });
  }
}
