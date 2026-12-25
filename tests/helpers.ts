import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openPglite, useDatabase, type Database } from '@/lib/db';
import { handleMcp } from '@/lib/mcp/handler';
import { migrateAndSeed } from '@/lib/migrate';
import { createEvalUser, evalProfileInput, userIdForToken } from '@/lib/services/users';

/** A fresh in-memory Postgres with the full dataset. */
export async function freshDatabase(): Promise<Database> {
  const d = await openPglite();
  await migrateAndSeed(d);
  useDatabase(d);
  return d;
}

/** Talks to the real /mcp handler with the official MCP client, the way the hidden tests do. */
export async function mcpUser(profile: Record<string, unknown>) {
  const token = await createEvalUser(evalProfileInput.parse(profile));
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://twiggy.test/mcp'), {
    fetch: (url, init) => handleMcp(new Request(url, init)),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args });
    return r.isError ? { error: JSON.parse(r.content[0].text).error } : r.structuredContent;
  };
  return { token, client, call, userId: (await userIdForToken(token, ['mcp']))! };
}
