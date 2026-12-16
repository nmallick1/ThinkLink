export const singleFlight = (run: () => Promise<void>) => {
  let pending: Promise<void> | null = null;
  return () => {
    if (!pending) {
      pending = Promise.resolve()
        .then(run)
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  };
};
