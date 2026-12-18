import { describe, expect, it } from "vitest";
import { checkNavigableUrl, inCidrs, isBlockedHost, isBlockedIp, parseWhatwgIpv4 } from "./net.ts";

describe("isBlockedIp", () => {
  it.each([
    "127.0.0.1", "127.1.2.3", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255",
    "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fc00::1", "fd00:ec2::254", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "[::1]",
  ])("blocks %s", (ip) => expect(isBlockedIp(ip)).toBe(true));

  it.each(["1.1.1.1", "8.8.8.8", "172.32.0.1", "172.15.255.255", "93.184.216.34", "2606:4700:4700::1111"])(
    "allows %s",
    (ip) => expect(isBlockedIp(ip)).toBe(false),
  );
});

describe("parseWhatwgIpv4", () => {
  it.each([
    ["2130706433", "127.0.0.1"],
    ["0x7f.1", "127.0.0.1"],
    ["017700000001", "127.0.0.1"],
    ["127.1", "127.0.0.1"],
    ["0x7f000001", "127.0.0.1"],
    ["10.0.1", "10.0.0.1"],
  ])("parses %s as %s", (input, out) => expect(parseWhatwgIpv4(input)).toBe(out));

  it("returns null for names", () => expect(parseWhatwgIpv4("example.com")).toBeNull());
});

describe("isBlockedHost", () => {
  it.each(["localhost", "LOCALHOST.", "foo.localhost", "metadata.google.internal", "printer.local", "2130706433", "0x7f.1", "[::1]", "169.254.169.254"])(
    "blocks %s",
    (h) => expect(isBlockedHost(h)).toBe(true),
  );
  it.each(["example.com", "github.com", "1.1.1.1"])("allows %s", (h) => expect(isBlockedHost(h)).toBe(false));
});

describe("checkNavigableUrl", () => {
  it("blocks http://localhost", () => expect(checkNavigableUrl("http://localhost:3000/").ok).toBe(false));
  it("blocks private IPs", () => expect(checkNavigableUrl("http://192.168.0.1/admin").ok).toBe(false));
  it("blocks decimal loopback", () => expect(checkNavigableUrl("http://2130706433/").ok).toBe(false));
  it("blocks IPv6 loopback", () => expect(checkNavigableUrl("http://[::1]:8080/").ok).toBe(false));
  it("blocks file:", () => expect(checkNavigableUrl("file:///etc/passwd").ok).toBe(false));
  it("blocks chrome:", () => expect(checkNavigableUrl("chrome://settings").ok).toBe(false));
  it("allows public https", () => expect(checkNavigableUrl("https://example.com/login").ok).toBe(true));
  it("rejects garbage", () => expect(checkNavigableUrl("not a url").ok).toBe(false));
});

describe("development allowlist", () => {
  it("allows only listed CIDRs", () => {
    expect(checkNavigableUrl("http://172.18.0.1:8080/", ["172.16.0.0/12"]).ok).toBe(true);
    expect(checkNavigableUrl("http://10.0.0.1/", ["172.16.0.0/12"]).ok).toBe(false);
    expect(checkNavigableUrl("http://localhost/", ["172.16.0.0/12"]).ok).toBe(false);
    expect(inCidrs("192.168.1.1", [])).toBe(false);
  });
});
