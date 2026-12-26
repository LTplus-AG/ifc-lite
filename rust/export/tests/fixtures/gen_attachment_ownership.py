# SPDX-License-Identifier: MPL-2.0
"""Generate STEP attachment cases checked by both exporters and the session view."""

import json
from pathlib import Path
import random


MEMBERS = {
    41: {43: ('Reference', 'Original'), 49: ('OriginalOnly', 'A')},
    44: {45: ('Reference', 'Alternate'), 51: ('AlternateOnly', 'B')},
    46: {47: ('Reference', 'Third'), 52: ('ThirdOnly', 'C')},
}
RELATIONS = {41: 32, 44: 33, 46: 34}


def guid(entity):
    return f'1A{entity:020d}'


def make_source(kind, initial):
    lines = [f"#11=IFCWALL('{guid(11)}',$,'Peer',$,$,$,$,$,$);"]
    for set_id, members in MEMBERS.items():
        ids = ','.join(f'#{member}' for member in members)
        lines.append(f"#{set_id}=IFCPROPERTYSET('{guid(set_id)}',$,'P',$,({ids}));")
        for member_id, (name, value) in members.items():
            lines.append(f"#{member_id}=IFCPROPERTYSINGLEVALUE('{name}',$,IFCLABEL('{value}'),$);")
        if kind == 'occurrence':
            related = '#10,#11' if set_id in initial else '#11'
            rel = RELATIONS[set_id]
            lines.append(f"#{rel}=IFCRELDEFINESBYPROPERTIES('{guid(rel)}',$,$,$,({related}),#{set_id});")
    if kind == 'type':
        owned = '(' + ','.join(f'#{set_id}' for set_id in initial) + ')' if initial else '$'
        lines.append(f"#50=IFCWALLTYPE('{guid(50)}',$,'Type',$,$,{owned},$,$,$,.STANDARD.);")
    return lines


def run_case(kind, initial, sequence):
    owner = 50 if kind == 'type' else 10
    sets = {set_id: dict(MEMBERS[set_id].values()) for set_id in initial}
    pending = {}
    edits = []

    def member_set(name, require_member):
        for set_id in sorted(sets):
            if name in sets[set_id]:
                return sets[set_id]
        if require_member or not sets:
            return pending
        return sets[min(sets)]

    for action, payload, undone in sequence:
        if action == 'delete':
            row = dict(type='DELETE_PROPERTY_SET', entityId=owner, psetName='P')
            if not undone:
                sets.clear()
                pending.clear()
        elif action in ('attach', 'detach'):
            desired = set(sets)
            if action == 'attach':
                desired.add(payload)
            else:
                desired.discard(payload)
            if kind == 'type':
                ids = ','.join(f'#{set_id}' for set_id in sorted(desired))
                row = dict(type='UPDATE_ATTRIBUTE', entityId=owner, attributeName='HasPropertySets', newValue=f'({ids})')
            else:
                related = ['#10', '#11'] if action == 'attach' else ['#11']
                row = dict(type='UPDATE_POSITIONAL_ATTRIBUTE', entityId=RELATIONS[payload], attributeName='@4', newValue=related)
            if not undone and action == 'attach':
                sets.setdefault(payload, dict(MEMBERS[payload].values()))
                for name, value in pending.items():
                    member_set(name, False)[name] = value
                pending.clear()
            elif not undone:
                sets.pop(payload, None)
        else:
            name, value = payload
            row = dict(type='DELETE_PROPERTY' if action == 'remove' else 'CREATE_PROPERTY',
                       entityId=owner, psetName='P', propName=name)
            if action != 'remove':
                if action == 'edit':
                    row['type'] = 'UPDATE_PROPERTY'
                row.update(newValue=value, valueType=0)
            if not undone:
                target = member_set(name, action == 'remove')
                if action == 'remove':
                    target.pop(name, None)
                else:
                    target[name] = value
        if undone:
            row['undone'] = True
        edits.append(row)

    expected = [sets[set_id] for set_id in sorted(sets)]
    if pending:
        expected.append(pending)
    tokens = [', '.join(f"'{name}'=IFCLABEL('{value}')" for name, value in sorted(members.items()))
              if members else 'empty' for members in expected]
    return dict(
        edits=edits,
        occurrence=tokens if kind == 'occurrence' else [],
        ownerType=tokens if kind == 'type' else [],
        keepGuids=[],
        expectedSession=dict(owner=owner, ownerKind=kind, sets=[members for members in expected if members]),
        expectedPeer=[
            ', '.join(f"'{name}'=IFCLABEL('{value}')" for name, value in sorted(members.values()))
            for members in MEMBERS.values()
        ] if kind == 'occurrence' else [],
    )


controls = [
    [('delete', None, False), ('add', ('Reference', 'Temporary'), False),
     ('remove', ('Reference', None), False), ('attach', 44, False), ('add', ('Added', 'New'), False)],
    [('delete', None, False), ('attach', 44, False), ('remove', ('Reference', None), False)],
    [('delete', None, False), ('attach', 44, False), ('attach', 46, False), ('add', ('Added', 'New'), False)],
    [('delete', None, False), ('attach', 41, False), ('attach', 44, False), ('edit', ('AlternateOnly', 'Changed'), False)],
    [('edit', ('Reference', 'Changed'), False), ('delete', None, True)],
    [('delete', None, False), ('attach', 44, False), ('attach', 46, True), ('edit', ('Reference', 'Changed'), False)],
]
rng = random.Random(15365)
cases = []
sources = {}
for kind in ('type', 'occurrence'):
    for count in range(4):
        initial = list(MEMBERS)[:count]
        source = f'chronology {kind} {count} initial sets'
        sources[source] = make_source(kind, initial)
        sequences = list(controls) if count == 1 else []
        for _ in range(5):
            seq = [('delete', None, False)]
            for _ in range(5):
                action = rng.choice(('delete', 'attach', 'attach', 'detach', 'add', 'edit', 'remove'))
                payload = rng.choice(list(MEMBERS)) if action in ('attach', 'detach') else (rng.choice(('Reference', 'Added')), 'Edited')
                seq.append((action, payload, rng.choice((False, False, False, True))))
            sequences.append(seq)
        for index, sequence in enumerate(sequences):
            cases.append(dict(name=f'{source}, sequence {index + 1} (#15365)', source=source, **run_case(kind, initial, sequence)))

for kind in ('type', 'occurrence'):
    source = f'chronology {kind} with native members'
    lines = make_source(kind, [41])
    prefix = f"#44=IFCPROPERTYSET('{guid(44)}',$,'P',$,"
    lines = [prefix + '(#45,#53,#54,#55));' if line.startswith(prefix) else line for line in lines]
    lines.extend([
        "#53=IFCPROPERTYENUMERATEDVALUE('Choice',$,(IFCLABEL('E1')),#56);",
        "#54=IFCCOMPLEXPROPERTY('Nested',$,'Usage',(#57));",
        "#55=IFCPROPERTYSINGLEVALUE('Length',$,IFCLENGTHMEASURE(2.),#60);",
        "#56=IFCPROPERTYENUMERATION('Choices',(IFCLABEL('E1'),IFCLABEL('E2')),$);",
        "#57=IFCPROPERTYSINGLEVALUE('Sub',$,IFCLABEL('S'),$);",
        "#60=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
    ])
    sources[source] = lines
    case = run_case(kind, [41], [('delete', None, False), ('attach', 44, False), ('add', ('Added', 'New'), False)])
    case.pop('expectedSession')
    case.pop('expectedPeer')
    case['ownerType' if kind == 'type' else 'occurrence'] = [
        "'Added'=IFCLABEL('New'), 'Choice'=IFCPROPERTYENUMERATEDVALUE((IFCLABEL('E1'))), "
        "'Length'=IFCLENGTHMEASURE(2.)@#60, 'Nested'=IFCCOMPLEXPROPERTY('Usage'), "
        "'Reference'=IFCLABEL('Alternate')"
    ]
    cases.append(dict(name=f'{source} retains native member atoms (#15365)', source=source,
                      ownedSourceAtoms=['#45', '#53', '#54', '#55'], **case))

path = Path(__file__).with_name('attachment_ownership_sequences.json')
with path.open('w') as fixture:
    fixture.write('{\n "sources": {\n')
    fixture.write(',\n'.join(f'  {json.dumps(name)}: {json.dumps(lines)}' for name, lines in sources.items()))
    fixture.write('\n },\n "cases": [\n')
    for index, case in enumerate(cases):
        if index:
            fixture.write(',\n')
        fields = [f'   {json.dumps(key)}: {json.dumps(value)}' for key, value in case.items() if key != 'edits']
        fields.append('   "edits": [\n' + ',\n'.join('    ' + json.dumps(row) for row in case['edits']) + '\n   ]')
        fixture.write('  {\n' + ',\n'.join(fields) + '\n  }')
    fixture.write('\n ]\n}\n')
