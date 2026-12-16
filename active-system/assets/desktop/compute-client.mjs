const endpoints = {image: ['image-render', 'image-studio'], llm: ['text-render', 'gpu-text']};
const number = new Intl.NumberFormat();
const amount = value => number.format(BigInt(value)) + ' CC';

export function computePriceText(quote) {
  const price = amount(quote.price);
  if (!quote.canSubmit) return 'The server has paused new GPU requests. Price per request ' + price + '.';
  let text = 'Price per request ' + price + '.';
  if (quote.available !== undefined) {
    text += ' Available balance ' + amount(quote.available) + '.';
    const remaining = BigInt(quote.available) - BigInt(quote.price);
    if (remaining < 0n) text += ' Insufficient balance.';
    else if (quote.renewalPrice && remaining < BigInt(quote.renewalPrice)) {
      text += ' This request leaves less than ' + amount(quote.renewalPrice) + ' for renewal.';
    }
  }
  return text;
}

export function createComputeClient(storage, kind, signal, scope='') {
  const [operation, resource] = endpoints[kind];
  const owner = storage.signedInSubject();
  const key = 'webos-compute-request:' + owner + ':' + kind + scope;

  function valid() {
    signal.throwIfAborted();
    if (!owner || owner !== storage.signedInSubject()) throw Error('Sign in again to use compute.');
  }

  function pending() {
    if (signal.aborted || !owner || storage.signedInSubject() !== owner) return null;
    return sessionStorage.getItem(key);
  }

  function clear(id) {
    if (pending() !== id) return;
    sessionStorage.removeItem(key);
  }

  async function request(op, args) {
    valid();
    let context;
    try {
      context = await storage.accountFileContext();
      valid();
      if (context.owner !== owner || !context.valid()) throw Error('Sign in again to use compute.');
      return await context.files.request(op, args);
    } finally {
      // Ignore even a late failure when this account no longer owns the window.
      // A stale 404 or 429 must not clear the previous account's pending ID.
      valid();
      if (context && (context.owner !== owner || !context.valid())) throw Error('Sign in again to use compute.');
    }
  }

  async function poll(id, progress) {
    while (true) {
      let result;
      try {
        result = await request('compute-status', {resource: 'compute', job: id});
      } catch (error) {
        if (error.status === 404) {
          clear(id);
          throw Error('No job found. Check Ledger before you generate again.');
        }
        throw error;
      }
      const {state, payment} = result;
      if (state === 'done' || state === 'failed') {
        clear(id);
        if (state === 'done' && !result.resultExpired) return result;
        if (result.resultExpired) throw Error('The stored result expired. See Ledger for the charge.');
        if (payment === 'declined') throw Error('The request was declined. Check your balance in Ledger.');
        throw Error(payment === 'released' ? 'The worker failed and your hold was released.' : 'The worker failed.');
      }
      if (state === 'uncertain') throw Error('The worker outcome is unconfirmed. Any hold stays pending in Ledger.');
      const label = {queued: 'Queued…', running: 'Running…', reserving: 'Reserving the request price…', settling: 'Updating Ledger…'};
      progress(label[state] ?? 'Checking request…');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  async function submit(payload, progress) {
    valid();
    if (pending()) throw Error('A request is pending. Check the last request first.');
    const id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
    try {
      await request(operation, {...payload, resource, requestId: id});
    } catch (error) {
      if (error.status === 429) clear(id);
      throw error;
    }
    return poll(id, progress);
  }

  return {
    quote: () => request('compute-price', {resource: 'compute', kind}),
    pending,
    submit,
    // A status check must never submit work, including after a lost reply.
    async resume(progress) {
      valid();
      const id = pending();
      if (!id) throw Error('There is no pending request.');
      return poll(id, progress);
    },
  };
}
