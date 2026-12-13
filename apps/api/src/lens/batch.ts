import { HttpException } from '@nestjs/common';

/** One item of a batch: its value, its error as the single-item endpoint would have answered it, or neither when it ran out of time. */
export interface Settled<T> {
  key: string;
  value?: T;
  error?: { status: number; body: { message: string; detail?: string } };
}

export interface BatchLimits {
  /** Items worked on at once. */
  concurrency: number;
  /** How long one item may take before it is left out. */
  itemMs: number;
  /** How long the whole batch may take: under API Gateway's 29 s cut-off (D-055). */
  totalMs: number;
}

/** An error as an HTTP status and body, the same way Nest would have answered it. */
export function asHttpError(e: unknown): NonNullable<Settled<unknown>['error']> {
  if (e instanceof HttpException) {
    const r = e.getResponse();
    const body = typeof r === 'string' ? { message: r } : (r as { message?: unknown; detail?: unknown });
    const message = Array.isArray(body.message) ? body.message.join(', ') : typeof body.message === 'string' ? body.message : e.message;
    return { status: e.getStatus(), body: typeof body.detail === 'string' ? { message, detail: body.detail } : { message } };
  }
  return { status: 500, body: { message: 'Internal server error' } };
}

/**
 * Runs `work` on every key, at most `concurrency` at once, and answers once all are settled or the batch
 * is out of time. An item that fails keeps its own error; one that is still running is left without a
 * value or an error, so the caller can ask for it alone. Answers come back in the order of `keys`.
 */
export async function settleAll<T>(keys: string[], work: (key: string) => Promise<T>, limits: BatchLimits): Promise<Settled<T>[]> {
  const out: Settled<T>[] = keys.map((key) => ({ key }));
  const timers: ReturnType<typeof setTimeout>[] = [];
  const timeout = (ms: number) => new Promise<'late'>((ok) => timers.push(setTimeout(() => ok('late'), ms)));
  let next = 0;
  let over = false;
  const lane = async () => {
    while (!over && next < keys.length) {
      const i = next++;
      try {
        const r = await Promise.race([work(keys[i]).then((value) => ({ value })), timeout(limits.itemMs)]);
        if (r !== 'late') out[i].value = r.value;
      } catch (e) {
        out[i].error = asHttpError(e);
      }
    }
  };
  const lanes = Array.from({ length: Math.min(limits.concurrency, keys.length) }, lane);
  await Promise.race([Promise.all(lanes), timeout(limits.totalMs)]);
  over = true; // lanes start nothing new after the answer
  timers.forEach(clearTimeout);
  // Copies, so a late item that settles after the answer doesn't change it.
  return out.map((s) => ({ ...s }));
}
