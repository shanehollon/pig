import assert from "node:assert/strict";
import test from "node:test";
import net from "node:net";
import {
  buildLocalTcpProxyScript,
  prepareTcpForwarding,
  resolveTcpForwarding,
} from "../dist/tcp.js";

test("ordinary TCP host mappings pass through unchanged", () => {
  const config = { hosts: { "redis.pig.internal:6379": "127.0.0.1:6379" } };
  assert.deepEqual(resolveTcpForwarding(config), { hosts: config.hosts, localProxies: [] });
});

test("localhost TCP mappings use a synthetic upstream and local dual-stack proxy", () => {
  const forwarding = resolveTcpForwarding({
    hosts: { "localhost:6379": "127.0.0.1:6379" },
  });
  assert.deepEqual(forwarding.hosts, {});
  assert.deepEqual(forwarding.localProxies, [{
    listenHosts: ["127.0.0.1", "::1"],
    listenPort: 6379,
    upstreamHost: "pig-localhost-6379.internal",
    upstreamPort: 6379,
    targetHost: "127.0.0.1",
    targetPort: 6379,
  }]);
  assert.match(buildLocalTcpProxyScript(forwarding.localProxies), /pig-localhost-6379\.internal/);
});

test("host relay activates server-first protocols and consumes its marker", async (context) => {
  const target = net.createServer((socket) => socket.write("GREETING"));
  try {
    await new Promise((resolve, reject) => {
      target.once("error", reject);
      target.listen(0, "127.0.0.1", resolve);
    });
  } catch (error) {
    if (error && error.code === "EPERM") {
      context.skip("sandbox does not permit loopback listeners");
      return;
    }
    throw error;
  }
  const address = target.address();
  assert.equal(typeof address, "object");
  assert.ok(address);

  const forwarding = await prepareTcpForwarding({
    hosts: { "localhost:3306": `127.0.0.1:${address.port}` },
  });
  try {
    const relayTarget = forwarding.hosts["pig-localhost-3306.internal:3306"];
    assert.match(relayTarget, /^127\.0\.0\.1:\d+$/);
    const relayPort = Number(relayTarget.split(":")[1]);
    const greeting = await new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: "127.0.0.1", port: relayPort });
      socket.once("error", reject);
      socket.once("connect", () => socket.write(Buffer.from([0])));
      socket.once("data", (chunk) => {
        socket.destroy();
        resolve(chunk.toString());
      });
    });
    assert.equal(greeting, "GREETING");
  } finally {
    await forwarding.close();
    await new Promise((resolve) => target.close(resolve));
  }
});

test("loopback mappings require a port and cannot conflict", () => {
  assert.throws(
    () => resolveTcpForwarding({ hosts: { localhost: "127.0.0.1:6379" } }),
    /requires an explicit port/,
  );
  assert.throws(
    () => resolveTcpForwarding({
      hosts: {
        "localhost:6379": "127.0.0.1:6379",
        "127.0.0.1:6379": "127.0.0.1:6379",
      },
    }),
    /more than one loopback mapping/,
  );
});
