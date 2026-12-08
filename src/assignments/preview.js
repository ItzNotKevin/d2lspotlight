import { reconcileAssignments } from './core.js';

export const previewCourses = [{ id: '246', name: 'CS 246' }, { id: '239', name: 'MATH 239' }];
export const previewResources = [
  { id: 'spec', courseId: '246', course: 'CS 246', title: 'A2 instructions', type: 'PDF', source: 'LEARN' },
  { id: 'post', courseId: '246', course: 'CS 246', title: 'A2 clarification on inheritance', type: 'POST', source: 'Piazza' },
  { id: 'distractor', courseId: '246', course: 'CS 246', title: 'A12 instructions', type: 'PDF', source: 'LEARN' }
].map(item => ({ ...item, url: 'https://example.test/' + item.id }));

export function previewAssignments(previous = [], now = new Date()) {
  const deadline = new Date(now);
  deadline.setHours(23, 59, 59, 999);
  const first = { ActivityType: 3, OrgUnitId: '246', ItemId: 1, ItemName: 'Assignment 2', DueDate: deadline.toISOString() };
  const second = { ...first, OrgUnitId: '239', ItemName: 'Assignment 4' };
  if (previous.length) {
    deadline.setDate(deadline.getDate() + 1);
    first.DueDate = deadline.toISOString();
  }
  return [
    ...reconcileAssignments([first], '246', previous, now.getTime()),
    ...reconcileAssignments([second], '239', previous, now.getTime())
  ];
}
