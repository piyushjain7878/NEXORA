// Developer tests for the Argon2id hasher and its concurrency limiter. (Not independent QA.)
import {
  ARGON2_PARAMS,
  createLimiter,
  createPasswordHasher,
} from '../../src/modules/auth/password/hasher.js';

// Cheap parameters keep most tests fast; one test checks the production profile.
const FAST = { memoryCost: 1024, timeCost: 1, parallelism: 1 };

describe('createPasswordHasher', () => {
  const hasher = createPasswordHasher({ params: FAST });

  it('uses the OWASP Argon2id profile in production', async () => {
    const real = createPasswordHasher();
    const hash = await real.hash('correct horse battery staple');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await real.verify(hash, 'correct horse battery staple')).toBe(true);
    expect(ARGON2_PARAMS).toMatchObject({ memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  });

  it('salts every hash', async () => {
    const [a, b] = await Promise.all([hasher.hash('same password'), hasher.hash('same password')]);
    expect(a).not.toBe(b);
  });

  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hasher.hash('Quiet orchid ladder 47 river');
    expect(await hasher.verify(hash, 'Quiet orchid ladder 47 river')).toBe(true);
    expect(await hasher.verify(hash, 'Quiet orchid ladder 47 rivers')).toBe(false);
  });

  it('returns false, never throws, for a malformed hash', async () => {
    expect(await hasher.verify('not-a-hash', 'anything')).toBe(false);
  });

  it('runs a dummy verification that is always false', async () => {
    await hasher.warmUp();
    expect(await hasher.verifyDummy('anything at all')).toBe(false);
  });

  it('reports when a stored hash needs upgrading', async () => {
    const weak = await hasher.hash('x');
    expect(createPasswordHasher().needsRehash(weak)).toBe(true);
    expect(createPasswordHasher().needsRehash('garbage')).toBe(true);
  });
});

describe('createLimiter', () => {
  function deferred() {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  it('runs at most maxConcurrent tasks at once, in arrival order', async () => {
    const limiter = createLimiter(2, 10);
    const gates = [deferred(), deferred(), deferred()];
    const started = [];
    const runs = gates.map((gate, i) =>
      limiter.run(async () => {
        started.push(i);
        await gate.promise;
        return i;
      }),
    );
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    expect(limiter.active).toBe(2);
    expect(limiter.queued).toBe(1);

    gates[0].resolve();
    await runs[0];
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2]);

    gates[1].resolve();
    gates[2].resolve();
    expect(await Promise.all(runs)).toEqual([0, 1, 2]);
    expect(limiter.active).toBe(0);
  });

  it('fails fast with 503 when the queue is full', async () => {
    const limiter = createLimiter(1, 1);
    const gate = deferred();
    const first = limiter.run(() => gate.promise);
    const second = limiter.run(async () => 'second');
    await expect(limiter.run(async () => 'third')).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      status: 503,
    });
    gate.resolve('first');
    expect(await first).toBe('first');
    expect(await second).toBe('second');
  });

  it('releases the slot when a task throws', async () => {
    const limiter = createLimiter(1, 0);
    await expect(
      limiter.run(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await limiter.run(async () => 'ok')).toBe('ok');
  });
});
