// Browser app caches are tab-scoped. Firebase manages its own authentication; no Firebase JWT is stored here.
export async function readValue<T>(key: string): Promise<T | null> {
  const raw = globalThis.sessionStorage?.getItem(`reeknee.preview.${key}`);
  return raw ? JSON.parse(raw) : null;
}
export async function writeValue(key: string, value: unknown): Promise<void> {
  if (value === null) globalThis.sessionStorage?.removeItem(`reeknee.preview.${key}`);
  else globalThis.sessionStorage?.setItem(`reeknee.preview.${key}`, JSON.stringify(value));
}
