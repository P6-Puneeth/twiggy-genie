import { simulateReadableStream, type LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@/lib/db';
import { runTurn } from '@/lib/genie/agent';
import { useModels } from '@/lib/genie/models';
import { freshDatabase, mcpUser } from './helpers';

let db: Database;
beforeAll(async () => { db = await freshDatabase(); });
afterEach(() => useModels(null));

/** A conversation driven through the real turn code, keeping history the way the chat route does. */
async function conversation(profile: Record<string, unknown>) {
  const { userId } = await mcpUser(profile);
  const history: any[] = [];
  return {
    userId,
    async say(text: string) {
      const parts: any[] = [];
      let reply = '';
      await runTurn(userId, text, history, {
        write(c: any) {
          if (c.type === 'tool-input-available') parts.push({ type: `tool-${c.toolName}`, toolCallId: c.toolCallId, input: c.input });
          if (c.type === 'tool-output-available') parts.find((p) => p.toolCallId === c.toolCallId).output = c.output;
          if (c.type === 'text-delta') reply += c.delta;
          if (c.type === 'data-metrics') parts.push(c);
        },
      } as any);
      history.push({ id: 'u', role: 'user', parts: [{ type: 'text', text }] }, { id: 'a', role: 'assistant', parts: [...parts, { type: 'text', text: reply }] });
      return { reply, tools: parts.filter((p) => p.type.startsWith('tool-')).map((p) => p.type.slice(5)), parts };
    },
    orders: () => db.query('SELECT * FROM twiggy.orders WHERE user_id = $1', [userId]),
  };
}

/** A model that plays back fixed steps, to test what the code allows when the model misbehaves. */
function scripted(...steps: ({ tool: string; args?: object } | { text: string })[]) {
  let i = 0;
  const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
  return new MockLanguageModelV4({
    modelId: 'scripted',
    doStream: async () => {
      const step = steps[Math.min(i++, steps.length - 1)];
      const chunks: any[] = 'text' in step
        ? [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: step.text }, { type: 'text-end', id: 't' }]
        : [{ type: 'tool-call', toolCallId: `c${i}`, toolName: step.tool, input: JSON.stringify(step.args ?? {}) }];
      return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, ...chunks, { type: 'finish', usage, finishReason: { unified: 'text' in step ? 'stop' : 'tool-calls', raw: undefined } }] }) };
    },
  }) as Exclude<LanguageModel, string>;
}

describe('a model that hangs', () => {
  const hanging = (id: string, first: any[] = []) => new MockLanguageModelV4({
    modelId: id,
    doStream: async () => ({ stream: new ReadableStream({ start(c) { first.forEach((x) => c.enqueue(x)); } }) }),
  }) as Exclude<LanguageModel, string>;
  beforeAll(() => { process.env.GENIE_MODEL_TIMEOUT_MS = '100'; });
  afterAll(() => { delete process.env.GENIE_MODEL_TIMEOUT_MS; });

  it('moves on to the next model', async () => {
    const c = await conversation({ diet: 'veg', city: 'Bengaluru' });
    useModels([hanging('slow'), scripted({ text: 'Hello from the second model' })]);
    expect((await c.say('hello')).reply).toBe('Hello from the second model');
  });

  it('still answers when every model hangs, before or in the middle of a reply', async () => {
    const c = await conversation({ diet: 'veg', city: 'Bengaluru' });
    useModels([hanging('slow')]);
    expect((await c.say('masala dosa')).reply).toContain('Shall I place it?');
    useModels([hanging('half', [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'I ' }])]);
    expect((await c.say('make it two')).reply).toContain('Shall I place it?');
  });
});

describe('confirmation gate around the model', () => {
  it('blocks a model that previews and places in the same turn, then allows it after a yes', async () => {
    const c = await conversation({ diet: 'veg', city: 'Bengaluru' });
    useModels([scripted({ tool: 'add_to_cart', args: { dish_id: 'D0001' } }, { tool: 'preview_order' }, { tool: 'place_order', args: { confirmation_id: 'guess' } }, { text: 'Shall I place it?' })]);
    const t = await c.say('masala dosa');
    expect(t.parts.find((p) => p.type === 'tool-place_order').output.error.code).toBe('WAITING_FOR_USER');
    expect(await c.orders()).toHaveLength(0);
    useModels([scripted({ tool: 'place_order', args: { confirmation_id: 'wrong id' } }, { text: 'Placed.' })]);
    await c.say('yes');
    expect(await c.orders()).toHaveLength(1);
  });

  it('does not treat a yes to some other question as a yes to the order', async () => {
    const c = await conversation({ diet: 'veg', city: 'Bengaluru' });
    useModels([scripted({ tool: 'add_to_cart', args: { dish_id: 'D0001' } }, { tool: 'preview_order' }, { text: 'Shall I place it?' })]);
    await c.say('masala dosa');
    useModels([scripted({ text: 'Would you like to hear about desserts?' })]);
    await c.say('what else is there?');
    useModels([scripted({ tool: 'place_order', args: { confirmation_id: 'x' } }, { text: 'ok' })]);
    await c.say('yes');
    expect(await c.orders()).toHaveLength(0);
  });

  it('records an allergy said in chat even when the model ignores it', async () => {
    const c = await conversation({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    useModels([scripted({ tool: 'add_to_cart', args: { dish_id: 'D0003' } }, { text: 'Added.' })]); // Rava Upma has tree nuts
    const t = await c.say('upma please, I am allergic to nuts');
    expect(t.parts[0].output.error.code).toBe('ALLERGEN_CONFLICT');
  });

  it('falls back to the next model, then to basic mode', async () => {
    const broken = new MockLanguageModelV4({ modelId: 'broken', doStream: async () => { throw new Error('429'); } }) as any;
    const c = await conversation({ diet: 'veg', city: 'Pune' });
    useModels([broken, scripted({ text: 'Hello from the second model' })]);
    expect((await c.say('hi')).reply).toBe('Hello from the second model');
    useModels([broken]);
    const t = await c.say('paneer biryani');
    expect(t.reply).toMatch(/Shall I place it/);
    expect(t.parts.at(-1).data.mode).toBe('basic');
  });
});

describe('basic mode', () => {
  it('orders, edits, asks twice for a big order, tracks and cancels', async () => {
    const c = await conversation({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    expect((await c.say('something nice')).tools).toEqual([]);
    expect((await c.say('make it two')).tools).toEqual([]);
    const first = await c.say('order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
    expect(first.tools).toEqual(['search_restaurants', 'add_to_cart', 'preview_order']);
    expect(first.parts[2].output.total).toBeLessThanOrEqual(300);
    const swapped = await c.say('swap it for something less spicy');
    expect(swapped.reply).toMatch(/^Swapped/);
    const yes = await c.say('yes');
    expect(yes.reply).toMatch(/Done/);
    expect(await c.orders()).toHaveLength(1);

    const big = await c.say('10 paneer biryanis for the office');
    expect(big.parts[1].output.items[0].quantity).toBe(10);
    expect((await c.say('yes')).reply).toMatch(/above ₹2000/);
    expect(await c.orders()).toHaveLength(1);
    expect((await c.say('yes')).reply).toMatch(/Done/);
    expect((await c.say('where is my order')).reply).toMatch(/placed/);
    expect((await c.say('cancel it')).reply).toMatch(/cancelled/);
  });

  it('refuses an allergen dish and offers a safe one', async () => {
    const c = await conversation({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' });
    const t = await c.say('I want prawn curry');
    expect(t.reply).toMatch(/shellfish.*safe alternative/s);
    expect(t.parts.at(-2).output.items[0].allergens).not.toContain('shellfish');
  });
});
