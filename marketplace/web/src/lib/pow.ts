// The sign-up puzzle (docs/22 §11): find a number that makes SHA-256(`id.number`) start with `bits` zero bits. It runs in the customer's own browser and nothing
// leaves it but the answer. It yields to the page now and then, so the screen does not freeze while it works.

export type Challenge = { id: string; expires: number; bits: number; signature: string };
export type Solution = Challenge & { counter: number };

function zeroBits(hash: Uint8Array): number {
  let bits = 0;
  for (const byte of hash) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    bits += Math.clz32(byte) - 24;
    break;
  }
  return bits;
}

export async function solve(c: Challenge): Promise<Solution> {
  const encoder = new TextEncoder();
  for (let counter = 0; ; counter++) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`${c.id}.${counter}`)));
    if (zeroBits(hash) >= c.bits) return { ...c, counter };
    if (counter % 4000 === 3999) await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
