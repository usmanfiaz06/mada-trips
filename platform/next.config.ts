import type { NextConfig } from "next";

// One Vercel project serves both the public website and Mada Ops:
//   /            the website: its files are copied into public/ at build time by scripts/copy-site.mjs
//   /adminwork   Mada Ops (routes in src/app/adminwork)

// Server actions only accept requests from these hosts (the deployment's own host is always allowed).
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "madatrips.sa,www.madatrips.sa,mada-trips.vercel.app")
  .split(",").map((s) => s.trim()).filter(Boolean);

const config: NextConfig = {
  experimental: { serverActions: { bodySizeLimit: "8mb", allowedOrigins } },
  // Native / large packages used only on the server (reading a ticket PDF and its QR). Keep them out of the
  // bundle so their binaries and worker files load at runtime instead.
  serverExternalPackages: ["@napi-rs/canvas", "pdfjs-dist", "jsqr", "qrcode", "tesseract.js"],
  // pdfjs loads its worker via a path it computes at runtime, which Vercel's file tracer can't follow, so the
  // worker file gets pruned from the serverless bundle and reading a ticket PDF fails ("Cannot find module
  // pdf.worker.mjs"). Force it (and the canvas font data) into the bundle for the route that reads PDFs.
  outputFileTracingIncludes: {
    "/adminwork/**": [
      "./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
      "./node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs",
    ],
  },
  poweredByHeader: false,
  devIndicators: false,
  async redirects() {
    // The website's clean URLs (/about, not /about.html), as Vercel's cleanUrls did before.
    return [
      { source: "/index.html", destination: "/", permanent: true },
      { source: "/site-home", destination: "/", permanent: true },
      { source: "/:page((?!adminwork|index|site-home)[^/.]+)\\.html", destination: "/:page", permanent: true },
      // Arabic site under /ar
      { source: "/ar/index.html", destination: "/ar", permanent: true },
      { source: "/ar/site-home", destination: "/ar", permanent: true },
      { source: "/ar/:page((?!index|site-home)[^/.]+)\\.html", destination: "/ar/:page", permanent: true },
    ];
  },
  async rewrites() {
    return {
      // After real files and app routes. "/" is served from site-home.html, a copy of index.html:
      // Vercel won't rewrite to a file named index.html. /about → about.html, and so on.
      fallback: [
        { source: "/", destination: "/site-home.html" },
        { source: "/ar", destination: "/ar/site-home.html" },
        { source: "/ar/:page((?!site-home)[^/.]+)", destination: "/ar/:page.html" },
        { source: "/:page((?!adminwork|site-home)[^/.]+)", destination: "/:page.html" },
      ],
    };
  },
  async headers() {
    return [
      { source: "/assets/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }] },
      {
        source: "/:path((?!adminwork(?:/|$)).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        // Client sign-in pages (src/app/corporate): never indexed, never framed.
        source: "/corporate/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
      {
        source: "/adminwork/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
      { source: "/adminwork", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "X-Frame-Options", value: "DENY" }] },
    ];
  },
};
export default config;
