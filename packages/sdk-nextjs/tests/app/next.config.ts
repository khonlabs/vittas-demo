import type { NextConfig } from 'next'

export default {
  // The packages of this repository are TypeScript, unlike the ones that people install
  transpilePackages: ['@vittas/nextjs', '@vittas/sdk', '@vittas/semantics', '@vittas/testing'],
  // `bun check` does that for the whole repository
  typescript: { ignoreBuildErrors: true },
  output: 'standalone',
  // `next dev` would write an AGENTS.md
  agentRules: false,
} satisfies NextConfig
