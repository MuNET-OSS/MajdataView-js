// SimaiMirror reflects the chart before NoteLoader applies the screen and
// chart rotation. D and E (including the side circles in P/Q codes) are
// half a lane from the A and B axes. The central area is not rotated.
const first = { A: 0, B: 8, D: 17, E: 25 };
const wrap = (index) => ((index % 8) + 8) % 8;

/**
 * @param {import('./playbackRecord').PlaybackSettings} settings
 * @param {readonly number[]} [areas]
 */
export function placement(settings, areas) {
  const reflected = settings.mirror !== 'off';
  const turns = settings.rotation + (settings.mirror === 'lr' ? -1 : settings.mirror === 'ud' ? 3 : 0);
  function transform(lane, half = false) {
    const index = lane - 1;
    return wrap(turns + (reflected ? Number(half) - index : index)) + 1;
  }
  function lane(original, area = 'A') {
    if (area === 'C') return original;
    const rotated = transform(original, area === 'D' || area === 'E');
    if (!areas) return rotated;
    const base = first[area];
    return areas[base + rotated - 1] - base + 1;
  }
  // Random mode changes only the start lane of a slide. Its whole path
  // follows by that rotation, including all subsequent segments.
  function slide(original) {
    const extra = lane(original) - transform(original);
    const key = (value, orbit = false) => wrap(transform(value, orbit) + extra - 1) + 1;
    function code(text) {
      const start = key(Number(text[0]));
      const rest = text.slice(1).replace(/([ABKPQ])(\d)/g, (_, command, digit) => {
        const orbit = command === 'P' || command === 'Q';
        if (reflected && orbit) command = command === 'P' ? 'Q' : 'P';
        return command + (digit === '0' || digit === '9' ? digit : key(Number(digit), orbit));
      });
      return start + rest;
    }
    return { code, key };
  }
  return { lane, slide };
}
