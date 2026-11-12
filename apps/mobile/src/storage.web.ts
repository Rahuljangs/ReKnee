// Browser persistence is deliberately limited to this tab and synthetic preview data.
export async function readValue<T>(key: string): Promise<T | null> {
  const raw = globalThis.sessionStorage?.getItem(`reeknee.preview.${key}`);
  return raw ? JSON.parse(raw) : null;
}
export async function writeValue(key: string, value: unknown): Promise<void> {
  if (value === null) globalThis.sessionStorage?.removeItem(`reeknee.preview.${key}`);
  else globalThis.sessionStorage?.setItem(`reeknee.preview.${key}`, JSON.stringify(value));
}
