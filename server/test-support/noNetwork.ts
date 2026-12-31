// Import this first in a test that loads env.ts on the way in: server/.env may
// hold real keys, and a test that reaches the network must fail, not spend.
globalThis.fetch = (input) =>
  Promise.reject(new Error(`tests must not use the network: ${input instanceof Request ? input.url : String(input)}`));
