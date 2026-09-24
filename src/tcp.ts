import net from "node:net";
import type { TcpConfig } from "./types.js";

export interface LocalTcpProxy {
  listenHosts: string[];
  listenPort: number;
  upstreamHost: string;
  upstreamPort: number;
  targetHost: string;
  targetPort: number;
}

export interface ResolvedTcpForwarding {
  hosts: Record<string, string>;
  localProxies: LocalTcpProxy[];
}

const LOCALHOST_WITH_PORT = /^(localhost|127\.0\.0\.1|\[::1\]):([0-9]+)$/i;
const LOCALHOST_WITHOUT_PORT = /^(localhost|127\.0\.0\.1|\[::1\])$/i;

function parsePort(value: string, mapping: string): number {
  const port = Number.parseInt(value, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`tcp.hosts key port must be in range 1..65535: ${mapping}`);
  }
  return port;
}

function parseTarget(value: string): { host: string; port: number } {
  const input = value.trim();
  let host: string;
  let rawPort: string;
  if (input.startsWith("[")) {
    const match = input.match(/^\[([^\]]+)]:(\d+)$/);
    if (!match) throw new Error(`tcp.hosts target requires HOST:PORT: ${value}`);
    host = match[1] ?? "";
    rawPort = match[2] ?? "";
  } else {
    const separator = input.lastIndexOf(":");
    if (separator < 1) throw new Error(`tcp.hosts target requires HOST:PORT: ${value}`);
    host = input.slice(0, separator);
    rawPort = input.slice(separator + 1);
  }
  if (!/^\d+$/.test(rawPort)) throw new Error(`tcp.hosts target requires HOST:PORT: ${value}`);
  return { host, port: parsePort(rawPort, value) };
}

/**
 * Convert guest-loopback mappings into synthetic host mappings plus guest-local
 * proxies. Loopback traffic never reaches Gondolin's network backend directly,
 * so the proxy is what lets existing applications keep using localhost.
 */
export function resolveTcpForwarding(config: TcpConfig): ResolvedTcpForwarding {
  const hosts: Record<string, string> = {};
  const localProxies: LocalTcpProxy[] = [];
  const localPorts = new Set<number>();

  for (const [guest, target] of Object.entries(config.hosts)) {
    const normalizedGuest = guest.trim();
    const local = normalizedGuest.match(LOCALHOST_WITH_PORT);
    if (!local) {
      if (LOCALHOST_WITHOUT_PORT.test(normalizedGuest)) {
        throw new Error(`tcp.hosts loopback mapping requires an explicit port: ${guest}`);
      }
      hosts[guest] = target;
      continue;
    }

    const port = parsePort(local[2] ?? "", guest);
    if (localPorts.has(port)) {
      throw new Error(`tcp.hosts contains more than one loopback mapping for port ${port}`);
    }
    localPorts.add(port);

    const upstreamHost = `pig-localhost-${port}.internal`;
    const upstreamKey = `${upstreamHost}:${port}`;
    if (Object.keys(config.hosts).some((key) => key.trim().toLowerCase() === upstreamKey)) {
      throw new Error(`tcp.hosts mapping conflicts with Pig's reserved hostname: ${upstreamKey}`);
    }
    const parsedTarget = parseTarget(target);

    const requestedHost = (local[1] ?? "").toLowerCase();
    const listenHosts = requestedHost === "localhost"
      ? ["127.0.0.1", "::1"]
      : [requestedHost === "[::1]" ? "::1" : "127.0.0.1"];
    localProxies.push({
      listenHosts,
      listenPort: port,
      upstreamHost,
      upstreamPort: port,
      targetHost: parsedTarget.host,
      targetPort: parsedTarget.port,
    });
  }

  return { hosts, localProxies };
}

export function buildLocalTcpProxyScript(proxies: LocalTcpProxy[]): string {
  const serialized = JSON.stringify(proxies.map((proxy) => ({
    listenHosts: proxy.listenHosts,
    listenPort: proxy.listenPort,
    upstreamHost: proxy.upstreamHost,
    upstreamPort: proxy.upstreamPort,
  })));
  return `
const net = require("node:net");
const proxies = ${serialized};
const listeners = proxies.flatMap((proxy) => proxy.listenHosts.map((listenHost) => ({ ...proxy, listenHost })));
let ready = 0;
const servers = [];
function fail(error) {
  process.stderr.write(String(error && error.stack ? error.stack : error) + "\\n");
  for (const server of servers) server.close();
  process.exit(1);
}
for (const mapping of listeners) {
  const server = net.createServer((downstream) => {
    const upstream = net.createConnection({ host: mapping.upstreamHost, port: mapping.upstreamPort });
    upstream.write(Buffer.from([0]));
    const close = () => {
      downstream.destroy();
      upstream.destroy();
    };
    downstream.on("error", close);
    upstream.on("error", close);
    downstream.pipe(upstream);
    upstream.pipe(downstream);
  });
  servers.push(server);
  server.once("error", fail);
  server.listen({ host: mapping.listenHost, port: mapping.listenPort }, () => {
    ready += 1;
    if (ready === listeners.length) process.stdout.write("READY\\n");
  });
}
`;
}

export interface PreparedTcpForwarding {
  hosts: Record<string, string>;
  localProxies: LocalTcpProxy[];
  close(): Promise<void>;
}

async function listen(server: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Host TCP relay did not receive a TCP address"));
        return;
      }
      resolve(address.port);
    });
  });
}

async function closeServer(server: net.Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/**
 * Start host-side relays for loopback mappings. The guest proxy sends a one-byte
 * activation marker, which makes Gondolin establish its mapped TCP connection;
 * the relay consumes that marker before connecting to the real service. This is
 * required for server-first protocols such as MySQL.
 */
export async function prepareTcpForwarding(config: TcpConfig): Promise<PreparedTcpForwarding> {
  const forwarding = resolveTcpForwarding(config);
  const hosts = { ...forwarding.hosts };
  const servers: net.Server[] = [];
  const sockets = new Set<net.Socket>();

  try {
    for (const proxy of forwarding.localProxies) {
      const server = net.createServer((downstream) => {
        sockets.add(downstream);
        downstream.once("close", () => sockets.delete(downstream));
        downstream.on("error", () => downstream.destroy());
        downstream.once("data", (firstChunk) => {
          if (firstChunk.length === 0) return;
          downstream.pause();
          const upstream = net.createConnection({ host: proxy.targetHost, port: proxy.targetPort });
          sockets.add(upstream);
          upstream.once("close", () => sockets.delete(upstream));
          const close = () => {
            downstream.destroy();
            upstream.destroy();
          };
          downstream.on("error", close);
          upstream.on("error", close);
          upstream.once("connect", () => {
            const pending = firstChunk.subarray(1);
            if (pending.length > 0) upstream.write(pending);
            downstream.pipe(upstream);
            upstream.pipe(downstream);
            downstream.resume();
          });
        });
      });
      servers.push(server);
      const relayPort = await listen(server);
      hosts[`${proxy.upstreamHost}:${proxy.upstreamPort}`] = `127.0.0.1:${relayPort}`;
    }
  } catch (error) {
    for (const socket of sockets) socket.destroy();
    await Promise.all(servers.map(closeServer));
    throw error;
  }

  return {
    hosts,
    localProxies: forwarding.localProxies,
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.all(servers.map(closeServer));
    },
  };
}
