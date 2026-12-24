# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""#14634: in a file whose projects differ in their units, `entity_data` says
which scales the numbers of a row are written in."""

import math

import pytest

import ifclite_geom

DEGREE = """#24=IFCCONVERSIONBASEDUNIT(#25,.PLANEANGLEUNIT.,'DEGREE',#26);
#25=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#26=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#27);
#27=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
"""


def two_projects(prefix):
    """A metre project, then one with this length prefix and degrees."""
    return f"""ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0projectone__________',$,'A',$,$,$,$,$,#11);
#11=IFCUNITASSIGNMENT((#12,#27));
#12=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#13=IFCSITE('0siteone_____________',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#14=IFCWALL('0wallone_____________',$,'W',$,$,$,$,$,$);
#15=IFCRELAGGREGATES('0aggregateone________',$,$,$,#10,(#13));
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0containsone_________',$,$,$,(#14),#13);
#20=IFCPROJECT('0projecttwo__________',$,'B',$,$,$,$,$,#21);
#21=IFCUNITASSIGNMENT((#22,#24));
#22=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);
{DEGREE}#23=IFCSITE('0sitetwo_____________',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#28=IFCWALL('0walltwo_____________',$,'W',$,$,$,$,$,$);
#29=IFCRELAGGREGATES('0aggregatetwo________',$,$,$,#20,(#23));
#30=IFCRELCONTAINEDINSPATIALSTRUCTURE('0containstwo_________',$,$,$,(#28),#23);
ENDSEC;
END-ISO-10303-21;
""".encode()


@pytest.mark.parametrize("prefix,scale", [(".MILLI.", 0.001), ("$", 1.0)])
def test_a_row_of_another_project_carries_its_own_scales(prefix, scale):
    data = ifclite_geom.entity_data(two_projects(prefix))
    rows = data["entities"]
    assert data["length_unit_scale"] == 1.0
    assert data["plane_angle_to_radians"] == 1.0
    assert "length_unit_scale" not in rows[14]
    assert "plane_angle_to_radians" not in rows[14]
    assert rows[28]["length_unit_scale"] == scale
    assert rows[28]["plane_angle_to_radians"] == pytest.approx(math.radians(1))
