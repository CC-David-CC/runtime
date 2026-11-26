const endpoints = {image: ['image-render', 'image-studio'], llm: ['text-render', 'gpu-text']};
const number = new Intl.NumberFormat();
const amount = value => number.format(BigInt(value)) + ' CC';

export function computePriceText(quote) {
  const price = amount(quote.price);
  if (!quote.canSubmit) return 'New GPU requests are paused. Price per request ' + price + '.';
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

export function createComputeClient(storage, kind, signal) {
  const [operation, resource] = endpoints[kind];
  const owner = storage.signedInSubject();
  const key = 'webos-compute-request:' + owner + ':' + kind;
  let lastId;
  let retry;

  function valid() {
    signal.throwIfAborted();
    if (!owner || owner !== storage.signedInSubject()) throw Error('Sign in again to use compute.');
  }

  function pending() {
    return sessionStorage.getItem(key) ?? lastId;
  }

  function clear(id) {
    if (pending() !== id) return;
    lastId = undefined;
    retry = undefined;
    sessionStorage.removeItem(key);
  }

  async function request(op, args) {
    valid();
    const context = await storage.accountFileContext();
    valid();
    if (context.owner !== owner || !context.valid()) throw Error('Sign in again to use compute.');
    const result = await context.files.request(op, args);
    valid();
    if (!context.valid()) throw Error('Sign in again to use compute.');
    return result;
  }

  async function poll(id, progress) {
    while (true) {
      let result;
      try {
        result = await request('compute-status', {resource: 'compute', job: id});
      } catch (error) {
        if (error.status === 404) {
          clear(id);
          throw Error('The request did not reach the queue. Submit it again.');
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
    let id = pending();
    if (id && retry?.id !== id) return poll(id, progress);
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem(key, id);
      lastId = id;
      retry = {id, payload};
    }
    try {
      await request(operation, {resource, requestId: id, ...retry.payload});
    } catch (error) {
      if (error.status === 429) clear(id);
      throw error;
    }
    retry = undefined;
    return poll(id, progress);
  }

  return {
    quote: () => request('compute-price', {resource: 'compute', kind}),
    pending,
    submit,
    resume: progress => retry ? submit(retry.payload, progress) : poll(pending(), progress),
  };
}
