// When a place is open, from the opening hours OpenStreetMap has for it. Used by the page and by the server (server/trips/opening-hours.ts).
(() => {
  const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  const DAY = '(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)', RULE = new RegExp(`^(${DAY}(?:\\s*[-,]\\s*${DAY})*(?=\\s|$))?\\s*(.*)$`);
  // Public holidays are left out: Trip doesn't know which days they are.
  function weekdays(text) {
    const out = new Set();
    for (const part of text.split(',').map(p => p.trim()).filter(p => p !== 'PH')) {
      const [first, last = first, more] = part.split('-').map(day => DAYS.indexOf(day.trim()));
      if (first < 0 || last < 0 || more !== undefined) return undefined;
      for (let day = first; ; day = (day + 1) % 7) { out.add(day); if (day === last) break; }
    }
    return out;
  }
  function spans(text) {
    if (text === 'off' || text === 'closed') return [];
    if (text === '24/7' || text === 'open') return [[0, 1440]];
    const out = [];
    for (const item of text.split(',')) {
      const time = /^([01]?\d|2[0-3]):([0-5]\d)\s*-\s*(?:([01]?\d|2[0-3]):([0-5]\d)|24:00)$/.exec(item.trim());
      if (!time) return undefined;
      const from = time[1] * 60 + +time[2], to = time[3] === undefined ? 1440 : time[3] * 60 + +time[4];
      if (from === to) return undefined;
      out.push([from, to < from ? to + 1440 : to]);
    }
    return out;
  }
  function parse(text) {
    const rules = [];
    // A comma before a new day adds to the hours before it; a semicolon replaces them for the days it names.
    for (const clause of text.split(';').filter(c => c.trim())) for (const [i, part] of clause.split(/(?<=\d)\s*,\s*(?=[A-Z])/).entries()) {
      const [, named, hours] = RULE.exec(part.trim()) ?? [];
      const days = named ? weekdays(named) : new Set([0, 1, 2, 3, 4, 5, 6]), open = hours && spans(hours.trim());
      if (!days || !open) return undefined;
      if (days.size) rules.push({ days, open, adds: i > 0 });
    }
    return rules;
  }
  function onWeekday(rules, weekday) {
    let open;
    for (const rule of rules) if (rule.days.has(weekday)) open = rule.adds && open ? [...open, ...rule.open] : rule.open;
    // Days no rule names are closed, unless the rules only say when it is closed.
    return open ?? (rules.some(rule => rule.open.length) ? [] : undefined);
  }
  /** Hours a person typed, such as "Mon-Fri 7am-3pm, Sat 8:30am-2pm; Sun closed", the way OpenStreetMap writes them. Undefined when they can't be read. */
  globalThis.typedHours = text => {
    const clock = (all, h, m = '00', half) => +h < 1 || +h > 12 ? all : `${String(h % 12 + (half === 'p' ? 12 : 0)).padStart(2, '0')}:${m}`;
    const out = text.toLowerCase()
      .replace(/[‐-―]|\bto\b/g, '-').replace(/&|\band\b/g, ',')
      .replace(/\b(?:every ?day|daily)\b/g, 'mo-su').replace(/\bweekdays\b/g, 'mo-fr').replace(/\bweekends\b/g, 'sa-su')
      .replace(/\b(mo|tu|we|th|fr|sa|su)(?:n|es?|d|dnes|u|urs?|i|t|tur)?(?:day)?s?\b:?/g, (_, day) => day[0].toUpperCase() + day[1])
      .replace(/\bph\b/g, 'PH').replace(/\b(?:open )?24 hours\b/g, '24/7')
      // One time with am or pm and one without could mean either.
      .replace(/([\d:.]+\s*(?:[ap]\.?m\b\.?)?)\s*-\s*([\d:.]+\s*(?:[ap]\.?m\b\.?)?)/g, (all, from, to) => /m/.test(from) === /m/.test(to) ? all : '?')
      .replace(/\b(\d{1,2})(?:[:.](\d\d))?\s*([ap])\.?m\b\.?/g, clock)
      .replace(/\s*-\s*/g, '-').replace(/\s*([,;])\s*/g, '$1 ').replace(/\s+/g, ' ').replace(/[;, ]+$/, '').trim();
    return parse(out)?.length ? out : undefined;
  };
  /**
   * When a place is open on a date (YYYY-MM-DD), as [from, to] pairs in minutes after that day's midnight, in order. to is past 1440 when it stays open after midnight.
   * An empty list is closed all day; undefined is not known: no hours, no date, or hours written in a way this doesn't read (seasons, sunrise, "by appointment").
   */
  globalThis.openTimes = (openingHours, date) => {
    const day = date ? new Date(date + 'T00:00:00Z') : undefined;
    if (!openingHours?.length || !day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) return undefined;
    const rules = parse(openingHours.join('; ')), weekday = day.getUTCDay();
    const today = rules && onWeekday(rules, weekday);
    if (!today) return undefined;
    const before = onWeekday(rules, (weekday + 6) % 7) ?? [], after = onWeekday(rules, (weekday + 1) % 7) ?? [];
    const out = [];
    for (const [from, to] of [...before.filter(s => s[1] > 1440).map(s => [0, s[1] - 1440]), ...today].sort((a, b) => a[0] - b[0])) {
      const last = out.at(-1);
      if (last && from <= last[1]) last[1] = Math.max(last[1], to); else out.push([from, to]);
    }
    // Open through midnight, such as 24/7.
    const on = after.find(s => s[0] === 0);
    if (on && out.at(-1)?.[1] === 1440) out.at(-1)[1] += on[1];
    return out;
  };
})();
