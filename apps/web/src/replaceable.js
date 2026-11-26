// The shell is built again when the language changes. Whatever it attached to the page itself (a window listener, an observer, a timer) outlives the old shell unless it is taken off
// first, and then every screen change runs once for every shell that was ever built. Each such thing is started under a name; starting the same name again stops the earlier one.
const live = new Map();

/** `start` attaches something and returns the function that detaches it. */
export function replaceable(name, start) {
  live.get(name)?.();
  live.set(name, start());
}
