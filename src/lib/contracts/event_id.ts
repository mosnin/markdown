const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Same stable ULID layout for the native service and the durable edge outbox. */
export function eventId(at: number, hash: Uint8Array): string {
  let ts = "";
  let t = Math.max(0, Math.floor(at));
  for (let i = 0; i < 10; i++) {
    ts = B32[t % 32] + ts;
    t = Math.floor(t / 32);
  }
  let entropy = "";
  for (let i = 0; i < 16; i++) entropy += B32[hash[i]! % 32];
  return ts + entropy;
}
