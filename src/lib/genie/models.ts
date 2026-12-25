import { createGoogle } from '@ai-sdk/google';
import { gateway, type LanguageModel } from 'ai';

type Model = Exclude<LanguageModel, string>;
/** Rupee-free: US dollars per million tokens, list price, used for the cost column in the evals. */
const PRICE: Record<string, { input: number; output: number }> = {
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-3.8-flash': { input: 0.75, output: 3.75 },
};
export const costUsd = (modelId: string, input: number, output: number) => {
  const p = PRICE[modelId.split('/').at(-1)!];
  return p ? (input * p.input + output * p.output) / 1e6 : null;
};

let override: Model[] | null = null;
/** Tests plug in a scripted model. */
export const useModels = (models: Model[] | null) => { override = models; };

/** Models to try in order. Empty means Genie runs in basic mode (see basic.ts). */
export function modelChain(): Model[] {
  if (override) return override;
  const chain: Model[] = [];
  const names = (process.env.GENIE_MODELS ?? 'gemini-3.5-flash-lite,gemini-3.8-flash').split(',').map((s) => s.trim()).filter(Boolean);
  if (process.env.GEMINI_API_KEY) {
    const google = createGoogle({ apiKey: process.env.GEMINI_API_KEY });
    chain.push(...names.map((n) => google(n) as Model));
  }
  if (process.env.USE_AI_GATEWAY === '1') chain.push(...names.map((n) => gateway(`google/${n}`) as Model));
  return chain;
}
