import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/** Genie talks to the same /mcp endpoint as any other assistant, with the user's own token. */
export async function connectMcp(url: string, token: string) {
  const client = new Client({ name: 'genie', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  const { tools } = await client.listTools();
  const call = async (name: string, args: object = {}) => {
    const res: any = await client.callTool({ name, arguments: args as Record<string, unknown> });
    const data = res.structuredContent ?? safeJson(res.content?.[0]?.text);
    return { ok: !res.isError, data };
  };
  return { tools, call, close: () => client.close() };
}

function safeJson(text = '') {
  try { return JSON.parse(text); } catch { return { error: { code: 'TOOL_ERROR', message: text } }; }
}
