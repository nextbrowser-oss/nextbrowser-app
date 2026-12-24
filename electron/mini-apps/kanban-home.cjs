const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

// A lightweight view of the bundled board: the guest and the home page use one
// record, one generation and one compare-and-save revision. Never expose notes.
function kanbanHome(store, official, args, save) {
  const { owner, action } = args;
  const { generation, revision, value, pkg } = store.read(owner, 'kanban');
  if (!isDeepStrictEqual(pkg, official) || (action !== 'list' && generation !== args.generation)) {
    throw Error('Kanban installation changed.');
  }
  const cards = value === null ? [] : value.cards;
  if (!Array.isArray(cards) || !cards.every(card => typeof card?.id === 'string' && typeof card.title === 'string' &&
      ['To do', 'In progress', 'Done'].includes(card.stage))) throw Error('Invalid board.');
  function snapshot(items, version) {
    return { generation, revision: version, cards: items.map(({ id, title, stage }) => ({ id, title, stage })) };
  }
  if (action === 'list') return snapshot(cards, revision);
  if (args.revision !== revision) return { ...snapshot(cards, revision), conflict: true };
  let next;
  if (action === 'add') {
    const title = typeof args.title === 'string' && args.title.trim();
    if (!title || title.length > 160) throw Error('Invalid task title.');
    next = [...cards, { id: randomUUID(), title, stage: 'To do', notes: '' }];
  } else if (action === 'move' && ['Done', 'To do'].includes(args.stage) && cards.some(card => card.id === args.cardId)) {
    next = cards.map(card => card.id === args.cardId ? { ...card, stage: args.stage } : card);
  } else throw Error('Invalid task operation.');
  if (!save(owner, 'kanban', generation, revision, { ...value, cards: next })) throw Error('Board changed.');
  return snapshot(next, revision + 1);
}
module.exports = { kanbanHome };
