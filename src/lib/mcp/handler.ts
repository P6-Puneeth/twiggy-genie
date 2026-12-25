import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { userIdForToken } from '../services/users';
import { buildMcpServer } from './server';

// Browser clients such as MCP Inspector need CORS. This is safe: the endpoint reads only the bearer token, never cookies.
export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
};

const rpcError = (status: number, message: string, headers = {}) =>
  Response.json({ jsonrpc: '2.0', error: { code: -32001, message }, id: null }, { status, headers: { ...CORS, ...headers } });

const ID_FIELD: Record<string, string> = {
  get_menu: 'restaurant_id', add_to_cart: 'dish_id', place_order: 'confirmation_id', track_order: 'order_id', cancel_order: 'order_id',
};
/** Clients sometimes send dishId, qty or a bare id. Renames those to the published names; never overwrites one. */
function normalizeArguments(message: any) {
  const args = message?.params?.arguments;
  if (message?.method !== 'tools/call' || !args || typeof args !== 'object') return;
  const rename = (from: string, to: string) => {
    if (from in args && !(to in args)) { args[to] = args[from]; delete args[from]; }
  };
  for (const key of Object.keys(args)) rename(key, key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
  rename('qty', 'quantity');
  rename('item_id', 'dish_id');
  if (ID_FIELD[message.params.name]) rename('id', ID_FIELD[message.params.name]);
}

/** Streamable HTTP, stateless: every request carries its token and gets its own server, so any instance can answer. */
export async function handleMcp(req: Request): Promise<Response> {
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  const userId = token ? await userIdForToken(token, ['mcp', 'agent']) : null;
  if (!userId) return rpcError(401, 'Missing, invalid or expired bearer token.', { 'WWW-Authenticate': 'Bearer realm="twiggy"' });
  if (req.method !== 'POST') return rpcError(405, 'This server is stateless. Use POST.', { Allow: 'POST' });

  const body = await req.clone().json().catch(() => undefined); // invalid JSON is left for the transport to report
  for (const message of Array.isArray(body) ? body : [body]) normalizeArguments(message);

  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  const server = buildMcpServer(userId);
  await server.connect(transport);
  try {
    const res = await transport.handleRequest(req, body === undefined ? undefined : { parsedBody: body });
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
    // JSON mode resolves once every reply is ready, so the body can be read before closing.
    return new Response(res.status === 202 ? null : await res.arrayBuffer(), { status: res.status, headers });
  } finally {
    await server.close();
  }
}
