/**
 * Decision state for dsh-auto-continue, kept free of the host so the tests can drive it with logged events.
 *
 * Per session it remembers how many automatic continuations ran consecutively. A `turn/end` whose reason is not
 * `max-tokens` and a `user/message` whose source kind is `user` reset the count; the plugin's own continuation
 * carries the `auto-continue` source kind, so it never resets it.
 * @module dsh-auto-continue/policy
 */

/** Source kind stamped on every continuation message. */
export const SOURCE_KIND = "auto-continue";

/**
 * Create the per-session decision state.
 * @param {{maxContinuations: number}} options - the resolved config.
 * @returns {{turnEnd: Function, userMessage: Function, forget: Function}} the state operations.
 */
export function createPolicy({ maxContinuations }) {
  /** @type {Map<string, {count: number}>} */
  const sessions = new Map();
  const stateOf = (id) => {
    let state = sessions.get(id);
    if (state === undefined) {
      state = { count: 0 };
      sessions.set(id, state);
    }
    return state;
  };

  return {
    /**
     * Fold one `turn/end` and decide whether to continue.
     * @param {string} sessionId - the session that logged it.
     * @param {string | undefined} reasonKind - the `turn/end` reason kind.
     * @param {{child: boolean}} agentInfo - whether the session belongs to a subagent or another delegated child.
     * @returns {{kind: "none"} | {kind: "child" | "cap" | "continue", continuation: number}}
     *   Any reason other than `max-tokens` resets the count and returns `none`; `continue` carries the 1-based
     *   continuation number; `cap` and `child` report a max-tokens stop left alone.
     */
    turnEnd(sessionId, reasonKind, { child }) {
      const state = stateOf(sessionId);
      if (reasonKind !== "max-tokens") {
        state.count = 0;
        return { kind: "none" };
      }
      if (child) return { kind: "child", continuation: state.count };
      if (state.count >= maxContinuations) return { kind: "cap", continuation: state.count };
      state.count += 1;
      return { kind: "continue", continuation: state.count };
    },

    /**
     * Fold one real `user/message` (source kind `user`), which resets the count.
     * @param {string} sessionId - the session that logged it.
     */
    userMessage(sessionId) {
      stateOf(sessionId).count = 0;
    },

    /**
     * Drop a disposed session's state.
     * @param {string} sessionId - the disposed session.
     */
    forget(sessionId) {
      sessions.delete(sessionId);
    },
  };
}