import React, { useState } from 'react';
import { isDueThisWeek, suggestAssignmentResources, visibleAssignments } from './core.js';

const dateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
});
const dateLabel = value => value === null ? 'No due date listed' : dateFormat.format(value);

export function AssignmentRadar({ assignments, failedCourses, courses, resources, query, courseId, onOpen, onSaveDraft, previewRefresh }) {
  const [expandedId, setExpandedId] = useState('');
  const [message, setMessage] = useState('');
  const weekly = isDueThisWeek(query);
  const items = visibleAssignments(assignments, courses, query, courseId);
  const partial = failedCourses.some(id => !courseId || id === courseId);
  if (!items.length && !weekly && !(partial && !query.trim())) return null;

  return <section className="ls-radar" aria-label="Assignment radar">
    <header>
      <strong>{weekly ? 'Due this week' : query.trim() ? 'Assignments' : 'Upcoming'}</strong>
      {previewRefresh && <button className="ls-chip" onClick={previewRefresh}>Simulate refresh</button>}
    </header>
    {partial && <p role="status">Some courses couldn’t check assignment dates. Open LEARN for the latest deadlines.</p>}
    {!items.length && weekly && <p>No upcoming deadlines in the saved LEARN schedule for this week.</p>}
    <ul>
      {items.map(item => {
        const expanded = item.id === expandedId;
        const course = courses.find(course => course.id === item.courseId);
        const suggestions = expanded ? suggestAssignmentResources(item, resources, assignments) : [];
        const change = item.change;
        return <li key={item.id}>
          <button className="ls-radar-row" aria-expanded={expanded} onClick={() => {
            setExpandedId(expanded ? '' : item.id);
            setMessage('');
          }}>
            <span><span className="ls-radar-course">{course?.name}</span> {item.title}</span>
            <span>{item.dueAt === null ? dateLabel(null) : <time dateTime={new Date(item.dueAt).toISOString()}>{dateLabel(item.dueAt)}</time>}{item.stale ? ' · Saved' : ''}</span>
          </button>
          {expanded && <div className="ls-radar-details">
            <p>LEARN schedule · Checked {dateLabel(item.checkedAt)}{item.completed ? ' · Marked complete in LEARN' : ''}</p>
            {change?.dueChanged && <p className="ls-radar-change">{change.previousDueAt === null ? 'Deadline added' : item.dueAt === null
              ? `Deadline removed (was ${dateLabel(change.previousDueAt)})` : `Deadline moved from ${dateLabel(change.previousDueAt)}`}</p>}
            {change?.linkChanged && <p className="ls-radar-change">Assignment link changed</p>}
            <button className="ls-chip" onClick={() => onOpen({ ...item, source: 'LEARN' })}>Open assignment in LEARN</button>
            {suggestions.length > 0 && <ul className="ls-radar-links">
              {suggestions.map(({ resource, section, reason }) => <li key={`${resource.source}:${resource.resourceId || resource.id}`}>
                <button className="ls-chip" onClick={() => onOpen(resource)}>{resource.title}</button>
                <small>{section} · {reason}</small>
              </li>)}
            </ul>}
            {onSaveDraft && <button className="ls-chip" onClick={async () => {
              const result = await onSaveDraft(item, suggestions);
              setMessage(result);
            }}>Save draft pack</button>}
            {message && <p role="status">{message}</p>}
          </div>}
        </li>;
      })}
    </ul>
  </section>;
}
