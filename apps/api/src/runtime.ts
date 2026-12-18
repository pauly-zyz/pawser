import { DockerRuntime, type Runtime } from "@pawser/runtime";
import type { ResourceLimits } from "@pawser/shared";
import type { Config } from "./config.ts";

export function createRuntime(cfg: Config): Runtime {
  return new DockerRuntime({
    image: cfg.BROWSER_IMAGE,
    access: cfg.RUNTIME_ACCESS,
    attachContainer: cfg.RUNTIME_ATTACH_CONTAINER,
    allowCidrs: cfg.RUNTIME_ALLOW_CIDRS,
    disableIpv6: cfg.RUNTIME_DISABLE_IPV6,
  });
}

export function resourceLimits(cfg: Config): ResourceLimits {
  return { cpus: cfg.BROWSER_CPUS, memoryMb: cfg.BROWSER_MEMORY_MB, pids: cfg.BROWSER_PIDS };
}
