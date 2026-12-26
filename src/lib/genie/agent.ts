import { jsonSchema, isStepCount, streamText, toUIMessageStream, tool, type LanguageModel, type ModelMessage, type ToolSet, type UIMessage, type UIMessageStreamWriter } from 'ai';
import { db } from '../db';
import { activeRules, readCart, tightenRules } from '../services/cart';
import { pendingConfirmation, usualOrders } from '../services/orders';
import { basicReply } from './basic';
import { costUsd, modelChain } from './models';
import { stateBlock, SYSTEM_PROMPT, type TurnState } from './prompt';
import { openToolbox, type Toolbox } from './toolbox';
import { isHinglish, isYes, readLimits, readQuantity, readSwap } from './understand';

export interface TurnMetrics {
  mode: 'model' | 'basic';
  model: string | null;
  tool_calls: number;
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
}
export type GenieMessage = UIMessage<never, { metrics: TurnMetrics }>;
type Writer = UIMessageStreamWriter<GenieMessage>;
type StoredMessage = Pick<GenieMessage, 'id' | 'role' | 'parts'>;

const textOf = (m: StoredMessage) => m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('').trim();
/** Outputs of the tool calls in a stored message. */
const toolOutputs = (m?: StoredMessage) => (m?.parts ?? []).flatMap((p: any) => (p.output && typeof p.output === 'object' ? [p.output] : []));

// ---------- chat history ----------
export async function loadChat(userId: string, limit = 40): Promise<StoredMessage[]> {
  const rows = await (await db()).query(
    'SELECT id, role, parts FROM twiggy.chat_messages WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2', [userId, limit],
  );
  return rows.reverse() as StoredMessage[];
}
export async function saveMessage(userId: string, m: StoredMessage) {
  await (await db()).query(
    'INSERT INTO twiggy.chat_messages (id, user_id, role, parts) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
    [m.id, userId, m.role, JSON.stringify(m.parts)],
  );
}

/** Older turns go to the model as text only: STATE already has the cart, and old menus would only cost tokens. */
function modelHistory(history: StoredMessage[], message: string): ModelMessage[] {
  const past = history.slice(-12).map((m) => ({ role: m.role as 'user' | 'assistant', content: textOf(m) })).filter((m) => m.content);
  while (past[0]?.role === 'assistant') past.shift();
  return [...past, { role: 'user', content: message }];
}

/** Lets "the second one" work without resending whole search results. */
function dishesJustShown(last?: StoredMessage): string {
  const seen = toolOutputs(last).flatMap((o) =>
    (o.restaurants ?? []).flatMap((r: any) => r.dishes.map((d: any) => `${d.name} [${d.id}] ₹${d.price} spice ${d.spice_level} from ${r.name} [${r.id}]`)));
  return seen.length ? `\nFound in the last search: ${seen.slice(0, 10).join('; ')}` : '';
}

/** The last number of portions the user named since their last order. "You choose" does not reset it. */
function quantityWanted(history: StoredMessage[], message: string): number | null {
  const ordered = history.findLastIndex((m) => toolOutputs(m).some((o) => o.order_id && o.status === 'PLACED'));
  const said = [...history.slice(ordered + 1).filter((m) => m.role === 'user').map(textOf), message];
  return said.map(readQuantity).findLast((n) => n !== null) ?? null;
}

// ---------- models ----------
/** A model that says nothing for this long is treated as down. Overloaded free models can hang for minutes. */
const SILENCE_MS = () => Number(process.env.GENIE_MODEL_TIMEOUT_MS ?? 10_000);

async function within<T>(work: PromiseLike<T>, onTimeout: () => void): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { onTimeout(); reject(new Error(`no answer within ${SILENCE_MS()} ms`)); }, SILENCE_MS());
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Starts a streamed call. Resolves once real output arrives, so silence before that moves on to the next model. */
async function streamOrGiveUp(model: any, options: any) {
  const stop = new AbortController();
  const signal = options.abortSignal ? AbortSignal.any([options.abortSignal, stop.signal]) : stop.signal;
  const giveUp = () => stop.abort();
  const out = await within<any>(model.doStream({ ...options, abortSignal: signal }), giveUp);
  const reader = out.stream.getReader();
  const early: any[] = [];
  while (true) {
    const { done, value } = await within<any>(reader.read(), giveUp);
    if (done) break;
    if (value.type === 'error') { giveUp(); throw value.error; }
    early.push(value);
    if (!['stream-start', 'response-metadata', 'raw'].includes(value.type)) break;
  }
  const stream = new ReadableStream({
    async pull(controller) {
      if (early.length) return controller.enqueue(early.shift());
      try {
        const { done, value } = await within<any>(reader.read(), giveUp);
        if (done) controller.close(); else controller.enqueue(value);
      } catch (error) { controller.enqueue({ type: 'error', error }); controller.close(); } // basic mode finishes the turn
    },
    cancel: giveUp,
  });
  return { ...out, stream };
}

/** Tries each model in turn, so one that is rate limited or down does not end the chat. */
function withFallback(models: Exclude<LanguageModel, string>[], onUse: (id: string) => void): LanguageModel {
  const attempt = async (run: (m: any) => PromiseLike<any>) => {
    let failure: unknown;
    for (const m of models) {
      try {
        const out = await run(m);
        onUse(m.modelId);
        return out;
      } catch (e) {
        failure = e;
        console.warn(`Model ${m.modelId} failed:`, e instanceof Error ? e.message.slice(0, 200) : e);
      }
    }
    throw failure;
  };
  const first = models[0] as any;
  return {
    specificationVersion: first.specificationVersion,
    provider: 'genie-fallback',
    modelId: first.modelId,
    supportedUrls: first.supportedUrls,
    doGenerate: (o: any) => attempt((m) => m.doGenerate(o)),
    doStream: (o: any) => attempt((m) => streamOrGiveUp(m, o)),
  } as LanguageModel;
}

const asAiTools = (box: Toolbox): ToolSet =>
  Object.fromEntries(box.definitions.map((d) => [d.name, tool({
    description: d.description,
    inputSchema: jsonSchema<Record<string, unknown>>(d.inputSchema as any),
    execute: (args) => box.call(d.name, args),
  })]));

// ---------- one turn ----------
/**
 * Decides in code whether this message confirms an order. All three must hold:
 * it is a clean yes, a preview is still valid, and Genie's last message is the one that showed it.
 */
async function confirmationFor(userId: string, message: string, last?: StoredMessage) {
  const pending = await pendingConfirmation(userId);
  const shown = !!pending && toolOutputs(last).some((o) => (o.confirmation_id ?? o.error?.confirmation_id) === pending.id);
  return { hasPreview: !!pending, confirmed: shown && isYes(message) ? { id: pending!.id } : null };
}

export async function runTurn(userId: string, message: string, history: StoredMessage[], writer: Writer): Promise<void> {
  const started = Date.now();
  const last = history.findLast((m) => m.role === 'assistant');

  // Limits are recorded before the model sees anything, so the server enforces them even if the model misses them.
  const limits = readLimits(message);
  if (limits.allergens.length || limits.diet || limits.max_total) await tightenRules(userId, limits);

  const [{ profile, rules }, cart, usual, confirmation] = await Promise.all([
    activeRules(userId), readCart(userId), usualOrders(userId), confirmationFor(userId, message, last),
  ]);
  const state: TurnState = { profile, rules, cart: cart.view, usual, ...confirmation, now: new Date(), hinglish: isHinglish(message), quantity: quantityWanted(history, message), swapOut: readSwap(message) };
  const box = await openToolbox(userId, { confirmed: state.confirmed, wantsCancel: /\b(cancel|rad kar)/i.test(message) });
  const metrics: TurnMetrics = { mode: 'basic', model: null, tool_calls: 0, latency_ms: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0 };

  try {
    const models = modelChain();
    if (!models.length || !(await modelTurn())) await basicTurn();

    async function modelTurn(): Promise<boolean> {
      const result = streamText({
        model: withFallback(models, (id) => { metrics.model = id; }),
        instructions: `${SYSTEM_PROMPT}\n\n${stateBlock(state)}${dishesJustShown(last)}`,
        messages: modelHistory(history, message),
        tools: asAiTools(box),
        stopWhen: isStepCount(10),
        temperature: 0.2,
        maxRetries: 0, // the next model is the retry
        maxOutputTokens: 1500,
        onError: () => {}, // logged per model above
      });
      let failed = false;
      let wroteText = false;
      for await (const chunk of toUIMessageStream({ stream: result.stream, sendStart: false, sendFinish: false, sendReasoning: false }) as any) {
        if (chunk.type === 'error') { failed = true; continue; }
        if (chunk.type === 'text-delta' && chunk.delta.trim()) wroteText = true;
        writer.write(chunk);
      }
      if (failed || !wroteText) return false;
      const usage = await result.totalUsage;
      metrics.mode = 'model';
      metrics.input_tokens = usage.inputTokens ?? 0;
      metrics.output_tokens = usage.outputTokens ?? 0;
      metrics.cost_usd = costUsd(metrics.model ?? '', metrics.input_tokens, metrics.output_tokens);
      return true;
    }

    async function basicTurn() {
      metrics.model = null;
      const traced: Toolbox = {
        ...box,
        async call(name, args) {
          const toolCallId = crypto.randomUUID();
          writer.write({ type: 'tool-input-available', toolCallId, toolName: name, input: args });
          const output = await box.call(name, args);
          writer.write({ type: 'tool-output-available', toolCallId, output });
          return output;
        },
      };
      const reply = await basicReply(message, state, limits, traced);
      const id = crypto.randomUUID();
      writer.write({ type: 'text-start', id });
      writer.write({ type: 'text-delta', id, delta: reply });
      writer.write({ type: 'text-end', id });
    }
  } finally {
    await box.close();
  }
  metrics.tool_calls = box.callCount();
  metrics.latency_ms = Date.now() - started;
  writer.write({ type: 'data-metrics', data: metrics });
}
