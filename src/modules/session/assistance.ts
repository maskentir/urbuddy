type AssistanceOutcome =
  { readonly type: "result"; readonly value: unknown } | { readonly type: "failed" | "timed-out" };

export type AssistanceSlot = ReturnType<typeof createAssistanceSlot>;

export function createAssistanceSlot(sessionSignal: AbortSignal) {
  let active:
    { readonly controller: AbortController; readonly drained: Promise<boolean> } | undefined;
  return {
    get ended() {
      return sessionSignal.aborted;
    },
    get busy() {
      return active !== undefined;
    },
    start(
      run: (signal: AbortSignal) => Promise<unknown>,
      publish: (outcome: AssistanceOutcome) => void,
    ) {
      if (active !== undefined || sessionSignal.aborted) return;
      const controller = new AbortController();
      const deadline = AbortSignal.timeout(3_000);
      const signal = AbortSignal.any([controller.signal, deadline, sessionSignal]);
      const completion = Promise.withResolvers<boolean>();
      const timedOut = () => {
        completion.resolve(false);
        if (!controller.signal.aborted && !sessionSignal.aborted) publish({ type: "timed-out" });
      };
      deadline.addEventListener("abort", timedOut, { once: true });
      active = { controller, drained: completion.promise };
      void Promise.resolve().then(async () => {
        let outcome: AssistanceOutcome;
        try {
          signal.throwIfAborted();
          outcome = { type: "result", value: await run(signal) };
        } catch {
          outcome = { type: "failed" };
        } finally {
          active = undefined;
          deadline.removeEventListener("abort", timedOut);
          completion.resolve(true);
        }
        if (!signal.aborted) publish(outcome);
      });
    },
    cancel() {
      active?.controller.abort();
    },
    async close() {
      active?.controller.abort();
      return await (active?.drained ?? true);
    },
  };
}
