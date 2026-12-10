export default async function globalTeardown() {
  await globalThis.__NEXORA_REPLSET__?.stop();
}
