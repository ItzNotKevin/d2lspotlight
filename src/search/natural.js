const months = 'january february march april may june july august september october november december'.split(' ');

// Interpret only unquoted text. Calendar ranges use local dates, including
// across DST transitions. A month without a year means its latest occurrence.
export function naturalQuery(input, rules, now) {
  const applyRange = (start, end) => {
    rules.since = start.getTime();
    rules.until = end.getTime();
    return ' ';
  };
  const year = now.getFullYear(), month = now.getMonth();
  const monday = now.getDate() - (now.getDay() + 6) % 7;
  let text = input.replace(/\blast week(?:['’]?s)?\b/gi, () =>
    applyRange(new Date(year, month, monday - 7), new Date(year, month, monday)));
  text = text.replace(/\b(?:in|from) ([a-z]+)(?: (20\d\d))?\b/gi, (raw, name, explicit) => {
    const index = months.indexOf(name.toLowerCase());
    if (index < 0) return raw;
    const y = explicit ? Number(explicit) : year - Number(index > month);
    return applyRange(new Date(y, index), new Date(y, index + 1));
  });
  text = text.replace(/\bpiazza\s+posts?\b(?:\s+(?:on|about|for))?|\bpiazza\b(?=\s+\S)/gi, () => {
    rules.source ||= 'piazza';
    return ' ';
  });
  text = text.replace(/\b(?:everything\s+)?(?:except|excluding|without)\s+(solutions?|answers?)\b/gi, (_, word) => {
    const singular = word.toLowerCase().replace(/s$/, '');
    rules.exclude.push(singular, singular + 's');
    return ' ';
  });
  text = text.replace(/\bnotes by (?:prof(?:essor)?\.? |dr\.? )?([a-z][a-z'-]*)\s*$/i, (_, name) => {
    rules.instructor = name.toLowerCase();
    return ' ';
  });
  return text.replace(/\bpractice finals? with solutions\b/gi, 'practice final solutions');
}
