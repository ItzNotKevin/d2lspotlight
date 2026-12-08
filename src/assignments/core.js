import { LEARN_ORIGIN } from '../learn/client.js';
import { matchingPacks } from '../packs/core.js';

const ASSIGNMENT_ACTIVITY = 3;

function learnUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value, LEARN_ORIGIN);
    if (url.origin === LEARN_ORIGIN && !url.username && !url.password && /^\/d2l\/(?!api\/)/.test(url.pathname)) return url.href;
  } catch { return null; }
  return null;
}

export function reconcileAssignments(items, courseId, previous, checkedAt) {
  const records = new Map();
  const saved = new Map(previous.map(item => [item.id, item]));
  for (const item of items) {
    if (item?.ActivityType !== ASSIGNMENT_ACTIVITY || String(item.OrgUnitId) !== courseId || item.IsExempt) continue;
    const topicId = String(item.ItemId);
    if (!/^\d+$/.test(topicId) || typeof item.ItemName !== 'string' || !item.ItemName.trim()) continue;
    const id = `assignment:${courseId}:${topicId}`;
    const url = learnUrl(item.ItemUrl) || `${LEARN_ORIGIN}/d2l/le/content/${courseId}/viewContent/${topicId}/View`;
    const timestamp = typeof item.DueDate === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(item.DueDate) ? Date.parse(item.DueDate) : NaN;
    const dueAt = Number.isFinite(timestamp) ? timestamp : null;
    const prior = saved.get(id);
    const changed = prior && (prior.dueAt !== dueAt || prior.url !== url);
    const candidate = {
      id, courseId, topicId, title: item.ItemName.trim().slice(0, 200), dueAt, url, checkedAt,
      completed: Boolean(item.DateCompleted), stale: false,
      change: changed ? { previousDueAt: prior.dueAt, dueChanged: prior.dueAt !== dueAt, linkChanged: prior.url !== url, at: checkedAt } : prior?.change || null
    };
    const duplicate = records.get(id);
    if (duplicate && (duplicate.dueAt !== dueAt || duplicate.url !== url || duplicate.completed !== candidate.completed)) {
      throw new Error('LEARN returned conflicting records for a scheduled assignment.');
    }
    records.set(id, candidate);
  }
  return [...records.values()];
}

export const isDueThisWeek = query => /^due\s+this\s+week[.!?]?$/i.test(query.trim());

export function visibleAssignments(assignments, courses, query, courseId, now = Date.now()) {
  const scoped = assignments.filter(item => !courseId || item.courseId === courseId);
  if (query.trim() && !isDueThisWeek(query)) {
    const matches = matchingPacks(scoped.map(item => ({ ...item, name: item.title })), query, courses, courseId);
    const ids = new Set(matches.map(match => match.id));
    return scoped.filter(item => ids.has(item.id));
  }
  const weekly = isDueThisWeek(query);
  const weekEnd = new Date(now);
  weekEnd.setHours(0, 0, 0, 0);
  weekEnd.setDate(weekEnd.getDate() + ((8 - weekEnd.getDay()) % 7 || 7));
  // Local weeks end at Monday midnight, including when today is Sunday.
  const upcoming = scoped.filter(item => !item.completed && item.dueAt !== null && item.dueAt >= now
    && (!weekly || item.dueAt < weekEnd.getTime())).sort((a, b) => a.dueAt - b.dueAt);
  return query.trim() ? upcoming : upcoming.slice(0, 3);
}

function assignmentNumbers(text) {
  return [...String(text || '').matchAll(/\b(?:assignment|assign|assn|homework|hw|a)[\s_-]*(\d+)\b/gi)].map(match => Number(match[1]));
}

export function suggestAssignmentResources(assignment, resources, assignments) {
  const numbers = assignmentNumbers(assignment.title);
  const unambiguous = numbers.length === 1 && !assignments.some(item => item.id !== assignment.id
    && item.courseId === assignment.courseId && assignmentNumbers(item.title).includes(numbers[0]));
  const suggestions = [];
  const seen = new Set();
  for (const resource of resources) {
    const id = resource.resourceId || resource.id;
    const key = `${resource.source}:${id}`;
    if (resource.courseId !== assignment.courseId || !id || !resource.source || !resource.url || seen.has(key)) continue;
    const exact = resource.source === 'LEARN' && (String(resource.topicId) === assignment.topicId || learnUrl(resource.url) === assignment.url);
    const alias = unambiguous && assignmentNumbers(resource.title).includes(numbers[0]);
    if (!exact && !alias) continue;
    seen.add(key);
    suggestions.push({ resource, exact,
      section: resource.source === 'Piazza' ? 'Clarifications' : exact || /\b(?:instructions?|spec(?:ification)?)\b/i.test(resource.title) ? 'Instructions' : 'Notes',
      reason: exact ? 'Linked LEARN topic' : `Mentions assignment ${numbers[0]} in the title` });
  }
  return suggestions.sort((a, b) => Number(b.exact) - Number(a.exact)).slice(0, 6);
}
