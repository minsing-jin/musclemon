/** @type {import('next').NextConfig} */
const nextConfig = {
  // Static export — ideal for a PWA served from CDN/static host.
  // All auth and data fetching is client-side via API URL below.
  output: 'export',

  // Only treat .tsx/.jsx as Next.js pages to prevent legacy .ts files
  // in src/ from being picked up as Pages Router routes.
  pageExtensions: ['tsx', 'jsx'],

  images: {
    // next/image optimisation requires a Node server; with static export
    // we serve images unoptimised from the client's own cache.
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: process.env.NEXT_PUBLIC_API_HOST ?? 'api.musclemon.local',
      },
      {
        protocol: 'https',
        hostname: '**.githubusercontent.com',
      },
    ],
  },

  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000',
  },
};

module.exports = nextConfig;
