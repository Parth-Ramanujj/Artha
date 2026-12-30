/** Read, calculate, write: runs such jobs of one business one after the other. Artha runs as one process. */
export class OneAtATime {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(businessId: string, job: () => Promise<T>): Promise<T> {
    const before = this.tails.get(businessId);
    const run = (before ?? Promise.resolve()).catch(() => undefined).then(job);
    this.tails.set(businessId, run);
    try {
      return await run;
    } finally {
      if (this.tails.get(businessId) === run) this.tails.delete(businessId);
    }
  }
}
