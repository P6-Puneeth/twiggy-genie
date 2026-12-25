/**
 * The order simulator. An order's status is a function of time since it was placed, so it needs
 * no background worker and gives the same answer on every server instance.
 * One simulated kitchen or travel minute lasts SIM_SECONDS_PER_MINUTE real seconds.
 */
export const FLOW = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type OrderStatus = (typeof FLOW)[number] | 'CANCELLED';

const secondsPerMinute = () => Number(process.env.SIM_SECONDS_PER_MINUTE ?? 2);

export function schedule(placedAt: Date, prepMinutes: number, travelMinutes: number) {
  const s = secondsPerMinute();
  const at = (seconds: number) => new Date(placedAt.getTime() + seconds * 1000);
  const accepted = 7.5 * s;
  const preparing = 30 * s; // a full minute by default, so there is time to cancel
  const out = preparing + prepMinutes * s;
  return [
    { status: 'PLACED' as const, at: placedAt },
    { status: 'ACCEPTED' as const, at: at(accepted) },
    { status: 'PREPARING' as const, at: at(preparing) },
    { status: 'OUT_FOR_DELIVERY' as const, at: at(out) },
    { status: 'DELIVERED' as const, at: at(out + travelMinutes * s) },
  ];
}

export const canCancel = (s: OrderStatus) => s === 'PLACED' || s === 'ACCEPTED';
