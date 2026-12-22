// Telegram requires bots to encrypt user data at rest and keep the key apart
// from the data. The key is a Worker secret; the data is in D1.

const keys = new Map<string, Promise<CryptoKey>>();

function getKey(base64Key: string): Promise<CryptoKey> {
  let key = keys.get(base64Key);
  if (!key) {
    const raw = Buffer.from(base64Key, "base64");
    if (raw.length !== 32) throw new Error("DATA_KEY must be 32 bytes in base64");
    key = crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    keys.set(base64Key, key);
  }
  return key;
}

export async function encrypt(base64Key: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await getKey(base64Key),
    new TextEncoder().encode(text),
  );
  return Buffer.concat([iv, new Uint8Array(data)]).toString("base64");
}

export async function decrypt(base64Key: string, stored: string): Promise<string> {
  const bytes = Buffer.from(stored, "base64");
  const data = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.subarray(0, 12) },
    await getKey(base64Key),
    bytes.subarray(12),
  );
  return new TextDecoder().decode(data);
}
