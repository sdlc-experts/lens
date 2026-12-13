import { BadRequestException, HttpException, NotFoundException } from '@nestjs/common';
import { asHttpError, settleAll } from './batch.js';

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const limits = { concurrency: 2, itemMs: 1_000, totalMs: 2_000 };

describe('settleAll (D-055)', () => {
  it('answers every key in order, each with its own value or error', async () => {
    const out = await settleAll(
      ['a', 'b', 'c'],
      async (k) => {
        if (k === 'b') throw new NotFoundException('b was not found');
        await wait(k === 'a' ? 20 : 1);
        return k.toUpperCase();
      },
      limits,
    );
    expect(out).toEqual([
      { key: 'a', value: 'A' },
      { key: 'b', error: { status: 404, body: { message: 'b was not found' } } },
      { key: 'c', value: 'C' },
    ]);
  });

  it('runs at most `concurrency` items at once', async () => {
    let running = 0;
    let most = 0;
    await settleAll(
      ['1', '2', '3', '4', '5'],
      async () => {
        most = Math.max(most, ++running);
        await wait(5);
        running--;
      },
      limits,
    );
    expect(most).toBe(2);
  });

  it('leaves an item that runs out of time with neither value nor error, and does not wait for it', async () => {
    const started = Date.now();
    const out = await settleAll(['slow', 'fast'], async (k) => (k === 'slow' ? wait(500).then(() => 'late') : 'ok'), { ...limits, itemMs: 30 });
    expect(Date.now() - started).toBeLessThan(400);
    expect(out).toEqual([{ key: 'slow' }, { key: 'fast', value: 'ok' }]);
  });

  it('answers by the batch deadline, starts nothing after it, and is not changed by items that finish later', async () => {
    const started: string[] = [];
    const out = await settleAll(
      ['a', 'b', 'c'],
      async (k) => {
        started.push(k);
        await wait(80);
        return k;
      },
      { concurrency: 1, itemMs: 1_000, totalMs: 40 },
    );
    expect(out).toEqual([{ key: 'a' }, { key: 'b' }, { key: 'c' }]);
    await wait(120);
    expect(started).toEqual(['a']);
    expect(out[0]).toEqual({ key: 'a' });
  });
});

describe('asHttpError', () => {
  it('keeps the status, message and detail an endpoint would have answered, and hides anything else', () => {
    expect(asHttpError(new BadRequestException('Bad repository x'))).toEqual({ status: 400, body: { message: 'Bad repository x' } });
    expect(asHttpError(new HttpException({ message: 'GitHub 502', detail: 'Bad gateway' }, 502))).toEqual({ status: 502, body: { message: 'GitHub 502', detail: 'Bad gateway' } });
    expect(asHttpError(new HttpException({ message: ['a', 'b'], installUrl: 'https://x' }, 403))).toEqual({ status: 403, body: { message: 'a, b' } });
    expect(asHttpError(new Error('secret stack detail'))).toEqual({ status: 500, body: { message: 'Internal server error' } });
  });
});
