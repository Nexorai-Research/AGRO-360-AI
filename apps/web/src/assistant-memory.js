// Session memory for follow-ups ("now only those under 2000"): the last few TURNS of the conversation, where a turn is one typed or spoken request
// together with everything the model did to answer it (its tool calls and their results). Older turns are dropped whole, never cut in the middle,
// so the model never sees a tool result without the call that made it.
export const MAX_TURNS = 8;

const startsTurn = (m) => m.role === 'user' && typeof m.content === 'string';

/** Returns the messages of the last `maxTurns` turns. Does not change its input. */
export function keepTurns(history, maxTurns = MAX_TURNS) {
  const starts = [];
  history.forEach((m, i) => {
    if (startsTurn(m)) starts.push(i);
  });
  if (starts.length <= maxTurns) return history;
  return history.slice(starts[starts.length - maxTurns]);
}
