import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { handleMcp } from '../mcp/handler';
import { issueToken, revokeToken } from '../services/users';

export type ToolData = Record<string, any>;
export interface Toolbox {
  definitions: { name: string; description?: string; inputSchema: Record<string, unknown> }[];
  /** Returns the tool's structured output, or { error } when the server refused. */
  call(name: string, args: Record<string, unknown>): Promise<ToolData>;
  callCount(): number;
  close(): Promise<void>;
}

export interface TurnGate {
  /** The preview the user just said a clean yes to, decided by code (see agent.ts). */
  confirmed: { id: string } | null;
  /** The user's message asks for a cancellation. */
  wantsCancel: boolean;
}

/**
 * Genie uses the same MCP server as any outside client: same protocol, same bearer token check,
 * same tools. Only the network hop is skipped, by passing the handler in as fetch.
 *
 * On top of that it adds one rule outside clients cannot be held to: a person must have said yes.
 */
export async function openToolbox(userId: string, gate: TurnGate): Promise<Toolbox> {
  const token = await issueToken(userId, 'agent');
  const client = new Client({ name: 'genie', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://genie.internal/mcp'), {
    fetch: (url, init) => handleMcp(new Request(url, init)),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  const { tools } = await client.listTools();
  let calls = 0;
  let placeAttempted = false;
  let placed: ToolData | null = null; // so a retry after a model failure reports the order instead of an error

  return {
    definitions: tools,
    callCount: () => calls,
    async call(name, args) {
      calls++;
      if (name === 'place_order') {
        if (placed) return placed;
        if (!gate.confirmed || placeAttempted) {
          return { error: { code: 'WAITING_FOR_USER', message: 'Locked: the user has not said yes to this exact preview yet. Show it and ask.' } };
        }
        placeAttempted = true; // a second confirmation needs a second yes, in a new message
        args = { confirmation_id: gate.confirmed.id };
      }
      if (name === 'cancel_order' && !gate.wantsCancel) {
        return { error: { code: 'WAITING_FOR_USER', message: 'Locked: the user did not ask to cancel. Ask them first.' } };
      }
      const r: any = await client.callTool({ name, arguments: args });
      if (!r.isError) {
        if (name === 'place_order') placed = r.structuredContent;
        return r.structuredContent;
      }
      const text = r.content?.[0]?.text ?? '';
      try { return JSON.parse(text); } catch { return { error: { code: 'BAD_REQUEST', message: text } }; }
    },
    async close() {
      await client.close();
      await revokeToken(token);
    },
  };
}
