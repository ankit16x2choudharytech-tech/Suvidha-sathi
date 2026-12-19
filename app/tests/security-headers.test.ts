import { expect, test } from "bun:test";
import { applySecurityHeaders } from "../src/lib/security-headers.server";

test("allows the host approval iframe and preserves the response", async () => {
  const response = applySecurityHeaders(new Response("ok", { status: 201 }));
  expect(response.status).toBe(201);
  expect(await response.text()).toBe("ok");
  expect(response.headers.get("content-security-policy")).toContain(
    "frame-src 'self' https://auth.higgsfield.app https://auth.higgsfield-dev.app https://api.razorpay.com https://checkout.razorpay.com;",
  );
  expect(response.headers.get("content-security-policy")).toContain("script-src 'self' 'unsafe-inline' https://checkout.razorpay.com;");
  expect(response.headers.get("content-security-policy")).toContain("https://api.razorpay.com https://checkout.razorpay.com;");
  const csp = response.headers.get("content-security-policy") ?? "";
  expect(csp).not.toContain("frame-ancestors");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("manifest-src 'self'");
  expect(csp).toContain("worker-src 'self' blob:");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("x-permitted-cross-domain-policies")).toBe("none");
  expect(response.headers.get("x-download-options")).toBe("noopen");
  expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
  expect(response.headers.get("origin-agent-cluster")).toBe("?1");
});
