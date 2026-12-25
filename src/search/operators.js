import { naturalQuery } from './natural.js';
import { parseResourceDate } from './intent.js';

const literal = text => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();

export function searchPlan(input, now = new Date()) {
  const constraints = { phrases: [], exclude: [] };
  const stripped = input.replace(/(?:^|\s)(?:"([^"]+)"|(\S+))/g, (raw, phrase, token) => {
    if (phrase) {
      if (literal(phrase)) constraints.phrases.push(literal(phrase));
      return ' "' + phrase + '"';
    }
    const lower = token.toLowerCase();
    if (/^-(?:\p{L})[\p{L}\p{N}_+#-]*$/u.test(lower)) constraints.exclude.push(literal(lower.slice(1)));
    else if (/^from:(learn|piazza|website)$/.test(lower)) constraints.source = lower.slice(5);
    else if (/^type:(pdf|pptx|docx|slides|notes|doc|link|post)$/.test(lower)) constraints.type = lower.slice(5);
    else if (/^week:\d{1,2}$/.test(lower)) constraints.week = Number(lower.slice(5));
    else if (/^after:\d{4}-\d\d-\d\d$/.test(lower) && parseResourceDate(lower.slice(6))) constraints.after = parseResourceDate(lower.slice(6));
    else return raw;
    return ' ';
  }).replace(/\s+/g, ' ').trim();
  const query = stripped.split(/("[^"]+")/g).map((part, i) =>
    i % 2 ? part.slice(1, -1) : naturalQuery(part, constraints, now)).join(' ').replace(/\s+/g, ' ').trim();
  return { query, constraints };
}

export function matchesOperators(resource, rules, body = '', parentOnly = false) {
  if (!rules) return true;
  if (rules.since != null) {
    const date = parseResourceDate(resource.modifiedAt);
    if (date == null || date < rules.since || date >= rules.until) return false;
  }
  if (rules.instructor && !resource.instructor?.toLowerCase().split(/[^a-z'-]+/).includes(rules.instructor)) return false;
  if (rules.source && resource.source?.toLowerCase() !== rules.source) return false;
  if (rules.type && ![resource.type, resource.documentFormat].some(type => type?.toLowerCase() === rules.type)) return false;
  if (rules.after && !(parseResourceDate(resource.modifiedAt) > rules.after)) return false;
  if (rules.week != null && ![resource.title, resource.path].some(field =>
    [...String(field).matchAll(/\b(?:week|wk)[ _-]*0*(\d+)\b/gi)].some(match => Number(match[1]) === rules.week))) return false;
  if (!rules.exclude.length && (parentOnly || !rules.phrases.length)) return true;
  const fields = [resource.title, resource.path, resource.course, resource.contentText, resource.description, resource.snippet, body]
    .filter(Boolean).map(value => ' ' + literal(value) + ' ');
  const found = term => fields.some(field => field.includes(' ' + term + ' '));
  return !rules.exclude.some(found) && (parentOnly || rules.phrases.every(found));
}
