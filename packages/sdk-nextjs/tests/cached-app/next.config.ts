import type { NextConfig } from 'next'

export default {
  transpilePackages: ['@vittas/nextjs', '@vittas/sdk', '@vittas/semantics'],
  typescript: { ignoreBuildErrors: true },
  agentRules: false,
  cacheComponents: true,
} satisfies NextConfig
