import { createUIMessageStream, createUIMessageStreamResponse } from 'ai';
import { z } from 'zod';
import { db } from '@/lib/db';
import { AppError } from '@/lib/errors';
import { loadChat, runTurn, saveMessage, type GenieMessage } from '@/lib/genie/agent';
import { body, requireUser, route } from '@/lib/http';
import { resetCart } from '@/lib/services/cart';

export const maxDuration = 120;

export const GET = route(async (req) => ({ messages: await loadChat(await requireUser(req)) }));

/** New chat: clears the conversation, the cart and limits said in chat. Orders and profile stay. */
export const DELETE = route(async (req) => {
  const userId = await requireUser(req);
  await (await db()).query('DELETE FROM twiggy.chat_messages WHERE user_id = $1', [userId]);
  await resetCart(userId);
});

// Only the new text comes from the browser. History is read from the database, so a client cannot
// forge an earlier preview or tool result.
const input = z.object({ id: z.string().min(1).max(64), text: z.string().trim().min(1).max(1000) });

export const POST = route(async (req) => {
  const userId = await requireUser(req);
  const { id, text } = await body(req, input);
  const [{ n }] = await (await db()).query(
    `SELECT count(*)::int AS n FROM twiggy.chat_messages WHERE user_id = $1 AND role = 'user' AND created_at > now() - interval '10 minutes'`, [userId],
  );
  if (n >= 40) throw new AppError('SLOW_DOWN', 'That is a lot of messages. Please wait a few minutes.', {}, 429);

  const history = await loadChat(userId);
  await saveMessage(userId, { id, role: 'user', parts: [{ type: 'text', text }] });
  const stream = createUIMessageStream<GenieMessage>({
    originalMessages: [],
    generateId: () => crypto.randomUUID(),
    execute: async ({ writer }) => {
      writer.write({ type: 'start' });
      await runTurn(userId, text, history, writer);
    },
    onEnd: ({ responseMessage }) => saveMessage(userId, responseMessage),
    onError: (e) => { console.error('chat turn failed', e); return 'Genie hit a problem. Please try again.'; },
  });
  return createUIMessageStreamResponse({ stream });
});
