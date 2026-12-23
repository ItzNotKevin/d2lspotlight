// Repeat the same tasks across courses so wrong-course matches are visible.
export function searchStress() {
  const resources = [], documents = [], queries = [];
  const courses = ['CS246', 'CS245', 'CS136', 'CS240', 'MATH135', 'MATH136', 'STAT230', 'STAT231'];
  const lessons = [
    ['binary search', 'Find a target by halving the sorted interval.', 'how to find a value in a sorted list'],
    ['hash collisions', 'Two keys map to the same bucket.', 'what if two keys land in one bucket'],
    ['tree traversal', 'Visit nodes in depth first order.', 'how to visit nodes depth first'],
    ['matrix multiplication', 'Combine rows and columns using dot products.', 'combining rows with columns'],
    ['conditional probability', 'Divide the joint probability by the probability of the given event.', 'chance of an event given another event'],
    ['expected value', 'Compute the weighted average of possible outcomes.', 'weighted average of outcomes'],
  ];
  for (const course of courses) {
    function add(key, title, type = 'LINK', source = 'LEARN') {
      const id = course + '-' + key, url = 'https://learn.uwaterloo.ca/content/' + id;
      resources.push({ id, course, courseId: course, source, type, title, url, pdfUrl: type === 'PDF' ? url + '.pdf' : undefined });
      return id;
    }
    function ask(text, id, page, filters) {
      queries.push({ text: course + ' ' + text, relevant: id ? [id] : [], page, filters });
    }
    for (const n of [1, 2, 3, 12]) {
      const task = add('a' + n, 'Assignment ' + n);
      const post = add('p' + n, 'A' + n + ' clarification', 'POST', 'Piazza');
      for (const alias of ['a', 'hw', 'assignment ', 'assigmnent ']) ask(alias + n, task);
      ask('a' + n + ' clarification', post, undefined, { source: 'Piazza' });
    }
    const notes = add('notes', 'Lecture notes', 'PDF');
    documents.push({ resourceId: notes, pages: lessons.map(([topic, body], i) => ({
      page: i + 2, text: 'See also ' + lessons[(i + 1) % lessons.length][0].split(' ')[0] + '. ' + topic + '. ' + body,
    })) });
    lessons.forEach(([topic, , paraphrase], i) => {
      ask(topic, notes, i + 2);
      ask(paraphrase, notes, i + 2);
      ask(topic.replace(/^(.)(.)(.)/, '$1$3$2'), notes, i + 2);
    });
    ask('a13');
    ask('binary search in quantum circuits');
  }
  return { description: 'Synthetic repeated cross-course stress tasks', resources, documents, queries };
}
