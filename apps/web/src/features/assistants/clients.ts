type Client = {
  name: string
  /** Where to enter the address */
  steps: string
  /** Its own guide, because menus move */
  guide?: string
  command?: (address: string) => string
}

/** These connect from the servers of the company behind them. */
export const ONLINE_CLIENTS: Client[] = [
  {
    name: 'Claude',
    steps:
      'Open Customize, then Connectors, and choose Add custom connector. On a Team or Enterprise plan, an owner adds it once for everyone.',
    guide: 'https://claude.com/docs/connectors/custom/add-unlisted',
  },
  {
    name: 'ChatGPT',
    steps:
      'Open chatgpt.com/plugins, choose the plus button, then Add custom MCP server. Sign in with OAuth when it asks.',
    guide: 'https://developers.openai.com/api/docs/guides/developer-mode',
  },
  {
    name: 'Grok',
    steps: 'Open grok.com/connectors, choose New Connector, then Custom.',
    guide: 'https://docs.x.ai/grok/connectors',
  },
  {
    name: 'Gemini',
    steps:
      'Open Settings on gemini.google.com, then Connected Apps, and add a custom app. Google only offers this in the US, in English and for personal accounts.',
    guide: 'https://support.google.com/gemini/answer/17209137',
  },
]

/** These connect from the user's own machine, so they can also reach an address that is not on the internet. */
export const DEVICE_CLIENTS: Client[] = [
  {
    name: 'Claude Code',
    steps: 'Run this command, then start Claude Code and type /mcp to sign in.',
    guide: 'https://code.claude.com/docs/en/mcp',
    command: (address) => `claude mcp add --transport http vitthas ${address}`,
  },
  {
    name: 'Codex',
    steps: 'Run these commands. The second one opens your browser to sign in.',
    guide: 'https://developers.openai.com/codex/mcp',
    command: (address) => `codex mcp add vitthas --url ${address}\ncodex mcp login vitthas`,
  },
  {
    name: 'Cursor, VS Code and others',
    steps: 'Add a remote MCP server with this address. Any app that can sign in with OAuth works.',
  },
]
