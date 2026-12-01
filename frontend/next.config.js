const isDev = process.env.NODE_ENV !== "production";

/** Origins of the configured Horizon and RPC endpoints, skipping any value that isn't a URL. */
function endpointOrigins() {
  return [process.env.NEXT_PUBLIC_HORIZON_URL, process.env.NEXT_PUBLIC_SOROBAN_RPC_URL]
    .filter(Boolean)
    .flatMap((url) => {
      try {
        return [new URL(url).origin];
      } catch {
        return [];
      }
    });
}

// Next.js injects inline scripts and styles, so 'unsafe-inline' stays until the
// app moves to nonces. 'unsafe-eval' is only needed by the dev server.
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' ${endpointOrigins().join(" ")}`.trimEnd(),
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

// API responses are data: if a browser renders one, it may load and run nothing.
const apiContentSecurityPolicy =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Enforce HTTPS for returning visitors, but only for production HTTPS deployments.
const isHttpsDeployment =
  !isDev && (process.env.NEXT_PUBLIC_SITE_URL || "").startsWith("https://");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: "standalone",
  // Gzips pages and assets. API routes also negotiate Brotli (src/lib/compression.ts).
  compress: true,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          ...(isHttpsDeployment
            ? [
                {
                  key: "Strict-Transport-Security",
                  value: "max-age=31536000; includeSubDomains",
                },
              ]
            : []),
        ],
      },
      // Must follow the catch-all: the last match for a header key wins.
      {
        source: "/api/:path*",
        headers: [{ key: "Content-Security-Policy", value: apiContentSecurityPolicy }],
      },
    ];
  },
};

module.exports = nextConfig;
