import { singleFlight } from "./singleFlight";

describe("singleFlight", () => {
  it("shares an in-flight save and permits another after it finishes", async () => {
    let release!: () => void;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const flush = singleFlight(run);
    const first = flush();
    const second = flush();
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second]);
    const third = flush();
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(2);
    release();
    await third;
  });

  it("allows a retry after a save fails", async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error("conflict"))
      .mockResolvedValueOnce(undefined);
    const flush = singleFlight(run);
    await expect(flush()).rejects.toThrow("conflict");
    await expect(flush()).resolves.toBeUndefined();
  });
});
