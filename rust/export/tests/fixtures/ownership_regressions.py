# SPDX-License-Identifier: MPL-2.0
"""Explicit counterexamples to resolving edits against final names (#15365)."""


def append_examples(sources, cases, make_source, member_tokens, guid):
    original = dict(OriginalOnly='A', Reference='Original')
    alternate = dict(AlternateOnly='B', Reference='Alternate')
    third = dict(ThirdOnly='C', Reference='Third')
    for kind in ('occurrence', 'type'):
        direct = kind == 'type'
        owner = 50 if direct else 10
        delete = dict(type='DELETE_PROPERTY_SET', entityId=owner, psetName='P')
        replace = dict(type='CREATE_PROPERTY_SET', entityId=owner, psetName='P',
                       newValue=[dict(name='Fresh', type=0, value='F')])

        def edit(name, value):
            return dict(type='UPDATE_PROPERTY', entityId=owner, psetName='P',
                        propName=name, newValue=value, valueType=0)

        def rename(entity, name):
            return dict(type='UPDATE_ATTRIBUTE', entityId=entity, attributeName='Name', newValue=name)

        def attach(*ids):
            if direct:
                return dict(type='UPDATE_ATTRIBUTE', entityId=50, attributeName='HasPropertySets',
                            newValue='(' + ','.join(f'#{i}' for i in ids) + ')')
            return dict(type='UPDATE_POSITIONAL_ATTRIBUTE', entityId={41: 32, 44: 33, 46: 34}[ids[0]],
                        attributeName='@4', newValue=['#10', '#11'])

        def example(label, initial, edits, expected, q=False, entities=None):
            source = f'{kind} initial {initial} first {"Q" if q else "P"}'
            lines = make_source(kind, initial)
            if q:
                lines = [line.replace("'P'", "'Q'") if line.startswith('#41=') else line for line in lines]
            sources[source] = lines
            tokens = [member_tokens(values) for _, values in expected]
            cases.append(dict(name=f'{kind} {label} (#15365)', source=source, edits=edits, keepGuids=[],
                              ownerType=tokens if direct else [], occurrence=[] if direct else tokens,
                              sdkJournal=True, checkLiveSession=True, newEntities=entities or [],
                              expectedSession=dict(owner=owner, ownerKind=kind, sets=[v for _, v in expected],
                                                   setNames=[n for n, _ in expected])))

        if direct:
            example('member after deleting the relisted record', [41],
                    [delete, attach(41), dict(type='DELETE_ENTITY', entityId=41), edit('Reference', 'Fresh')],
                    [('P', dict(Reference='Fresh'))])
        else:
            def relink(rel):
                return dict(type='UPDATE_POSITIONAL_ATTRIBUTE', entityId=rel, attributeName='@4', newValue=['#10'])

            example('keeps the surviving link after deleting the first', [41],
                    [delete, relink(32), relink(60), edit('Reference', 'Kept'), dict(type='DELETE_ENTITY', entityId=32)],
                    [('P', dict(original, Reference='Kept'))])
            key = 'occurrence with two links to one set'
            sources[key] = [line.replace('(#10,#11)', '(#10)') for line in make_source(kind, [41])] + [
                f"#60=IFCRELDEFINESBYPROPERTIES('{guid(60)}',$,$,$,(#10),#41);"]
            cases[-1].update(source=key, keepGuids=[guid(60)], omitRecords=['#32'])
            example('placement after restoring and renaming a sibling', [41, 46],
                    [delete, attach(46), rename(41, 'P'),
                     dict(type='UPDATE_POSITIONAL_ATTRIBUTE', entityId=10, attributeName='@5', newValue='#61')],
                    [('P', original), ('P', third)], q=True)
            key = 'occurrence with placement'
            sources[key] = sources[cases[-1]['source']] + [
                '#59=IFCCARTESIANPOINT((0.,0.,0.));', '#60=IFCAXIS2PLACEMENT3D(#59,$,$);',
                '#61=IFCLOCALPLACEMENT($,#60);']
            cases[-1]['source'] = key

        example('rename into deleted name', [46], [delete, attach(41), rename(41, 'P')], [('P', original)], q=True)
        example('rename sibling after restoring a set', [41, 46],
                [delete, attach(44, 46), rename(46, 'Z')],
                [('P', alternate), ('Z', third) if direct else ('Q', original)], q=True)
        if not direct:
            example('rename does not restore a deleted record', [41, 46], [delete, rename(46, 'Z')],
                    [('Q', original)], q=True)
        example('replacement discards implicit member before first attachment', [],
                [edit('Added', 'E3'), replace, attach(44)], [('P', dict(alternate, Fresh='F'))])
        example('edit stays on renamed record', [41],
                [delete, attach(41), edit('Reference', 'X'), rename(41, 'Z')],
                [('Z', dict(original, Reference='X'))])
        example('explicit replacement stays separate from restored record', [],
                [delete, replace, edit('Reference', 'E5'), attach(41)],
                [('P', original), ('P', dict(Fresh='F', Reference='E5'))])
        example('earlier sibling cannot steal an edit', [],
                [delete, attach(46), edit('Reference', 'E2'), attach(44, 46)],
                [('P', alternate), ('P', dict(third, Reference='E2'))])
        if not direct:
            example('rename into restored name', [41, 46], [delete, attach(46), rename(41, 'P')],
                    [('P', original), ('P', third)], q=True)

        bodies = [dict(expressId=53, type='IfcPropertySingleValue',
                       attributes=['Mine', None, dict(typed=dict(type='IFCLABEL', value='M')), None]),
                  dict(expressId=54, type='IfcPropertySet', attributes=[guid(54), None, 'P', None, ['#53']])]
        if not direct:
            bodies.append(dict(expressId=55, type='IfcRelDefinesByProperties',
                               attributes=[guid(55), None, None, None, ['#10'], '#54']))
        create = [dict(type='CREATE_ENTITY', entityId=e['expressId'], attributeName=e['type']) for e in bodies]
        if direct:
            example('pending edit on authored set', [41], [delete, *create, edit('ThirdOnly', 'E3'), attach(44, 54, 41)],
                    [('Q', alternate), ('P', dict(Mine='M', ThirdOnly='E3')), ('P', original)], entities=bodies)
            key = cases[-1]['source']
            sources[key + ' other Q'] = [line.replace("'P'", "'Q'") if line.startswith('#44=') else line
                                        for line in sources[key]]
            cases[-1]['source'] = key + ' other Q'
        else:
            example('edit preserves authored member', [41], [delete, *create, edit('New', 'X')],
                    [('P', dict(Mine='M', New='X'))], entities=bodies)

        # A new set may be the sole native source even without a prior delete.
        attached = [*create, attach(54)] if direct else create
        example('reuse unedited authored atom', [], [*attached, edit('New', 'X')],
                [('P', dict(Mine='M', New='X'))], entities=bodies)
        cases[-1]['ownedSourceAtoms'] = ['#53']
        example('drop superseded authored atom', [], [*attached, edit('Mine', 'Changed')],
                [('P', dict(Mine='Changed'))], entities=bodies)
        cases[-1]['omitRecords'] = ['#53']
        example('delete absent member keeps record identity', [44],
                [dict(type='DELETE_PROPERTY', entityId=owner, psetName='P', propName='Missing')],
                [('P', alternate)])
        if direct:
            cases[-1]['ownerTypeSlot'] = '(#44)'
        else:
            cases[-1]['keepRecords'] = ['#33=']
            cases[-1]['ownedSourceAtoms'] = ['#45', '#51']

    sources['type quantities'] = [
        f"#50=IFCWALLTYPE('{guid(50)}',$,'Type',$,$,(#20),$,$,$,.STANDARD.);",
        f"#20=IFCELEMENTQUANTITY('{guid(20)}',$,'Q',$,$,(#21,#22));",
        "#21=IFCQUANTITYLENGTH('Length',$,$,3.,$);",
        "#22=IFCQUANTITYAREA('NetArea',$,$,12.,$);",
        f"#30=IFCELEMENTQUANTITY('{guid(30)}',$,'R',$,$,(#31));",
        "#31=IFCQUANTITYLENGTH('Length',$,$,4.,$);",
    ]
    cases.append(dict(name='type quantity removed by later list (#15365)', source='type quantities',
                      edits=[dict(type='UPDATE_QUANTITY', entityId=50, psetName='Q', propName='Length',
                                  newValue=5, quantityType=0),
                             dict(type='UPDATE_ATTRIBUTE', entityId=50, attributeName='HasPropertySets', newValue='(#30)')],
                      keepGuids=[guid(30)], occurrence=[], ownerType=[',4'], ownerTypeSlot='(#30)',
                      expectedTypeQuantities=['R']))
