// A small cache with a time limit. It avoids asking X for the same lists on every request.

const RETRY_MS = 30_000;

/** If a reload fails, `get` returns the old value and retries after `RETRY_MS`. */
export class Cached<T> {
  private value?: Promise<T>;
  private expiresAt = 0;

  constructor(
    private readonly name: string,
    private readonly ttlMs: number,
    private readonly load: () => Promise<T>,
  ) {}

  get(): Promise<T> {
    if (!this.value || Date.now() >= this.expiresAt) {
      this.expiresAt = Date.now() + this.ttlMs;
      this.value = this.reload(this.value);
    }
    return this.value;
  }

  private async reload(last?: Promise<T>): Promise<T> {
    try {
      return await this.load();
    } catch (error) {
      console.error(`${this.name} failed to load:`, error);
      this.expiresAt = Date.now() + RETRY_MS;
      if (last) return last;
      throw error;
    }
  }
}
