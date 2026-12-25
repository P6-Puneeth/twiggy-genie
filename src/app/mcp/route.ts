import { CORS, handleMcp } from '@/lib/mcp/handler';

export const maxDuration = 60;
export { handleMcp as GET, handleMcp as POST, handleMcp as DELETE };
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
