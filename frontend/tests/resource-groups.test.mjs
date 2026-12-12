import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resourceSections, groupedLogicalLayout } from '../src/resource-groups.ts';

const process = (id, cluster, group, override) => ({ id, name: id, pcs_cluster: cluster,
  pcs_resource_group: group, ...(override !== undefined ? { display_group: override } : {}), x: 7, y: 9 });

test('resource sections keep exact PCS cluster identities and explicit manual overrides', () => {
  const list = [
    process('a', 'east', 'mc-store-2'),
    process('b', 'east', 'mc-store-2'),
    process('c', 'west', 'mc-store-2'),
    process('d', 'east', 'mc-store-2', 'custom'),
    process('e', 'east', 'mc-store-2', null),
    process('f', 'east', undefined),
    process('g', null, undefined, 'CUSTOM'),
  ];
  const before = structuredClone(list);
  const sections = resourceSections('project-a', list);
  assert.deepEqual(sections.map(s => [s.name, s.cluster, s.members.map(p => p.id)]), [
    ['custom', null, ['d', 'g']], ['mc-store-2', 'east', ['a', 'b']], ['mc-store-2', 'west', ['c']], [null, null, ['e', 'f']],
  ]);
  assert.notEqual(sections[0].id, resourceSections('project-b', list)[0].id);
  const layout = groupedLogicalLayout(sections);
  assert.equal(layout.positions.size, list.length);
  assert.equal(layout.frames.length, sections.length);
  assert.deepEqual(list, before);
  for (const frame of layout.frames) for (const p of frame.section.members) {
    const xy = layout.positions.get(p.id);
    assert.ok(xy.x >= frame.x && xy.x + 240 < frame.x + frame.width);
    assert.ok(xy.y >= frame.y && xy.y + 88 < frame.y + frame.height);
  }
});

test('saved grouped positions survive sorting, added cards and free-layout edits', () => {
  const list = [process('a', 'east', 'group'), process('b', 'east', 'group'), process('c', 'west', 'group')];
  const old = groupedLogicalLayout(resourceSections('project-a', list));
  for (const p of list) p.grouped_position = old.positions.get(p.id);
  list[0].grouped_position = { x: -80, y: 400 };
  list[0].name = 'zz renamed';
  list[0].x = 1234;
  list.push(process('d', 'east', 'group'));
  const updated = groupedLogicalLayout(resourceSections('project-a', list));
  for (const p of list.slice(0, 3)) assert.deepEqual(updated.positions.get(p.id), p.grouped_position);
  const frame = updated.frames.find(f => f.section.cluster === 'east');
  assert.ok(updated.positions.get('d').y > list[0].grouped_position.y);
  for (const p of frame.section.members) {
    const xy = updated.positions.get(p.id);
    assert.ok(xy.x >= frame.x && xy.x + 240 < frame.x + frame.width);
    assert.ok(xy.y >= frame.y && xy.y + 88 < frame.y + frame.height);
  }
});

test('group sizing follows exact section identity and never clips members', () => {
  const list = [process('a', 'east', 'store'), process('b', 'west', 'store'), process('c', 'east', 'store')];
  const sections = resourceSections('project-a', list);
  const original = groupedLogicalLayout(sections);
  for (const p of list) p.grouped_position = original.positions.get(p.id);
  const east = sections.find(section => section.cluster === 'east');
  const west = sections.find(section => section.cluster === 'west');
  const sizes = [{ ...east.identity, width: 1100, height: 500 }];
  const resized = groupedLogicalLayout(sections, sizes);
  assert.deepEqual(resized.positions, original.positions);
  assert.equal(resized.frames.find(f => f.section.id === east.id).width, 1100);
  assert.equal(resized.frames.find(f => f.section.id === west.id).width, original.frames.find(f => f.section.id === west.id).width);
  const tiny = groupedLogicalLayout(sections, [{ ...east.identity, width: 1, height: 1 }]);
  assert.equal(tiny.frames.find(f => f.section.id === east.id).width, original.frames.find(f => f.section.id === east.id).width);
  assert.equal(tiny.frames.find(f => f.section.id === east.id).height, original.frames.find(f => f.section.id === east.id).height);
  assert.notEqual(resourceSections('project-b', list)[0].id, sections[0].id);
});
