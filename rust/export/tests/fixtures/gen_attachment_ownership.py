# SPDX-License-Identifier: MPL-2.0
"""Generate STEP attachment cases checked by both exporters and the session view."""

from itertools import permutations
import json
from pathlib import Path
import random

from ownership_regressions import append_examples


MEMBERS = {
    41: {43: ('Reference', 'Original'), 49: ('OriginalOnly', 'A')},
    44: {45: ('Reference', 'Alternate'), 51: ('AlternateOnly', 'B')},
    46: {47: ('Reference', 'Third'), 52: ('ThirdOnly', 'C')},
}
RELATIONS = {41: 32, 44: 33, 46: 34}


def guid(entity):
    return f'1A{entity:020d}'


def member_tokens(members):
    return ', '.join(f"'{name}'=IFCLABEL('{value}')" for name, value in sorted(members.items())) if members else 'empty'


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
    available = {set_id: dict(members.values()) for set_id, members in MEMBERS.items()}
    sets = {set_id: available[set_id] for set_id in initial}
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
                available = {set_id: dict(members.values()) for set_id, members in MEMBERS.items()}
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
                sets.setdefault(payload, available[payload])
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
    tokens = [member_tokens(members) for members in expected]
    return dict(
        edits=edits,
        occurrence=tokens if kind == 'occurrence' else [],
        ownerType=tokens if kind == 'type' else [],
        keepGuids=[],
        expectedSession=dict(owner=owner, ownerKind=kind, sets=[members for members in expected if members]),
        expectedPeer=[
            member_tokens(dict(members.values()))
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
SEED = 15365
rng = random.Random(SEED)
cases = []
additional_cases = []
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

def run_extended_case(kind, sequence):
    owner = 50 if kind == 'type' else 10
    order = (44, 46, 41, 54)
    names = {41: 'P', 44: 'P', 46: 'Q', 54: 'P'}
    current = {key: dict(members.values()) for key, members in MEMBERS.items()}
    current[54] = {'Reference': 'Authored'}
    attached = {41, 46}
    replacements = {}
    edits = []
    authored = []

    def attach_row(set_id):
        if kind == 'type':
            ids = ','.join(f'#{key}' for key in order if key in attached)
            return dict(type='UPDATE_ATTRIBUTE', entityId=owner, attributeName='HasPropertySets', newValue=f'({ids})')
        return dict(type='UPDATE_POSITIONAL_ATTRIBUTE', entityId=RELATIONS[set_id], attributeName='@4',
                    newValue=['#10', '#11'] if set_id in attached else ['#11'])

    def creation(entity_id, entity_type, attributes):
        authored.append(dict(expressId=entity_id, type=entity_type, attributes=attributes))
        edits.append(dict(type='CREATE_ENTITY', entityId=entity_id, attributeName=entity_type))

    for action, payload in sequence:
        if action in ('delete', 'replace'):
            attached.difference_update([key for key in attached if names[key] == payload])
            replacements.pop(payload, None)
            row = dict(type='DELETE_PROPERTY_SET', entityId=owner, psetName=payload)
            if action == 'replace':
                replacements[payload] = {'Replacement': 'New'}
                row.update(type='CREATE_PROPERTY_SET', newValue=[dict(name='Replacement', value='New', type=0)])
        elif action == 'rename':
            set_id, name = payload
            names[set_id] = name
            row = dict(type='UPDATE_ATTRIBUTE', entityId=set_id, attributeName='Name', newValue=name)
        elif action == 'author':
            creation(53, 'IFCPROPERTYSINGLEVALUE', ['Reference', None, dict(typed=dict(type='IFCLABEL', value='Authored')), None])
            creation(54, 'IFCPROPERTYSET', [guid(54), None, 'P', None, ['#53']])
            attached.add(54)
            if kind == 'occurrence':
                creation(55, 'IFCRELDEFINESBYPROPERTIES', [guid(55), None, None, None, ['#10'], '#54'])
                continue
            row = attach_row(54)
        elif action in ('attach', 'detach'):
            if action == 'attach':
                attached.add(payload)
            else:
                attached.discard(payload)
            row = attach_row(payload)
        elif action == 'retype':
            row = dict(type='UPDATE_ENTITY_TYPE', entityId=32, entityType=payload)
        else:
            name, member, value = payload
            ids = [key for key in order if key in attached and names[key] == name]
            candidates = [key for key in ids if member in current[key]]
            row = dict(type='DELETE_PROPERTY' if action == 'remove' else 'UPDATE_PROPERTY',
                       entityId=owner, psetName=name, propName=member)
            if action == 'remove':
                if candidates:
                    current[candidates[0]].pop(member)
            else:
                row.update(newValue=value, valueType=0)
                if ids:
                    current[(candidates or ids)[0]][member] = value
                else:
                    replacements.setdefault(name, {})[member] = value
        edits.append(row)

    expected = [(names[key], current[key]) for key in order if key in attached]
    expected.extend(replacements.items())

    case = dict(
        edits=edits, keepGuids=[],
        occurrence=[member_tokens(members) for _, members in expected] if kind == 'occurrence' else [],
        ownerType=[member_tokens(members) for _, members in expected] if kind == 'type' else [],
        expectedSession=dict(owner=owner, ownerKind=kind, sets=[members for _, members in expected],
                             setNames=[name for name, _ in expected]),
    )
    if authored:
        case['newEntities'] = authored
    if kind == 'occurrence':
        case['expectedPeer'] = [member_tokens(dict(members.values())) for members in MEMBERS.values()]
    return case


extended = [
    ('attaches an authored set after deletion', [('delete', 'P'), ('author', None)]),
    ('keeps a member edit when the restored set is renamed',
     [('delete', 'P'), ('attach', 41), ('edit', ('P', 'Reference', 'Changed')), ('rename', (41, 'Z'))]),
    ('restores the source set beside an explicitly created replacement',
     [('delete', 'P'), ('replace', 'P'), ('attach', 41)]),
    ('keeps a second set renamed into the restored name',
     [('delete', 'P'), ('attach', 41), ('rename', (46, 'P'))]),
    ('keeps the edit when its source set is detached and attached again',
     [('delete', 'P'), ('attach', 41), ('edit', ('P', 'Reference', 'Changed')), ('detach', 41), ('attach', 41)]),
    ('keeps source order when a later relationship edit adds a member',
     [('delete', 'P'), ('attach', 41), ('attach', 44), ('attach', 44), ('edit', ('P', 'Reference', 'First'))]),
    ('deletes from the first same-named set in source order',
     [('delete', 'P'), ('attach', 41), ('attach', 44), ('attach', 44), ('remove', ('P', 'Reference', None))]),
    ('writes edited sets of different names in stable order',
     [('delete', 'Q'), ('delete', 'P'), ('attach', 46), ('attach', 41),
      ('edit', ('Q', 'Reference', 'Edited Q')), ('edit', ('P', 'Reference', 'Edited P'))]),
]

for kind in ('type', 'occurrence'):
    source = f'chronology {kind} with multiple names'
    lines = make_source(kind, [46, 41])
    lines = [line.replace(",'P',$,", ",'Q',$,") if line.startswith('#46=') else line for line in lines]
    if kind == 'occurrence':
        # Place higher EXPRESS IDs first to distinguish file order from numeric order.
        source_relations = [line for line in lines if 'IFCRELDEFINESBYPROPERTIES' in line]
        lines = [line for line in lines if line not in source_relations] + [
            source_relations[1], source_relations[2], source_relations[0],
        ]
    sources[source] = lines
    sequences = list(extended)
    if kind == 'occurrence':
        # The set on #33 occurs in neither the first nor the last list.
        # Its temporary name must not claim the edit to a fresh P.
        sequences.append(('edits a fresh set after a temporary attachment changes name',
                          [('delete', 'P'), ('attach', 44), ('rename', (44, 'X')),
                           ('edit', ('P', 'Reference', 'Fresh')), ('detach', 44)]))
        sequences.append(('restores ownership after a relationship is retyped back',
                          [('delete', 'P'), ('attach', 41), ('retype', 'IFCRELASSIGNSTOGROUP'),
                           ('retype', 'IFCRELDEFINESBYPROPERTIES')]))
    for i in range(4):
        other = rng.choice((41, 44))
        sequence = [('delete', 'P'), ('replace', 'P'), ('attach', other),
                    ('rename', (other, 'Z')), ('edit', ('Q', 'ThirdOnly', 'Edited'))]
        if i % 2 == 0:
            sequence.extend([('detach', other), ('attach', other)])
        sequences.append((f'extended sequence {i + 1}', sequence))
    # Enumerate the journal order while keeping the source entities fixed.
    # Renaming Q leaves the P operations free to run before or after each
    # other. Also move an explicitly attached P into Z in every order
    # relative to attaching its siblings.
    operations = [('delete', 'P'), ('replace', 'P'), ('attach', 44), ('rename', (46, 'Z'))]
    chronologies = list(permutations(operations))
    random.Random(SEED).shuffle(chronologies)
    for index, sequence in enumerate(chronologies, 1):
        actions = ', '.join(action for action, _ in sequence)
        additional_cases.append(dict(name=f'{source} order {index}: {actions} (#15365)',
                                     source=source, **run_extended_case(kind, sequence)))
    for index, sequence in enumerate(permutations([('attach', 41), ('attach', 44), ('rename', (44, 'Z'))]), 1):
        chronology = [('delete', 'P'), ('replace', 'P'), *sequence]
        additional_cases.append(dict(name=f'{source} attachment and rename order {index} (#15365)',
                                     source=source, **run_extended_case(kind, chronology)))
    for name, sequence in sequences:
        case = run_extended_case(kind, sequence)
        if name == 'edits a fresh set after a temporary attachment changes name':
            case.update(checkLiveSession=True, sdkJournal=True)
        if name == 'writes edited sets of different names in stable order':
            case['repeatExport'] = True
        if name in ('restores ownership after a relationship is retyped back',
                    'keeps source order when a later relationship edit adds a member'):
            case['checkLiveSession'] = True
        cases.append(dict(name=f'{source} {name} (#15365)', source=source, **case))
    case = run_extended_case(kind, [('delete', 'P'), ('attach', 41), ('remove', ('P', 'Reference', None))])
    cases.append(dict(name=f'{source} deletes a member through the live SDK (#15365)',
                      source=source, sdkMemberDelete=True, checkLiveSession=True, **case))


for kind in ('type', 'occurrence'):
    source = f'chronology {kind} with initially empty definitions'
    sources[source] = make_source(kind, [])
    owner = 50 if kind == 'type' else 10
    create = dict(type='CREATE_PROPERTY_SET', entityId=owner, psetName='P',
                  newValue=[dict(name='Fresh', value='F', type=0)])
    for ids in ((44, 46), (46,), (46, 44), (46, 41, 44)):
        slot = '(' + ','.join(f'#{key}' for key in ids) + ')'
        if kind == 'type':
            attachments = [dict(type='UPDATE_ATTRIBUTE', entityId=owner, attributeName='HasPropertySets',
                                newValue=slot)]
            source_order = ids
        else:
            attachments = [
                dict(type='UPDATE_POSITIONAL_ATTRIBUTE', entityId=RELATIONS[set_id], attributeName='@4',
                     newValue=['#10', '#11'])
                for set_id in ids
            ]
            # Related objects are found in file order, independent of edit order.
            source_order = tuple(sorted(ids))
        sets = [dict(MEMBERS[set_id].values()) for set_id in source_order]
        sets[0]['Fresh'] = 'F'
        tokens = [member_tokens(members) for members in sets]
        for index in range(len(attachments) + 1):
            if ids == (44, 46) and index == 0:
                suffix = 'before attaching two same-named source sets'
            elif ids == (46,) and index == 1:
                suffix = 'after attaching a same-named source set'
            else:
                suffix = f'at journal position {index + 1} for {slot}'
            case = dict(
                name=f'{source} keeps created members {suffix} (#15365)', source=source,
                edits=[*attachments[:index], create, *attachments[index:]], keepGuids=[],
                occurrence=tokens if kind == 'occurrence' else [],
                ownerType=tokens if kind == 'type' else [],
                expectedSession=dict(owner=owner, ownerKind=kind, sets=sets, setNames=['P'] * len(sets)),
                checkLiveSession=True, sdkJournal=True,
            )
            if kind == 'occurrence':
                case['expectedPeer'] = [member_tokens(dict(members.values())) for members in MEMBERS.values()]
            existing_case = kind == 'type' and ((ids == (44, 46) and index == 0) or (ids == (46,) and index == 1))
            (cases if existing_case else additional_cases).append(case)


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

append_examples(sources, additional_cases, make_source, member_tokens, guid)

path = Path(__file__).with_name('attachment_ownership_sequences.json')
with path.open('w') as fixture:
    fixture.write('{\n "sources": {\n')
    fixture.write(',\n'.join(f'  {json.dumps(name)}: {json.dumps(lines)}' for name, lines in sources.items()))
    fixture.write('\n },\n "cases": [\n')
    for index, case in enumerate(cases + additional_cases):
        if index:
            fixture.write(',\n')
        fields = [f'   {json.dumps(key)}: {json.dumps(value)}' for key, value in case.items() if key != 'edits']
        fields.append('   "edits": [\n' + ',\n'.join('    ' + json.dumps(row) for row in case['edits']) + '\n   ]')
        fixture.write('  {\n' + ',\n'.join(fields) + '\n  }')
    fixture.write('\n ]\n}\n')
